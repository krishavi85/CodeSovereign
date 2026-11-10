'use strict';
/* Immutable dataset manifests: writing (staged, hashed, atomically published, files marked read-only) and verification.
 * A dataset folder holds: manifest.json, examples.<split>.jsonl, rejected.jsonl. The manifest lists every file with its sha256
 * and byte count, a content_root over the example hashes, and manifest_hash = sha256(canonical manifest without that field).
 * The registry stores manifest_hash a second time, so replacing the folder's files AND its manifest.json together is still
 * detected. (A user who can rewrite the registry database as well can defeat this: application-level integrity, not OS isolation.)
 *
 * Tamper detection in verify(): file bytes, manifest self-hash, registry hash, every example re-hashed from its own content,
 * the content root, split labels versus file names, and the leakage invariants (no repository and no content in two splits). */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { canonicalJson, contentHashOf } = require('./normalize');
const { validate } = require('../schema');
const { DATASET_FACTORY_VERSION } = require('../constants');

const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'schemas', n), 'utf8'));
const SCHEMAS = { manifest: load('dataset-manifest.schema.json'), example: load('dataset-example.schema.json'), rejection: load('dataset-rejection.schema.json') };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const SPLIT_FILES = { train: 'examples.train.jsonl', validation: 'examples.validation.jsonl', test: 'examples.test.jsonl', sealed: 'examples.sealed.jsonl' };

const contentRootOf = (examples) => sha(examples.map((e) => e.split + ':' + e.content_hash + ':' + e.example_id).sort().join('\n'));
const manifestHashOf = (m) => { const c = Object.assign({}, m); delete c.manifest_hash; return sha(canonicalJson(c)); };

// dataset_id is derived from WHAT the dataset contains (not from timestamps), so importing the same content twice is idempotent
function datasetIdFor(role, name, sourceProvenance, contentRoot, parameters) {
  return 'ds_' + sha(canonicalJson({ role, name, sources: sourceProvenance.slice().sort(), contentRoot, parameters })).slice(0, 16);
}

const toJsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');

/* examples carry final split labels. Returns { files:[{name, text, records}], manifest } (not yet written). */
function build({ datasetId, role, name, createdAt, sources, parameters, split, tokenizer, examples, rejected, counts }) {
  const files = [];
  for (const s of Object.keys(SPLIT_FILES)) {
    const rows = examples.filter((e) => e.split === s).sort((a, b) => (a.example_id < b.example_id ? -1 : 1));
    if (rows.length) files.push({ name: SPLIT_FILES[s], text: toJsonl(rows), records: rows.length });
  }
  files.push({ name: 'rejected.jsonl', text: toJsonl(rejected), records: rejected.length });
  const manifest = {
    manifest_version: 1, dataset_id: datasetId, name, role, created_at: createdAt,
    generator: { name: 'sms-dataset-factory', version: DATASET_FACTORY_VERSION, implementation: 'node' },
    sources, parameters, split, tokenizer,
    files: files.map((f) => ({ name: f.name, sha256: sha(f.text), bytes: Buffer.byteLength(f.text), records: f.records })),
    counts, content_root: contentRootOf(examples), manifest_hash: ''
  };
  manifest.manifest_hash = manifestHashOf(manifest);
  const errs = validate(SCHEMAS.manifest, manifest);
  if (errs.length) { const e = new Error('internal: manifest does not satisfy its own schema: ' + errs.slice(0, 3).join('; ')); e.code = 'SCHEMA_INVALID'; throw e; }
  return { files, manifest };
}

function write(store, built, finalRel) {
  const stage = 'staging/' + built.manifest.dataset_id + '-' + crypto.randomBytes(4).toString('hex');
  try {
    for (const f of built.files) store.writeOnce(stage + '/' + f.name, f.text);
    store.writeOnce(stage + '/manifest.json', JSON.stringify(built.manifest, null, 2) + '\n');
    store.commitDir(stage, finalRel);
  } catch (e) { store.removeStaging(stage); throw e; }
}

function verify(store, folderRel, expectedManifestHash, expect) {
  const problems = [];
  const bad = (p) => problems.push(p);
  let manifest = null;
  try { manifest = JSON.parse(store.readText(folderRel + '/manifest.json')); } catch (e) { return { ok: false, problems: ['manifest unreadable: ' + (e.code || e.message)] }; }
  const sErrs = validate(SCHEMAS.manifest, manifest);
  if (sErrs.length) return { ok: false, problems: ['manifest does not match its schema: ' + sErrs[0]] };
  if (manifestHashOf(manifest) !== manifest.manifest_hash) bad('manifest content does not match its own manifest_hash');
  if (expectedManifestHash && manifest.manifest_hash !== expectedManifestHash) bad('manifest hash differs from the registry record');
  if (expect && expect.datasetId && manifest.dataset_id !== expect.datasetId) bad('manifest names a different dataset');
  if (expect && expect.role && manifest.role !== expect.role) bad('manifest role differs from the registry record');

  // the folder must hold exactly what the manifest lists (plus the manifest): an extra file is a planted file
  try { const listed = new Set(manifest.files.map((f) => f.name).concat('manifest.json')); for (const n of store.list(folderRel)) if (!listed.has(n)) bad(n + ': a file the manifest does not list'); } catch (_) { bad('dataset folder unreadable'); }
  const examples = []; const splitOfFile = {};
  for (const f of manifest.files) {
    let buf = null;
    try { buf = store.readVerified(folderRel + '/' + f.name, f.sha256); } catch (e) { bad(f.name + ': ' + (e.code === 'INTEGRITY' ? 'content does not match the manifest hash' : 'missing or unreadable')); continue; }
    if (buf.length !== f.bytes) bad(f.name + ': size differs from the manifest');
    const lines = buf.toString('utf8').split('\n').filter(Boolean);
    if (lines.length !== f.records) bad(f.name + ': record count differs from the manifest');
    const m = /^examples\.(train|validation|test|sealed)\.jsonl$/.exec(f.name);
    for (const line of lines) {
      let r; try { r = JSON.parse(line); } catch (_) { bad(f.name + ': a line is not JSON'); continue; }
      if (m) {
        const errs = validate(SCHEMAS.example, r);
        if (errs.length) { bad(f.name + ': example fails its schema (' + errs[0] + ')'); continue; }
        if (r.split !== m[1]) bad(f.name + ': example ' + r.example_id + ' is labelled ' + r.split);
        if (r.dataset_id !== manifest.dataset_id) bad(f.name + ': example ' + r.example_id + ' belongs to another dataset');
        if (contentHashOf(r.task_type, r.messages, r.target) !== r.content_hash) bad(f.name + ': example ' + r.example_id + ' was modified (content hash mismatch)');
        examples.push(r); splitOfFile[r.example_id] = m[1];
      } else if (f.name === 'rejected.jsonl') {
        const errs = validate(SCHEMAS.rejection, r);
        if (errs.length) bad('rejected.jsonl: entry fails its schema (' + errs[0] + ')');
      }
    }
  }
  if (contentRootOf(examples) !== manifest.content_root) bad('content root differs from the examples on disk');

  // leakage invariants, re-checked from the files themselves
  const repoSplit = new Map(); const hashSplit = new Map(); const clusterSplit = new Map();
  for (const e of examples) {
    const a = repoSplit.get(e.repository_id); if (a && a !== e.split) bad('repository ' + e.repository_id + ' appears in both ' + a + ' and ' + e.split); else repoSplit.set(e.repository_id, e.split);
    const b = hashSplit.get(e.content_hash); if (b && b !== e.split) bad('identical content appears in both ' + b + ' and ' + e.split); else hashSplit.set(e.content_hash, e.split);
    if (e.cluster_id) { const c = clusterSplit.get(e.cluster_id); if (c && c !== e.split) bad('near-duplicates in cluster ' + e.cluster_id + ' are split between ' + c + ' and ' + e.split); else clusterSplit.set(e.cluster_id, e.split); }
    if (manifest.role === 'train' && e.split === 'sealed') bad('a training dataset contains a sealed example');
    if (manifest.role === 'sealed_eval' && e.split !== 'sealed') bad('a sealed collection contains a non-sealed example');
  }
  return { ok: problems.length === 0, problems, manifest, examples: problems.length ? [] : examples };
}

module.exports = { build, write, verify, datasetIdFor, contentRootOf, manifestHashOf, SCHEMAS, SPLIT_FILES };

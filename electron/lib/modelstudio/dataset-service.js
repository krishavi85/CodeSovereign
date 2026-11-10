'use strict';
/* Dataset Factory (PR 2). Pipeline per import:
 *   approved source -> repositories -> provenance + license verdict (recorded BEFORE any file is read; a blocked repository is never
 *   read) -> safe walk -> per-file gates (injection markers, secrets/PII redaction, syntax, size/tokens, quality) -> examples ->
 *   exact + near dedup (+ contamination check against the other side: sealed vs training) -> repository-aware split ->
 *   immutable manifest, written atomically, registered in the database.
 * Rejected candidates are written as rejection records that have NO target, so they can never be read as supervised targets.
 * Implemented in Node (a documented deviation from the spec's Python): see docs/modelstudio/adr/0006. */
const crypto = require('crypto');
const path = require('path');
const policy = require('./policy');
const { BLOCK, REDACTION_VERSION, DATASET_FACTORY_VERSION, SPLIT_ALGORITHM } = require('./constants');
const ingest = require('./dataset/ingest');
const license = require('./dataset/license');
const scan = require('./dataset/scan');
const norm = require('./dataset/normalize');
const dd = require('./dataset/dedup');
const splitter = require('./dataset/split');
const manifestLib = require('./dataset/manifest');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rid = (p) => p + '_' + crypto.randomBytes(8).toString('hex');
const safeLabel = (s) => String(s || 'source').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60) || 'source';
const NEAR_BAND_FRACTION = 13 / dd.BANDS;      // ~ estimated similarity 0.8 (band match probability = s^4)
const MAX_REJECTION_ENTRIES = 5000;
const DEFAULTS = { maxTokens: 4096, minTokens: 32, minQuality: 0.45, maxSecretsPerFile: 3 };

function createDatasetService({ db, audit, store, pickFolder, clock }) {
  const now = clock || (() => db.now());
  let busy = false;

  /* ---------- sources: only the main process can approve a folder ---------- */
  function approveSource(absPath) {
    const real = policy.canonicalDir(absPath);
    const pathHash = sha(process.platform === 'win32' ? real.toLowerCase() : real);
    const existing = db.get('SELECT source_id, display_name FROM dataset_sources WHERE path_hash = ? ORDER BY approved_at LIMIT 1', pathHash);
    if (existing) return { sourceId: existing.source_id, displayName: existing.display_name };
    const sourceId = rid('src'); const display = safeLabel(path.basename(real));
    db.run('INSERT INTO dataset_sources(source_id, source_type, display_name, approved_path, path_hash, status, approved_at, updated_at) VALUES (?,?,?,?,?,?,?,?)', sourceId, 'local_folder', display, real, pathHash, 'approved', now(), now());
    audit.append('user', 'dataset.source.approve', 'source', sourceId, { displayName: display });
    return { sourceId, displayName: display };
  }
  async function pickSource() {
    if (typeof pickFolder !== 'function') throw policy.err('NO_PICKER', 'no folder picker is available');
    const chosen = await pickFolder();
    if (!chosen) return { cancelled: true };
    return approveSource(chosen);
  }
  const listSources = () => db.all('SELECT source_id, display_name, status, license_id, license_verdict, license_reason, permission_scope, ownership, revision, dataset_id, approved_at FROM dataset_sources ORDER BY approved_at DESC LIMIT 200');

  /* ---------- import ---------- */
  async function importDataset(req) {
    if (busy) throw policy.err('BUSY', 'another dataset import is running');
    busy = true;
    try { return await runImport(req); } finally { busy = false; }
  }

  async function runImport(req) {
    const role = req.role === 'sealed_eval' ? 'sealed_eval' : 'train';
    const opts = Object.assign({}, DEFAULTS, req.options || {});
    const createdAt = now();
    const blocked = []; const rejected = []; const skippedCounts = {}; const warnings = [];
    const sourcesOut = []; const candidates = [];

    for (const sel of req.sources) {
      const row = db.get('SELECT * FROM dataset_sources WHERE source_id = ?', String(sel.sourceId));
      if (!row) throw policy.err('NO_SUCH_SOURCE', 'unknown source');
      const real = policy.canonicalDir(row.approved_path);                       // re-checked now: the folder may have been replaced since approval
      if (sha(process.platform === 'win32' ? real.toLowerCase() : real) !== row.path_hash) throw policy.err('SOURCE_MOVED', 'the approved folder now resolves somewhere else');
      const repos = await ingest.discoverRepositories(real);
      const nested = repos.map((r) => path.resolve(r.dir));
      const repoSummaries = [];

      // 1) assess every repository and record provenance BEFORE reading any of its files
      const plan = [];
      for (const repo of repos) {
        const detected = license.detectForDirectory(repo.dir);
        const verdict = license.assess({ detected, declared: sel.declaredLicense, ownership: sel.ownership, attested: sel.attested === true });
        const scope = sel.permissionScope || 'train_and_eval';
        let allowed = verdict.verdict === 'allowed'; let reason = verdict.reason;
        if (allowed && role === 'train' && scope !== 'train_and_eval') { allowed = false; reason = 'the permission scope is "' + scope + '": this source may only be used for evaluation, not for training'; }
        const repoId = ingest.repoIdFor(row.path_hash, repo.rel);
        const revision = repo.git ? ingest.readRevision(repo.dir) : null;
        repoSummaries.push({ rel: repo.rel, repository_id: repoId, revision, license_id: verdict.license_id, verdict: allowed ? 'allowed' : 'blocked', reason });
        plan.push({ repo, repoId, revision, verdict, allowed, reason, scope });
      }
      const allAllowed = plan.every((p) => p.allowed);
      const provenanceHash = sha(norm.canonicalJson({ path_hash: row.path_hash, repos: repoSummaries, ownership: sel.ownership, scope: sel.permissionScope || 'train_and_eval', declared: sel.declaredLicense || null }));
      db.run('UPDATE dataset_sources SET source_type = ?, repository_id = ?, revision = ?, declared_license = ?, detected_license = ?, license_id = ?, license_verdict = ?, license_reason = ?, ownership = ?, permission_scope = ?, provenance_hash = ?, status = ?, file_counts_json = ?, updated_at = ? WHERE source_id = ?',
        plan.some((p) => p.repo.git) ? 'local_repository' : 'local_folder', plan.length === 1 ? plan[0].repoId : null, plan[0].revision, sel.declaredLicense || null, plan.map((p) => p.verdict.detected || 'none').join(', ').slice(0, 200),
        plan.map((p) => p.verdict.license_id).join(', ').slice(0, 200), allAllowed ? 'allowed' : (plan.some((p) => p.allowed) ? 'allowed' : 'blocked'), plan.filter((p) => !p.allowed).map((p) => p.reason).join(' | ').slice(0, 500) || plan[0].reason,
        sel.ownership || 'third_party', sel.permissionScope || 'train_and_eval', provenanceHash, plan.some((p) => p.allowed) ? 'provenance_recorded' : 'blocked', JSON.stringify({ repos: repoSummaries }), now(), row.source_id);
      audit.append('user', 'dataset.source.provenance', 'source', row.source_id, { repos: repoSummaries.map((r) => ({ id: r.repository_id, license: r.license_id, verdict: r.verdict })), ownership: sel.ownership || 'third_party', attested: sel.attested === true });

      for (const p of plan) {
        if (!p.allowed) { blocked.push({ source: row.display_name, repository: p.repo.rel || '(root)', reason: p.reason }); audit.append('system', 'dataset.repo.blocked', 'source', row.source_id, { repo: p.repoId, reason: p.reason }); continue; }
        sourcesOut.push({ source_id: row.source_id, repository_id: p.repoId, display_name: row.display_name, revision: p.revision, license_id: p.verdict.license_id, license_verdict: 'allowed', permission_scope: p.scope, ownership: sel.ownership || 'third_party', provenance_hash: provenanceHash });
        // 2) read it
        const budget = { files: 0, bytes: 0, stopped: false };
        const walked = await ingest.walkRepository(p.repo.dir, real, budget, nested.filter((n) => n !== path.resolve(p.repo.dir)));
        walked.warnings.forEach((w) => warnings.push(w));
        for (const s of walked.skipped) {
          skippedCounts[s.reason] = (skippedCounts[s.reason] || 0) + 1;
          if (rejected.length < MAX_REJECTION_ENTRIES && !['excluded_directory', 'unsupported_file_type', 'lockfile'].includes(s.reason)) rejected.push({ label: 'rejected', source_uri: uri(row.display_name, p.repo.rel, s.rel), repository_id: p.repoId, reasons: [s.reason], content_hash: null });
        }
        const sourceType = p.repo.git ? 'local_repository' : 'local_folder';
        for (const f of walked.files) candidates.push(...evaluateFile(f, { row, p, sourceType, opts }));
        for (const j of walked.jsonl) candidates.push(...evaluateJsonl(j, { row, p, opts }));
      }
    }

    // gate results -> rejections; accepted -> items for dedup
    const accepted = [];
    for (const c of candidates) { if (c.reasons.length) rejected.push({ label: 'rejected', source_uri: c.source_uri, repository_id: c.repository_id, reasons: c.reasons, content_hash: c.hashForReject || null }); else accepted.push(c); }
    accepted.sort((a, b) => (a.repository_id + a.source_uri < b.repository_id + b.source_uri ? -1 : 1));

    // exact + near duplicates
    const dr = dd.dedup(accepted.map((c, i) => ({ id: String(i), hash: c.content_hash, text: c.dedupText, repo: c.repository_id })));
    let kept = [];
    accepted.forEach((c, i) => {
      if (dr.exactDuplicates.has(String(i))) { rejected.push({ label: 'rejected', source_uri: c.source_uri, repository_id: c.repository_id, reasons: ['exact_duplicate'], content_hash: c.content_hash }); return; }
      c.cluster_id = dr.clusters.get(String(i)) || null; c.bands = dd.bandKeys(dr.sigs.get(String(i))); kept.push(c);
    });

    // contamination: a training dataset must not contain anything near a sealed example; a sealed collection must not contain anything near training data
    const other = otherSideIndex(role);
    const contamination = { checkedAgainst: other.datasets, excluded: 0 };
    if (other.rows.length) {
      const byHash = new Set(other.rows.map((r) => r.content_hash)); const byBand = new Map();
      other.rows.forEach((r, i) => (r.lsh_bands || '').split(' ').filter(Boolean).forEach((k) => { let a = byBand.get(k); if (!a) byBand.set(k, (a = new Set())); a.add(i); }));
      kept = kept.filter((c) => {
        let hit = byHash.has(c.content_hash);
        if (!hit) { const votes = new Map(); for (const k of c.bands) for (const i of byBand.get(k) || []) votes.set(i, (votes.get(i) || 0) + 1); for (const v of votes.values()) if (v / dd.BANDS >= NEAR_BAND_FRACTION) { hit = true; break; } }
        if (hit) { contamination.excluded++; rejected.push({ label: 'rejected', source_uri: c.source_uri, repository_id: c.repository_id, reasons: [role === 'train' ? 'sealed_contamination' : 'overlaps_training_data'], content_hash: c.content_hash }); }
        return !hit;
      });
    }
    if (!kept.length) {
      audit.append('system', 'dataset.import.empty', 'dataset', null, { blocked: blocked.length, rejected: rejected.length });
      return { created: false, outcome: blocked.length && !sourcesOut.length ? 'BLOCKED' : 'EMPTY', blocked, rejectedCount: rejected.length, reasons: tally(rejected), skipped: skippedCounts, warnings };
    }

    // split
    let split;
    if (role === 'sealed_eval') { split = { assignment: new Map(kept.map((c, i) => [i, 'sealed'])), groups: new Set(kept.map((c) => c.repository_id)).size, warnings: [], ratios: { sealed: 1 }, algorithm: 'sealed-all', seed: 'n/a', counts: { sealed: kept.length }, chronological: null }; }
    else split = splitter.splitExamples(kept.map((c, i) => ({ id: i, repo: c.repository_id, cluster: c.cluster_id, time: c.source_time })), { seed: (req.split && req.split.seed) || 'sms-seed-1', ratios: req.split && req.split.ratios, chronological: req.split && req.split.chronological });

    // build the final example rows
    const parameters = { redaction_version: REDACTION_VERSION, max_tokens: opts.maxTokens, min_tokens: opts.minTokens, min_quality: opts.minQuality, max_secrets_per_file: opts.maxSecretsPerFile, near_duplicate_threshold: dd.THRESHOLD, near_duplicate: 'minhash-128/lsh-32x4/word-5gram', exact_duplicate: 'sha256(task,messages,target)' };
    const provs = sourcesOut.map((s) => s.provenance_hash + ':' + s.repository_id);
    const rowsNoId = kept.map((c, i) => ({ c, split: split.assignment.get(i) }));
    const contentRoot = manifestLib.contentRootOf(rowsNoId.map(({ c, split: s }) => ({ split: s, content_hash: c.content_hash, example_id: c.example_id })));
    const datasetId = manifestLib.datasetIdFor(role, req.name, provs, contentRoot, Object.assign({}, parameters, { split: { a: split.algorithm, s: split.seed, r: split.ratios } }));

    const existing = db.get('SELECT dataset_id, manifest_hash FROM datasets WHERE dataset_id = ?', datasetId);
    if (existing) { audit.append('user', 'dataset.import.duplicate', 'dataset', datasetId, {}); return { created: false, outcome: 'ALREADY_EXISTS', datasetId, blocked, warnings }; }

    const examples = rowsNoId.map(({ c, split: s }) => ({
      example_id: c.example_id, dataset_id: datasetId, source_type: c.source_type, source_uri: c.source_uri, source_revision: c.source_revision, license_id: c.license_id, permission_scope: c.permission_scope,
      repository_id: c.repository_id, task_type: c.task_type, messages: c.messages, target: c.target, verification: c.verification, quality_score: c.quality_score, split: s,
      content_hash: c.content_hash, redaction_version: REDACTION_VERSION, created_at: createdAt, source_time: c.source_time || null, cluster_id: c.cluster_id
    }));
    const counts = { included: examples.length, by_split: split.counts, rejected: rejected.length, rejected_by_reason: tally(rejected), skipped_by_reason: skippedCounts, blocked_repositories: blocked.length, near_duplicate_clusters: new Set(examples.map((e) => e.cluster_id).filter(Boolean)).size, contamination_excluded: contamination.excluded };
    const built = manifestLib.build({
      datasetId, role, name: req.name, createdAt, sources: sourcesOut, parameters,
      split: { algorithm: split.algorithm, seed: split.seed, ratios: split.ratios, chronological: split.chronological, group_count: split.groups, warnings: split.warnings },
      tokenizer: { kind: 'estimate-chars-per-token', exact: false, chars_per_token: norm.CHARS_PER_TOKEN },
      examples, rejected, counts
    });
    const folder = (role === 'sealed_eval' ? 'sealed/' : 'datasets/') + datasetId;
    manifestLib.write(store, built, folder);

    db.tx(() => {
      db.run('INSERT INTO datasets(dataset_id, name, version, role, status, manifest_hash, manifest_rel_path, example_count, split_counts_json, split_algorithm, split_seed, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        datasetId, req.name, 1, role, 'ready', built.manifest.manifest_hash, folder + '/manifest.json', examples.length, JSON.stringify(split.counts), split.algorithm, split.seed, createdAt, 'user');
      const ins = 'INSERT INTO dataset_examples_index(dataset_id, example_id, content_hash, repository_id, split, cluster_id, task_type, quality_score, tokens_estimate, lsh_bands) VALUES (?,?,?,?,?,?,?,?,?,?)';
      examples.forEach((e, i) => db.run(ins, datasetId, e.example_id, e.content_hash, e.repository_id, e.split, e.cluster_id, e.task_type, e.quality_score, e.verification.tokens_estimate, kept[i].bands.join(' ')));
      for (const s of new Set(sourcesOut.map((x) => x.source_id))) db.run('UPDATE dataset_sources SET dataset_id = ?, status = ?, updated_at = ? WHERE source_id = ?', datasetId, 'ingested', now(), s);
      audit.append('user', 'dataset.import', 'dataset', datasetId, { role, name: req.name, included: examples.length, rejected: rejected.length, blockedRepos: blocked.length, manifest: built.manifest.manifest_hash.slice(0, 16) });
    });
    return { created: true, outcome: 'CREATED', datasetId, role, manifestHash: built.manifest.manifest_hash, counts, skipped: skippedCounts, splitWarnings: split.warnings, blocked, warnings };
  }

  /* one code file -> zero or one candidate */
  function evaluateFile(f, ctx) {
    const { row, p, sourceType, opts } = ctx;
    const source_uri = uri(row.display_name, p.repo.rel, f.rel);
    const base = { source_uri, repository_id: p.repoId, reasons: [], hashForReject: sha(f.text) };
    const inj = scan.injectionMarkers(f.text);
    if (inj.length) return [Object.assign(base, { reasons: ['possible_prompt_injection'] })];
    const red = scan.redactText(f.text);
    if (red.severe) return [Object.assign(base, { reasons: ['private_key_material'] })];
    if (red.secrets > opts.maxSecretsPerFile) return [Object.assign(base, { reasons: ['secret_dense'] })];
    const syn = ingest.syntaxCheck(f.language, f.text);          // on the ORIGINAL text: redaction can break syntax
    if (syn.status === 'syntax_failed') return [Object.assign(base, { reasons: ['syntax_error'] })];
    const ex = norm.codeCompletion(f, red.text);
    if (!ex) return [Object.assign(base, { reasons: ['too_short'] })];
    return [finish(ex, { base, row, p, sourceType, syn, red, language: f.language, time: f.mtime, opts })];
  }

  function evaluateJsonl(j, ctx) {
    const { row, p, opts } = ctx; const out = [];
    const lines = j.text.split('\n').filter(Boolean).slice(0, ingest.LIMITS.maxJsonlLines);
    lines.forEach((line, i) => {
      const source_uri = uri(row.display_name, p.repo.rel, j.rel) + '#L' + (i + 1);
      const base = { source_uri, repository_id: p.repoId, reasons: [], hashForReject: sha(line) };
      let obj; try { obj = JSON.parse(line); } catch (_) { out.push(Object.assign(base, { reasons: ['bad_json'] })); return; }
      const rec = norm.chatRecord(obj);
      if (rec.error) { out.push(Object.assign(base, { reasons: [rec.error] })); return; }
      const all = rec.messages.map((m) => m.content).concat(rec.target.content).join('\n');
      if (scan.injectionMarkers(all).length) { out.push(Object.assign(base, { reasons: ['possible_prompt_injection'] })); return; }
      const counts = {}; let secrets = 0, severe = false;
      const clean = (s) => { const r = scan.redactText(s); severe = severe || r.severe; secrets += r.secrets; for (const k of Object.keys(r.counts)) counts[k] = (counts[k] || 0) + r.counts[k]; return r.text; };
      rec.messages = rec.messages.map((m) => ({ role: m.role, content: clean(m.content) })); rec.target = { role: 'assistant', kind: 'chat_reply', content: clean(rec.target.content) };
      if (severe) { out.push(Object.assign(base, { reasons: ['private_key_material'] })); return; }
      if (secrets > opts.maxSecretsPerFile) { out.push(Object.assign(base, { reasons: ['secret_dense'] })); return; }
      out.push(finish(rec, { base, row, p, sourceType: 'local_jsonl', syn: { status: 'unchecked', method: 'none (chat record)' }, red: { counts, total: Object.values(counts).reduce((a, b) => a + b, 0) }, language: null, time: j.mtime, opts }));
    });
    return out;
  }

  function finish(ex, c) {
    const { base, row, p, syn, red, opts } = c;
    const text = ex.messages.map((m) => m.content).join('\n') + '\n' + ex.target.content;
    const tokens = norm.estimateTokens(text);
    const content_hash = norm.contentHashOf(ex.task_type, ex.messages, ex.target);
    base.hashForReject = content_hash;
    if (tokens > opts.maxTokens) { base.reasons.push('too_long'); return base; }
    if (norm.estimateTokens(ex.target.content) < opts.minTokens) { base.reasons.push('too_short'); return base; }
    const redactions = red.counts || {};
    const quality = norm.qualityScore(ex, { tokens, syntax: syn.status, redactions: red.total || 0 });
    if (quality < opts.minQuality) { base.reasons.push('low_quality'); return base; }
    return Object.assign(base, {
      example_id: 'ex_' + content_hash.slice(0, 24), content_hash, task_type: ex.task_type, messages: ex.messages, target: ex.target,
      source_type: c.sourceType, source_revision: p.revision, license_id: p.verdict.license_id, permission_scope: p.scope,
      verification: { status: syn.status === 'syntax_ok' ? 'syntax_ok' : 'unchecked', method: syn.method, language: c.language, redactions, tokens_estimate: tokens, tokens_exact: false },
      quality_score: quality, source_time: c.time || null, dedupText: ex.messages.map((m) => m.content).join('\n') + '\n' + ex.target.content
    });
  }

  function otherSideIndex(role) {
    const want = role === 'train' ? 'sealed_eval' : 'train';
    const ds = db.all('SELECT dataset_id FROM datasets WHERE role = ? AND status = ?', want, 'ready');
    if (!ds.length) return { datasets: 0, rows: [] };
    return { datasets: ds.length, rows: db.all('SELECT i.content_hash, i.lsh_bands FROM dataset_examples_index i JOIN datasets d ON d.dataset_id = i.dataset_id WHERE d.role = ? AND d.status = ?', want, 'ready') };
  }

  /* ---------- reading back ---------- */
  const list = () => db.all('SELECT dataset_id, name, role, status, example_count, split_counts_json, split_algorithm, split_seed, manifest_hash, created_at FROM datasets ORDER BY created_at DESC LIMIT 200').map((r) => Object.assign(r, { splits: JSON.parse(r.split_counts_json) }));
  function get(datasetId) {
    const r = db.get('SELECT * FROM datasets WHERE dataset_id = ?', datasetId);
    if (!r) return null;
    let m = null; try { m = JSON.parse(store.readText(r.manifest_rel_path)); } catch (_) { /* reported by verify */ }
    return { dataset_id: r.dataset_id, name: r.name, role: r.role, status: r.status, manifest_hash: r.manifest_hash, example_count: r.example_count, created_at: r.created_at, sources: m ? m.sources : [], counts: m ? m.counts : null, split: m ? m.split : null, tokenizer: m ? m.tokenizer : null, parameters: m ? m.parameters : null };
  }
  function verify(datasetId) {
    const r = db.get('SELECT * FROM datasets WHERE dataset_id = ?', datasetId);
    if (!r) throw policy.err('NO_SUCH_DATASET', 'unknown dataset');
    const folder = r.manifest_rel_path.replace(/\/manifest\.json$/, '');
    const res = manifestLib.verify(store, folder, r.manifest_hash, { datasetId, role: r.role });
    audit.append('system', res.ok ? 'dataset.verify.ok' : 'dataset.verify.failed', 'dataset', datasetId, { problems: res.problems.slice(0, 5) });
    return { ok: res.ok, problems: res.problems, checkedExamples: res.manifest ? res.manifest.counts.included : 0 };
  }
  // what a training job may bind to: a READY, verified, TRAINING dataset. A sealed collection is refused here, always.
  function resolveTrainingManifest(datasetId) {
    const r = db.get('SELECT * FROM datasets WHERE dataset_id = ?', datasetId);
    if (!r) throw policy.err('NO_SUCH_DATASET', 'unknown dataset');
    if (r.role !== 'train') throw policy.err('SEALED_NOT_FOR_TRAINING', 'a sealed evaluation collection can never be used for training');
    if (r.status !== 'ready') throw policy.err('DATASET_NOT_READY', 'the dataset is not ready');
    const v = manifestLib.verify(store, r.manifest_rel_path.replace(/\/manifest\.json$/, ''), r.manifest_hash, { datasetId, role: 'train' });
    if (!v.ok) throw policy.err('DATASET_INTEGRITY', 'the dataset failed its integrity check: ' + v.problems[0]);
    return { datasetId, manifestHash: r.manifest_hash, manifestRelPath: r.manifest_rel_path, splitCounts: JSON.parse(r.split_counts_json) };
  }

  return { approveSource, pickSource, listSources, importDataset, list, get, verify, resolveTrainingManifest, DEFAULTS, BLOCK };
}

const uri = (display, repoRel, rel) => 'local://' + display + '/' + (repoRel ? repoRel + '/' : '') + rel;
function tally(rej) { const t = {}; for (const r of rej) for (const x of r.reasons) t[x] = (t[x] || 0) + 1; return t; }

module.exports = { createDatasetService, DEFAULTS, SPLIT_ALGORITHM, DATASET_FACTORY_VERSION };

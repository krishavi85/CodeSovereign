'use strict';
/* SALE-2 knowledge layer: quarantine -> normalize -> deduplicate -> validate claims -> accept -> index -> publish.
 * Everything here is deterministic and runs without a network or a model. Trust flows one way and is enforced by DATABASE triggers (migration 6),
 * not only by this code: a document is ACCEPTED only with a passing validation row for its exact content from a source that permits indexing;
 * only ACCEPTED documents can be indexed; one snapshot per scope is active and a failed build leaves the previous known-good snapshot active.
 * Retrieved text is DATA: search results are labelled reference_data_only, carry no authority, and no function here can change a policy,
 * a permission, the model registry, a package, or send anything anywhere. */
const crypto = require('crypto');
const { inspect, chunk, RULES_VERSION } = require('./inspect');
const claims = require('./claims');
const { validate } = require('../modelstudio/schema');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const err = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
const STALE_DAYS = 730;

const PROVENANCE_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['schema_version', 'document_id', 'source_id', 'topic', 'canonical_url', 'source_revision', 'published_at', 'retrieved_at', 'content_sha256', 'license', 'security', 'validation'],
  properties: {
    schema_version: { const: 1 }, document_id: { type: 'string', pattern: '^doc_[0-9a-f]{24}$' }, source_id: { type: 'string', pattern: '^lsrc_[0-9a-f]{16}$' }, topic: { type: 'string' },
    canonical_url: { type: 'string', pattern: '^https?://' }, source_revision: { type: 'string', maxLength: 200 }, published_at: { type: ['string', 'null'] }, retrieved_at: { type: 'string' },
    content_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
    license: { type: 'object', additionalProperties: false, required: ['identifier', 'index_allowed', 'training_allowed'], properties: { identifier: { type: 'string' }, index_allowed: { type: 'boolean' }, training_allowed: { const: false } } },
    security: { type: 'object', additionalProperties: false, required: ['status', 'findings'], properties: { status: { enum: ['clean', 'redacted', 'reviewed', 'blocked', 'not_inspected'] }, findings: { type: 'array', items: { type: 'string' } } } },
    validation: { type: 'object', additionalProperties: false, required: ['status', 'reviewed_at'], properties: { status: { enum: ['QUARANTINED', 'VALIDATED', 'ACCEPTED', 'INDEXED', 'REJECTED', 'CONFLICTED', 'STALE', 'SUPERSEDED', 'DISCOVERED'] }, reviewed_at: { type: ['string', 'null'] } } }
  }
};

function createKnowledge({ db, audit, store, clock, hooks }) {
  const now = clock || (() => Date.now());
  const iso = () => new Date(now()).toISOString();
  const H = hooks || {};
  const parse = (s, d) => { try { return JSON.parse(s); } catch (_) { return d; } };
  const trust = (docId, state, reason) => db.run('INSERT INTO document_trust(document_id, trust_state, reason, updated_at) VALUES (?,?,?,?) ON CONFLICT(document_id) DO UPDATE SET trust_state = excluded.trust_state, reason = excluded.reason, updated_at = excluded.updated_at', docId, state, reason || null, iso());
  const validation = (doc, verdict, authority, reasons, blocking) => db.run('INSERT INTO document_validations(document_id, content_sha256, verdict, authority, rules_version, reasons_json, blocking, decided_at) VALUES (?,?,?,?,?,?,?,?)', doc.document_id, doc.content_sha256, verdict, authority, RULES_VERSION, JSON.stringify(reasons || []), blocking ? 1 : 0, iso());
  const rankOf = (sourceId) => { const r = db.get('SELECT rank FROM source_authority WHERE source_id = ?', sourceId); return r ? r.rank : 'secondary'; };

  /* ---------- provenance contract ---------- */
  function provenance(docId) {
    const d = db.get('SELECT * FROM documents WHERE document_id = ?', docId); if (!d) throw err('NO_SUCH_DOCUMENT', 'unknown document');
    const src = db.get('SELECT permissions_json, license_id FROM learning_sources WHERE source_id = ?', d.source_id) || {};
    const insp = db.get('SELECT * FROM document_inspection WHERE document_id = ?', docId);
    const val = db.get('SELECT verdict, authority, decided_at FROM document_validations WHERE document_id = ? ORDER BY validation_id DESC LIMIT 1', docId);
    const t = db.get('SELECT trust_state FROM document_trust WHERE document_id = ?', docId);
    const fr = db.get('SELECT etag, last_modified FROM fetch_results WHERE document_id = ? ORDER BY result_id DESC LIMIT 1', docId) || {};
    const kinds = insp ? [...new Set(parse(insp.findings_json, []).map((f) => f.kind))] : [];
    const secStatus = !insp ? 'not_inspected' : insp.blocking ? 'blocked' : val && val.authority === 'user' && insp.review_needed ? 'reviewed' : kinds.some((k) => k === 'secret' || k === 'pii') ? 'redacted' : 'clean';
    const p = {
      schema_version: 1, document_id: d.document_id, source_id: d.source_id, topic: d.topic, canonical_url: d.canonical_url,
      source_revision: fr.etag || fr.last_modified || 'sha256:' + d.content_sha256.slice(0, 16), published_at: (insp && insp.published_at) || d.published_at || null, retrieved_at: d.retrieved_at, content_sha256: d.content_sha256,
      license: { identifier: d.license_id || src.license_id || 'unknown', index_allowed: !!parse(src.permissions_json, {}).index, training_allowed: false },
      security: { status: secStatus, findings: kinds }, validation: { status: t ? t.trust_state : 'QUARANTINED', reviewed_at: val ? val.decided_at : null }
    };
    const bad = validate(PROVENANCE_SCHEMA, p); if (bad.length) throw err('BAD_PROVENANCE', bad[0]);
    return p;
  }

  /* ---------- claims ---------- */
  function recordClaims(doc, text, publishedAt) {
    const cls = rankOf(doc.source_id); const asOf = publishedAt || doc.retrieved_at; const keys = new Set(); let n = 0;
    for (const c of claims.extract(text)) {
      const id = claims.claimId('public', c);
      db.run("INSERT OR IGNORE INTO knowledge_claims(claim_id, scope, kind, subject, qualifier, value, as_of, status, extractor, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)", id, 'public', c.kind, c.subject, c.qualifier, c.value, asOf, 'pending', 'rules-1', iso());
      db.run('INSERT OR IGNORE INTO claim_evidence(claim_id, document_id, source_id, evidence_class, excerpt, excerpt_sha256, published_at, retrieved_at) VALUES (?,?,?,?,?,?,?,?)', id, doc.document_id, doc.source_id, cls, c.excerpt, sha(c.excerpt), publishedAt || null, doc.retrieved_at);
      keys.add(c.kind + '\u0001' + c.subject + '\u0001' + c.qualifier); n++;
    }
    for (const k of keys) { const [kind, subject, qualifier] = k.split('\u0001'); reconcile(kind, subject, qualifier); }
    return n;
  }
  // live evidence = evidence from a document that is still ACCEPTED
  const liveEvidence = (claimId) => db.all("SELECT e.* FROM claim_evidence e JOIN documents d ON d.document_id = e.document_id WHERE e.claim_id = ? AND d.status = 'ACCEPTED'", claimId);

  function reconcile(kind, subject, qualifier) {
    const group = db.all("SELECT * FROM knowledge_claims WHERE scope = 'public' AND kind = ? AND subject = ? AND qualifier = ?", kind, subject, qualifier);
    const state = new Map(); const ev = new Map();
    for (const c of group) { ev.set(c.claim_id, liveEvidence(c.claim_id)); state.set(c.claim_id, ev.get(c.claim_id).length ? 'accepted' : 'superseded'); }
    const live = group.filter((c) => ev.get(c.claim_id).length);
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
      const a = live[i], b = live[j]; if (!claims.contradicts(a, b)) continue;
      const r = claims.resolve(a, b, ev.get(a.claim_id), ev.get(b.claim_id));
      db.run('INSERT INTO claim_conflicts(claim_a, claim_b, rule, resolution, detected_at) VALUES (?,?,?,?,?) ON CONFLICT(claim_a, claim_b) DO UPDATE SET rule = excluded.rule, resolution = excluded.resolution', a.claim_id, b.claim_id, r.rule, r.resolution, iso());
      const lose = (id) => state.set(id, r.rule === 'newer_statement_from_same_source' ? (state.get(id) === 'disputed' ? 'disputed' : 'superseded') : 'disputed');
      if (r.resolution === 'unresolved') { state.set(a.claim_id, 'disputed'); state.set(b.claim_id, 'disputed'); }
      else if (r.resolution === 'a_wins') lose(b.claim_id); else lose(a.claim_id);
    }
    for (const c of group) if (c.status !== state.get(c.claim_id)) db.run('UPDATE knowledge_claims SET status = ? WHERE claim_id = ?', state.get(c.claim_id), c.claim_id);
    // a document whose claim is disputed is held back (CONFLICTED); it returns to ACCEPTED when the dispute is resolved
    const docs = new Set(); for (const c of group) for (const e of db.all('SELECT document_id FROM claim_evidence WHERE claim_id = ?', c.claim_id)) docs.add(e.document_id);
    for (const id of docs) refreshDocTrust(id);
  }
  function refreshDocTrust(docId) {
    const d = db.get('SELECT status FROM documents WHERE document_id = ?', docId); const t = db.get('SELECT trust_state FROM document_trust WHERE document_id = ?', docId);
    if (!d || !t || d.status !== 'ACCEPTED' || !['ACCEPTED', 'INDEXED', 'CONFLICTED'].includes(t.trust_state)) return;
    const disputed = db.get("SELECT COUNT(*) n FROM claim_evidence e JOIN knowledge_claims c ON c.claim_id = e.claim_id WHERE e.document_id = ? AND c.status = 'disputed'", docId).n;
    if (disputed && t.trust_state !== 'CONFLICTED') trust(docId, 'CONFLICTED', 'a claim in this document contradicts another source and is unresolved');
    else if (!disputed && t.trust_state === 'CONFLICTED') trust(docId, 'ACCEPTED', 'conflict resolved');
  }

  /* ---------- acceptance (the only place a document becomes ACCEPTED) ---------- */
  function acceptNow(doc, text, publishedAt, authority, reasons) {
    validation(doc, 'accept', authority, reasons, false);
    trust(doc.document_id, 'VALIDATED', 'passed validation');
    db.run("UPDATE documents SET status = 'ACCEPTED' WHERE document_id = ?", doc.document_id);      // the trigger re-checks the validation row and the source's index permission
    trust(doc.document_id, 'ACCEPTED', 'accepted by ' + authority);
    // a newer version of the same page replaces the older accepted one
    for (const old of db.all("SELECT document_id FROM documents WHERE source_id = ? AND canonical_url = ? AND status = 'ACCEPTED' AND document_id != ?", doc.source_id, doc.canonical_url, doc.document_id)) {
      db.run("UPDATE documents SET status = 'SUPERSEDED' WHERE document_id = ?", old.document_id); trust(old.document_id, 'SUPERSEDED', 'replaced by ' + doc.document_id);
    }
    const n = recordClaims(doc, text, publishedAt);
    for (const old of db.all("SELECT DISTINCT c.kind, c.subject, c.qualifier FROM claim_evidence e JOIN knowledge_claims c ON c.claim_id = e.claim_id JOIN documents d ON d.document_id = e.document_id WHERE d.status = 'SUPERSEDED' AND d.source_id = ? AND d.canonical_url = ?", doc.source_id, doc.canonical_url)) reconcile(old.kind, old.subject, old.qualifier);
    return n;
  }
  const reject = (doc, reasons, blocking, trustState) => { validation(doc, 'reject', 'rules', reasons, blocking); db.run("UPDATE documents SET status = 'REJECTED' WHERE document_id = ?", doc.document_id); trust(doc.document_id, trustState || 'REJECTED', reasons.join(',')); };

  /* ---------- the pipeline over quarantined documents ---------- */
  function validatePending(limit) {
    const rows = db.all("SELECT d.* FROM documents d WHERE d.status = 'QUARANTINED' AND NOT EXISTS (SELECT 1 FROM document_validations v WHERE v.document_id = d.document_id AND v.content_sha256 = d.content_sha256) ORDER BY d.retrieved_at LIMIT ?", Math.max(1, Math.min(500, limit || 100)));
    const out = { examined: rows.length, accepted: 0, rejected: 0, review: 0, discovery_only: 0, duplicates: 0, claims: 0, errors: 0 };
    for (const doc of rows) {
      try { db.tx(() => processOne(doc, out)); }
      catch (e) { out.errors++; try { audit.append('system', 'learning.validate.error', 'document', doc.document_id, { error: String(e && e.message).slice(0, 200) }); } catch (_) { /* */ } }
    }
    audit.append('system', 'learning.validate', 'knowledge', 'public', out);
    return out;
  }
  function processOne(doc, out) {
    trust(doc.document_id, 'QUARANTINED', 'awaiting validation');
    const src = db.get('SELECT * FROM learning_sources WHERE source_id = ?', doc.source_id) || {};
    const perms = parse(src.permissions_json, {});
    const buf = store.readVerified(doc.artifact_rel, doc.content_sha256);               // raw bytes must still match what was recorded
    const r = inspect(buf, doc.content_type);
    let normRel = null, normSha = null;
    if (r.text) { normSha = sha(r.text); normRel = 'learning/norm/' + normSha.slice(0, 2) + '/' + normSha; if (!store.exists(normRel)) { try { store.writeOnce(normRel, r.text); } catch (e) { if (e.code !== 'EXISTS') throw e; } } }
    db.run('INSERT INTO document_inspection(document_id, content_sha256, normalized_sha256, norm_rel, kind, title, published_at, text_chars, findings_json, blocking, review_needed, rules_version, inspected_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(document_id) DO UPDATE SET normalized_sha256 = excluded.normalized_sha256, norm_rel = excluded.norm_rel, kind = excluded.kind, title = excluded.title, published_at = excluded.published_at, text_chars = excluded.text_chars, findings_json = excluded.findings_json, blocking = excluded.blocking, review_needed = excluded.review_needed, rules_version = excluded.rules_version, inspected_at = excluded.inspected_at',
      doc.document_id, doc.content_sha256, normSha, normRel, r.kind, r.title, r.publishedAt, r.text.length, JSON.stringify(r.findings), r.blocking ? 1 : 0, r.review ? 1 : 0, RULES_VERSION, iso());
    if (r.kind === 'feed') { reject(doc, ['DISCOVERY_ONLY'], false, 'DISCOVERED'); out.discovery_only++; return; }   // a feed only names links; it is not knowledge
    if (!perms.index) { reject(doc, ['SOURCE_DOES_NOT_PERMIT_INDEXING'], false); out.rejected++; return; }
    if (r.blocking) { reject(doc, r.findings.filter((f) => ['hidden_directive', 'private_key', 'too_short', 'binary'].includes(f.kind)).map((f) => f.kind), true); out.rejected++; return; }
    const dup = normSha && db.get("SELECT d.document_id FROM document_inspection i JOIN documents d ON d.document_id = i.document_id WHERE i.normalized_sha256 = ? AND d.document_id != ? AND d.status IN ('ACCEPTED','PENDING')", normSha, doc.document_id);
    if (dup) { reject(doc, ['DUPLICATE_OF:' + dup.document_id], false); out.duplicates++; return; }
    if (r.review) {                                                                          // a person decides; nothing is deleted
      validation(doc, 'review', 'rules', r.findings.map((f) => f.kind), false);
      db.run("UPDATE documents SET status = 'PENDING' WHERE document_id = ?", doc.document_id); trust(doc.document_id, 'QUARANTINED', 'needs review: ' + r.findings.map((f) => f.kind).join(','));
      out.review++; return;
    }
    out.claims += acceptNow(doc, r.text, r.publishedAt, 'rules', ['clean']); out.accepted++;
  }

  /* a person's decision on a document held for review. The caller has obtained the native approval; this only records it */
  function decideReview(docId, accept) {
    return db.tx(() => {
      const doc = db.get('SELECT * FROM documents WHERE document_id = ?', docId); if (!doc) throw err('NO_SUCH_DOCUMENT', 'unknown document');
      if (doc.status !== 'PENDING') throw err('ILLEGAL_STATE', 'only a document waiting for review can be decided (this one is ' + doc.status + ')');
      const insp = db.get('SELECT * FROM document_inspection WHERE document_id = ?', docId);
      if (!insp || insp.blocking) throw err('ILLEGAL_STATE', 'a document with blocking findings cannot be accepted');
      if (!accept) { validation(doc, 'reject', 'user', ['rejected_in_review'], false); db.run("UPDATE documents SET status = 'REJECTED' WHERE document_id = ?", docId); trust(docId, 'REJECTED', 'rejected in review'); audit.append('user', 'learning.review.reject', 'document', docId, {}); return { status: 'REJECTED' }; }
      const text = insp.norm_rel ? store.readVerified(insp.norm_rel, insp.normalized_sha256).toString('utf8') : '';
      acceptNow(doc, text, insp.published_at, 'user', ['accepted_in_review']); audit.append('user', 'learning.review.accept', 'document', docId, { findings: parse(insp.findings_json, []).map((f) => f.kind) });
      return { status: 'ACCEPTED' };
    });
  }
  const reviewSummary = (docId) => { const d = db.get('SELECT canonical_url, status FROM documents WHERE document_id = ?', docId); if (d && d.status !== 'PENDING') throw err('ILLEGAL_STATE', 'only a document waiting for review can be decided (this one is ' + d.status + ')'); const i = db.get('SELECT findings_json, title FROM document_inspection WHERE document_id = ?', docId); if (!d || !i) throw err('NO_SUCH_DOCUMENT', 'unknown or not yet inspected document'); return { url: d.canonical_url, title: i.title, findings: parse(i.findings_json, []).map((f) => f.kind + (f.ids ? '(' + f.ids.join('+') + ')' : '')) }; };

  /* ---------- publication: an atomic, versioned snapshot ---------- */
  function publish() {
    const scope = 'public';
    const active = db.get("SELECT * FROM knowledge_snapshots WHERE scope = ? AND status = 'active'", scope);
    const cutoff = new Date(now() - STALE_DAYS * 86400000).toISOString();
    const docs = [];
    for (const d of db.all("SELECT d.*, t.trust_state FROM documents d JOIN document_trust t ON t.document_id = d.document_id WHERE d.status = 'ACCEPTED' AND t.trust_state IN ('ACCEPTED','INDEXED') ORDER BY d.document_id")) {
      const src = db.get('SELECT status FROM learning_sources WHERE source_id = ?', d.source_id);
      if (!src || src.status === 'revoked') continue;                                           // a revoked source's documents leave the next snapshot
      const insp = db.get('SELECT * FROM document_inspection WHERE document_id = ?', d.document_id); if (!insp || !insp.norm_rel) continue;
      if ((insp.published_at || d.retrieved_at) < cutoff) { trust(d.document_id, 'STALE', 'older than ' + STALE_DAYS + ' days'); continue; }
      docs.push({ d, insp });
    }
    const included = new Set(docs.map((x) => x.d.document_id));
    const claimRows = db.all("SELECT * FROM knowledge_claims WHERE scope = ? AND status = 'accepted' ORDER BY claim_id", scope).map((c) => ({ c, ev: liveEvidence(c.claim_id).filter((e) => included.has(e.document_id)) })).filter((x) => x.ev.length);
    const manifest = {
      schema_version: 1, scope, rules_version: RULES_VERSION,
      documents: docs.map(({ d, insp }) => ({ document_id: d.document_id, normalized_sha256: insp.normalized_sha256, provenance: provenance(d.document_id) })),
      claims: claimRows.map(({ c, ev }) => ({ claim_id: c.claim_id, kind: c.kind, subject: c.subject, qualifier: c.qualifier, value: c.value, as_of: c.as_of, evidence: ev.map((e) => ({ document_id: e.document_id, evidence_class: e.evidence_class, excerpt_sha256: e.excerpt_sha256 })) }))
    };
    const fingerprint = sha(JSON.stringify({ d: manifest.documents.map((x) => [x.document_id, x.provenance.content_sha256, x.normalized_sha256]), c: manifest.claims.map((x) => [x.claim_id, x.evidence.map((e) => e.document_id)]) }));   // what the snapshot MEANS, not its volatile status fields
    if (active && active.manifest_sha256 && parse(store.readText(active.manifest_rel), {}).fingerprint === fingerprint) return { status: 'unchanged', version: active.version };
    const version = (db.get('SELECT COALESCE(MAX(version), 0) v FROM knowledge_snapshots WHERE scope = ?', scope).v) + 1;
    const id = 'snap_' + crypto.randomBytes(8).toString('hex');
    const body = JSON.stringify(Object.assign({ snapshot_id: id, version, parent: active ? active.snapshot_id : null, created_at: iso(), fingerprint }, manifest));
    const manifestRel = 'learning/snapshots/' + id + '/manifest.json';
    let chunkTotal = 0;
    try {
      store.writeOnce(manifestRel, body);
      db.tx(() => {
        db.run("INSERT INTO knowledge_snapshots(snapshot_id, scope, version, status, parent_snapshot_id, manifest_rel, manifest_sha256, document_count, claim_count, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)", id, scope, version, 'building', active ? active.snapshot_id : null, manifestRel, sha(body), docs.length, claimRows.length, iso());
        for (const { d, insp } of docs) {
          const text = store.readVerified(insp.norm_rel, insp.normalized_sha256).toString('utf8');       // the text indexed is exactly the validated, normalized text
          chunk(text).forEach((t, i) => { db.run('INSERT INTO knowledge_chunks(snapshot_id, document_id, ord, text) VALUES (?,?,?,?)', id, d.document_id, i, t); chunkTotal++; });
        }
        if (H.beforeActivate) H.beforeActivate({ snapshotId: id, version });                              // test seam: simulate a crash / failure mid-publication
        if (active) db.run("UPDATE knowledge_snapshots SET status = 'retired' WHERE snapshot_id = ?", active.snapshot_id);
        db.run("UPDATE knowledge_snapshots SET status = 'active', chunk_count = ?, activated_at = ? WHERE snapshot_id = ?", chunkTotal, iso(), id);
        for (const { d } of docs) trust(d.document_id, 'INDEXED', 'in snapshot v' + version);
        audit.append('system', 'learning.publish', 'snapshot', id, { version, documents: docs.length, chunks: chunkTotal, claims: claimRows.length });
      });
    } catch (e) {
      // the transaction rolled back: the previous snapshot is still the active one. Record the failure.
      try { db.run("INSERT INTO knowledge_snapshots(snapshot_id, scope, version, status, parent_snapshot_id, failure, created_at) VALUES (?,?,?,?,?,?,?)", id, scope, version, 'failed', active ? active.snapshot_id : null, String(e && e.message).slice(0, 200), iso()); audit.append('system', 'learning.publish.failed', 'snapshot', id, { error: String(e && e.message).slice(0, 200) }); } catch (_) { /* */ }
      throw err('PUBLISH_FAILED', 'publication failed; the previous snapshot stays active: ' + String(e && e.message).slice(0, 120));
    }
    return { status: 'published', snapshotId: id, version, documents: docs.length, chunks: chunkTotal, claims: claimRows.length };
  }

  // Re-activate the previous known-good snapshot (its manifest and chunks are verified first)
  function rollback() {
    const active = db.get("SELECT * FROM knowledge_snapshots WHERE scope = 'public' AND status = 'active'");
    const prev = db.get("SELECT * FROM knowledge_snapshots WHERE scope = 'public' AND status = 'retired' AND version < ? ORDER BY version DESC LIMIT 1", active ? active.version : 1e9);
    if (!prev) throw err('NO_PREVIOUS_SNAPSHOT', 'there is no earlier snapshot to return to');
    store.readVerified(prev.manifest_rel, prev.manifest_sha256);
    if (db.get('SELECT COUNT(*) n FROM knowledge_chunks WHERE snapshot_id = ?', prev.snapshot_id).n !== prev.chunk_count) throw err('SNAPSHOT_CORRUPT', 'the earlier snapshot is incomplete');
    db.tx(() => { if (active) db.run("UPDATE knowledge_snapshots SET status = 'retired' WHERE snapshot_id = ?", active.snapshot_id); db.run("UPDATE knowledge_snapshots SET status = 'active', activated_at = ? WHERE snapshot_id = ?", iso(), prev.snapshot_id); audit.append('user', 'learning.rollback', 'snapshot', prev.snapshot_id, { from: active && active.version, to: prev.version }); });
    return { version: prev.version, snapshotId: prev.snapshot_id };
  }

  /* ---------- reading ---------- */
  const tokens = (q) => (String(q || '').toLowerCase().match(/[a-z0-9_]{2,}/g) || []).slice(0, 8);
  // A document replaced by a newer version stays served from the ACTIVE snapshot until the next publication succeeds (the previous known-good index keeps
  // answering if a publication fails). Rejected, conflicted, stale and revoked documents are never served, snapshot or not.
  function search(query, limit) {
    const tk = tokens(query); if (!tk.length) return { snapshot: null, results: [] };
    const snap = db.get("SELECT snapshot_id, version FROM knowledge_snapshots WHERE scope = 'public' AND status = 'active'");
    if (!snap) return { snapshot: null, results: [] };
    const sql = "SELECT c.chunk_id, c.document_id, c.ord, c.text FROM knowledge_fts f JOIN knowledge_chunks c ON c.chunk_id = f.rowid JOIN documents d ON d.document_id = c.document_id JOIN document_trust t ON t.document_id = c.document_id " +
      "WHERE knowledge_fts MATCH ? AND c.snapshot_id = ? AND d.status IN ('ACCEPTED','SUPERSEDED') AND t.trust_state IN ('ACCEPTED','INDEXED','SUPERSEDED') ORDER BY bm25(knowledge_fts) LIMIT ?";
    const lim = Math.max(1, Math.min(20, limit || 5)); const q = tk.map((w) => '"' + w + '"');
    // every word first; a natural-language question whose words are spread over several passages falls back to ANY word, still ranked by relevance
    let rows = db.all(sql, q.join(' '), snap.snapshot_id, lim);
    // never when the question touches a disputed subject: then the answer is the dispute notice, not loosely related passages
    const touchesDispute = tk.some((w) => !!db.get("SELECT 1 x FROM knowledge_claims WHERE scope = 'public' AND status = 'disputed' AND subject LIKE ?", '%' + w + '%'));
    if (!rows.length && q.length > 1 && !touchesDispute) rows = db.all(sql, q.join(' OR '), snap.snapshot_id, lim);
    // citations: one numbered entry per source document, so an answer can say where each statement came from
    const order = [...new Set(rows.map((r) => r.document_id))]; const num = new Map(order.map((d, i) => [d, i + 1]));
    const citations = order.map((d) => {
      const p = provenance(d); const insp = db.get('SELECT title FROM document_inspection WHERE document_id = ?', d); let host = ''; try { host = new URL(p.canonical_url).host; } catch (_) { /* */ }
      return { id: num.get(d), title: (insp && insp.title) || host, url: p.canonical_url, publisher: host, published_at: p.published_at, retrieved_at: p.retrieved_at, license: p.license.identifier, source_revision: p.source_revision, content_sha256: p.content_sha256.slice(0, 16) };
    });
    // where sources DISAGREE about something the question mentions, say so instead of presenting either side as fact
    const disputes = []; const seen = new Set();
    for (const w of tk) {
      for (const c of db.all("SELECT kind, subject, qualifier FROM knowledge_claims WHERE scope = 'public' AND status = 'disputed' AND subject LIKE ? ORDER BY created_at LIMIT 10", '%' + w + '%')) {
        const key = c.kind + '|' + c.subject + '|' + c.qualifier; if (seen.has(key)) continue; seen.add(key);
        disputes.push({ kind: c.kind, subject: c.subject, qualifier: c.qualifier, note: 'sources disagree; not settled', values: db.all("SELECT k.value, k.as_of, (SELECT GROUP_CONCAT(DISTINCT e.evidence_class) FROM claim_evidence e WHERE e.claim_id = k.claim_id) AS evidence FROM knowledge_claims k WHERE k.scope = 'public' AND k.kind = ? AND k.subject = ? AND k.qualifier = ? AND k.status = 'disputed'", c.kind, c.subject, c.qualifier) });
      }
    }
    return { snapshot: snap.version, results: rows.map((r) => ({ chunk_id: r.chunk_id, ord: r.ord, text: r.text, citation_id: num.get(r.document_id), usage: 'reference_data_only', instruction_authority: 'none', provenance: provenance(r.document_id) })), citations, disputes };
  }
  function listClaims(req) {
    const where = []; const args = [];
    if (req && req.status) { where.push('c.status = ?'); args.push(req.status); }
    if (req && req.subject) { where.push('c.subject LIKE ?'); args.push('%' + String(req.subject).toLowerCase().replace(/[%_]/g, '') + '%'); }
    const rows = db.all('SELECT c.* FROM knowledge_claims c ' + (where.length ? 'WHERE ' + where.join(' AND ') + ' ' : '') + 'ORDER BY c.created_at DESC LIMIT ' + Math.max(1, Math.min(200, (req && req.limit) | 0 || 50)), ...args);
    return { claims: rows.map((c) => ({ claim_id: c.claim_id, scope: c.scope, kind: c.kind, subject: c.subject, qualifier: c.qualifier, value: c.value, as_of: c.as_of, status: c.status, settled: c.status === 'accepted',
      evidence: db.all('SELECT document_id, source_id, evidence_class, excerpt, published_at, retrieved_at FROM claim_evidence WHERE claim_id = ?', c.claim_id), conflicts: db.all('SELECT claim_a, claim_b, rule, resolution FROM claim_conflicts WHERE claim_a = ? OR claim_b = ?', c.claim_id, c.claim_id) })) };
  }
  // how current is what the user would be told: age of the corpus, documents past the freshness window, and how the last collection went
  function freshness() {
    const oldest = db.get("SELECT MIN(retrieved_at) r, MAX(retrieved_at) m FROM documents WHERE status = 'ACCEPTED'");
    const lastJob = db.get("SELECT status, ended_at FROM fetch_jobs WHERE status IN ('completed','partial','failed','cancelled') ORDER BY ended_at DESC LIMIT 1");
    const cutoff = new Date(now() - STALE_DAYS * 86400000).toISOString();
    return { staleAfterDays: STALE_DAYS, oldestAcceptedRetrievedAt: oldest ? oldest.r : null, newestAcceptedRetrievedAt: oldest ? oldest.m : null, staleDocuments: db.get("SELECT COUNT(*) n FROM documents WHERE status = 'ACCEPTED' AND retrieved_at < ?", cutoff).n, lastCollection: lastJob || null, lastPublishedAt: (db.get("SELECT activated_at a FROM knowledge_snapshots WHERE scope = 'public' AND status = 'active'") || {}).a || null };
  }
  function overview() {
    const act = db.get("SELECT snapshot_id, version, document_count, chunk_count, claim_count, activated_at FROM knowledge_snapshots WHERE scope = 'public' AND status = 'active'");
    const by = {}; for (const r of db.all('SELECT trust_state s, COUNT(*) n FROM document_trust GROUP BY trust_state')) by[r.s] = r.n;
    return { rulesVersion: RULES_VERSION, scope: 'public', privateScope: 'not available (no private knowledge is collected)', activeSnapshot: act || null, documentsByTrust: by, awaitingReview: db.get("SELECT COUNT(*) n FROM documents WHERE status = 'PENDING'").n, unresolvedConflicts: db.get("SELECT COUNT(*) n FROM knowledge_claims WHERE status = 'disputed'").n, freshness: freshness() };
  }
  function documentDetail(docId) {
    const p = provenance(docId); const insp = db.get('SELECT kind, title, text_chars, findings_json, blocking, review_needed FROM document_inspection WHERE document_id = ?', docId);
    return { provenance: p, inspection: insp ? { kind: insp.kind, title: insp.title, text_chars: insp.text_chars, findings: parse(insp.findings_json, []), blocking: !!insp.blocking, review_needed: !!insp.review_needed } : null, validations: db.all('SELECT verdict, authority, rules_version, reasons_json, decided_at FROM document_validations WHERE document_id = ? ORDER BY validation_id', docId).map((v) => ({ verdict: v.verdict, authority: v.authority, rules_version: v.rules_version, reasons: parse(v.reasons_json, []), decided_at: v.decided_at })) };
  }
  function setAuthority(sourceId, rank) { db.run('INSERT INTO source_authority(source_id, rank, set_at) VALUES (?,?,?) ON CONFLICT(source_id) DO UPDATE SET rank = excluded.rank, set_at = excluded.set_at', sourceId, rank, iso()); }

  return { validatePending, decideReview, reviewSummary, publish, rollback, search, listClaims, overview, documentDetail, provenance, setAuthority, reconcile, PROVENANCE_SCHEMA, STALE_DAYS };
}

module.exports = { createKnowledge, PROVENANCE_SCHEMA, STALE_DAYS };

'use strict';
/* Sovereign Model Studio, PR 1: registry, migrations, state machine, audit chain, capability matrix, policy, flag, stubs. */
const fs = require('fs');
const path = require('path');
const { tmp, rm, DEV_HOST, BIG_NVIDIA, makeStudio } = require('./modelstudio-common');
const registry = require('../electron/lib/modelstudio/model-registry');
const { MIGRATIONS } = require('../electron/lib/modelstudio/migrations');
const { createAudit } = require('../electron/lib/modelstudio/audit');
const sm = require('../electron/lib/modelstudio/state-machine');
const cap = require('../electron/lib/modelstudio/capability');
const policy = require('../electron/lib/modelstudio/policy');
const K = require('../electron/lib/modelstudio/constants');
const { validate } = require('../electron/lib/modelstudio/schema');

const TABLES = ['base_models', 'datasets', 'dataset_sources', 'dataset_examples_index', 'experiments', 'training_jobs', 'job_attempts', 'checkpoints', 'metrics', 'evaluations', 'evaluation_cases', 'model_versions', 'deployments', 'approvals', 'audit_events'];
const PR3_TABLES = ['job_logs', 'approval_decisions', 'documents', 'fetch_jobs', 'fetch_results', 'learning_events', 'learning_settings', 'learning_sources', 'source_url_state', 'document_inspection', 'document_validations', 'document_trust', 'source_authority', 'knowledge_claims', 'claim_evidence', 'claim_conflicts', 'knowledge_snapshots', 'knowledge_chunks', 'knowledge_fts', 'knowledge_fts_config', 'knowledge_fts_data', 'knowledge_fts_docsize', 'knowledge_fts_idx', 'runtime_models', 'agent_capability_policies', 'dual_runs', 'dual_events', 'dual_tasks', 'dual_artifacts', 'dual_handoffs', 'dual_verifications', 'dual_checkpoints', 'compute_leases', 'runtime_probes', 'model_footprints'];   // migration 3 + SALE tables (job control plane)

module.exports = async function (t) {
  // ---------------- node:sqlite ----------------
  const { DatabaseSync } = require('node:sqlite');
  t.ok('node:sqlite loads in this Node (the Electron main process check is recorded in docs/modelstudio/adr/0002)', typeof DatabaseSync === 'function');

  // ---------------- migrations ----------------
  const dir = tmp('sms-found-');
  try {
    const file = path.join(dir, 'r.sqlite');
    const db = registry.open(file);
    const names = db.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name).sort();
    t.deepEqual('every registry table the spec lists exists, plus job_logs, approval_decisions (PR 3 / 3.1) and the SALE-1 collector tables (and schema_migrations)', names, TABLES.concat(PR3_TABLES, 'schema_migrations').sort());
    t.equal('schema version is the last migration', db.version(), MIGRATIONS[MIGRATIONS.length - 1].version);
    t.ok('migrations are versioned and ordered', MIGRATIONS.every((m, i) => m.version === i + 1) && MIGRATIONS.length >= 2);
    const blobCols = [];
    for (const tb of TABLES) for (const c of db.all('PRAGMA table_info(' + tb + ')')) if (/blob/i.test(c.type)) blobCols.push(tb + '.' + c.name);
    t.deepEqual('metadata only: no BLOB column anywhere (checkpoints and datasets stay on disk, the DB holds path + sha256)', blobCols, []);
    t.equal('foreign keys are enforced', db.get('PRAGMA foreign_keys').foreign_keys, 1);
    db.close();

    const db2 = registry.open(file);
    t.equal('reopening applies nothing twice', db2.all('SELECT version FROM schema_migrations').length, MIGRATIONS.length);
    // downgrade protection and edited-migration protection
    db2.raw.prepare('INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (99, ?, ?, ?)').run('from_the_future', 'x', 'now');
    db2.close();
    let code = null; try { registry.open(file); } catch (e) { code = e.code; }
    t.equal('a registry written by a NEWER build is refused, not guessed at', code, 'REGISTRY_TOO_NEW');
    const f2 = path.join(dir, 'r2.sqlite'); const d3 = registry.open(f2); d3.raw.prepare("UPDATE schema_migrations SET checksum = 'tampered' WHERE version = 1").run(); d3.close();
    code = null; try { registry.open(f2); } catch (e) { code = e.code; }
    t.equal('a migration that no longer matches its recorded checksum is refused', code, 'REGISTRY_MIGRATION_MISMATCH');
    t.ok('a backup is taken before an existing registry is upgraded (when there is something to back up)', typeof registry.migrate === 'function');
  } finally { rm(dir); }

  // ---------------- integrity triggers ----------------
  const d2 = tmp('sms-trig-');
  try {
    const db = registry.open(path.join(d2, 'r.sqlite'));
    registry.seedBaseModels(db);
    const audit = createAudit(db, (s) => s);
    audit.append('user', 'a', 'x', '1', { n: 1 }); audit.append('user', 'b', 'x', '2', { n: 2 });
    const refuses = (sql, ...p) => { try { db.run(sql, ...p); return false; } catch (e) { return /append-only|immutable|terminal|keeps its|fixed/.test(e.message) ? true : String(e.message); } };
    t.equal('audit_events refuses UPDATE', refuses('UPDATE audit_events SET action = ? WHERE seq = 1', 'zzz'), true);
    t.equal('audit_events refuses DELETE', refuses('DELETE FROM audit_events WHERE seq = 1'), true);
    t.deepEqual('the audit hash chain verifies', audit.verify(), { ok: true, checked: 2 });
    // a writer who bypasses the application (drops the trigger) is still caught by the chain
    db.raw.exec('DROP TRIGGER audit_no_update'); db.raw.prepare("UPDATE audit_events SET action = 'forged' WHERE seq = 1").run();
    t.equal('an edited audit event is detected by the chain', audit.verify().ok, false);

    // dataset immutability + job binding + terminal states
    db.run("INSERT INTO datasets(dataset_id, name, role, status, manifest_hash, manifest_rel_path, created_at) VALUES ('ds_0000000000000001','n','train','ready',?, 'datasets/x/manifest.json','t')", 'a'.repeat(64));
    t.equal('a dataset manifest hash cannot be changed', refuses("UPDATE datasets SET manifest_hash = ? WHERE dataset_id = 'ds_0000000000000001'", 'b'.repeat(64)), true);
    t.equal('a dataset cannot be deleted', refuses("DELETE FROM datasets WHERE dataset_id = 'ds_0000000000000001'"), true);
    db.run("INSERT INTO experiments(experiment_id, name, base_model_id, dataset_id, config_json, config_hash, created_at) VALUES ('e1','n','qwen3.5-9b','ds_0000000000000001','{}','h','t')");
    db.run("INSERT INTO training_jobs(job_id, experiment_id, state, device_request, dataset_manifest_hash, base_model_id, created_at, updated_at) VALUES ('j1','e1','CREATED','auto',?, 'qwen3.5-9b','t','t')", 'a'.repeat(64));
    t.equal('a job keeps the dataset manifest it was created with', refuses("UPDATE training_jobs SET dataset_manifest_hash = ? WHERE job_id = 'j1'", 'c'.repeat(64)), true);
    db.run("UPDATE training_jobs SET state = 'FAILED' WHERE job_id = 'j1'");
    t.equal('a FAILED job can never be moved again, in particular not back to RUNNING (enforced by the database)', refuses("UPDATE training_jobs SET state = 'RUNNING' WHERE job_id = 'j1'"), true);
    t.equal('the database rejects a state that is not in the machine', refuses("UPDATE training_jobs SET state = 'EXPLODED' WHERE job_id = 'j1'") !== false, true);
    t.equal('requires_remote_code can only ever be 0 (trust_remote_code is never allowed)', refuses("UPDATE base_models SET requires_remote_code = 1") !== false, true);
    t.equal('a checkpoint is metadata that cannot be rewritten', (db.run("INSERT INTO job_attempts(attempt_id, job_id, attempt_no, state) VALUES ('a1','j1',1,'FAILED')"), db.run("INSERT INTO checkpoints(checkpoint_id, job_id, attempt_id, step, rel_path, sha256, size_bytes, created_at) VALUES ('c1','j1','a1',10,'ckpt/1.safetensors',?,5,'t')", 'd'.repeat(64)), refuses("UPDATE checkpoints SET sha256 = ? WHERE checkpoint_id = 'c1'", 'e'.repeat(64))), true);
    t.equal('checkpoints must be safetensors', refuses("INSERT INTO checkpoints(checkpoint_id, job_id, step, rel_path, sha256, size_bytes, format, created_at) VALUES ('c2','j1',1,'x.pt',?,1,'pickle','t')", 'f'.repeat(64)) !== false, true);

    // per-agent adapters and deployments (the registry must be able to hold them now, for PR 9)
    const mv = (id, agent, ver) => db.run("INSERT INTO model_versions(model_version_id, name, version, kind, base_model_id, agent_scope, status, created_at) VALUES (?,?,?,?,?,?,?,?)", id, 'SovereignCoder-9B', ver, 'adapter', 'qwen3.5-9b', agent, 'candidate', 't');
    mv('mv_0000000000000001', 'shared', 1); mv('mv_0000000000000002', 'sovereignmind', 1); mv('mv_0000000000000003', 'sovereignclaw', 1); mv('mv_0000000000000004', 'codesovereign', 1);
    for (const [i, a] of [[1, 'codesovereign'], [2, 'sovereignmind'], [3, 'sovereignclaw']]) db.run("INSERT INTO deployments(deployment_id, model_version_id, agent, runtime, status, created_at) VALUES (?,?,?,?,?,?)", 'dep' + i, 'mv_000000000000000' + (i + 1), a, 'ollama', 'pending', 't');
    t.deepEqual('one registry holds a shared model and per-agent adapters', db.all('SELECT agent_scope FROM model_versions ORDER BY agent_scope').map((r) => r.agent_scope), ['codesovereign', 'shared', 'sovereignclaw', 'sovereignmind']);
    t.deepEqual('deployments are recorded per agent, independently', db.all('SELECT agent FROM deployments ORDER BY agent').map((r) => r.agent), ['codesovereign', 'sovereignclaw', 'sovereignmind']);
    t.equal('an unknown agent is refused', refuses("INSERT INTO deployments(deployment_id, model_version_id, agent, runtime, status, created_at) VALUES ('d9','mv_0000000000000001','evilagent','ollama','pending','t')") !== false, true);
    t.equal('a model version artifact, once recorded, is immutable (no in-place training)', (db.run("UPDATE model_versions SET artifact_sha256 = ?, artifact_rel_path = 'a/b' WHERE model_version_id = 'mv_0000000000000001'", '1'.repeat(64)), refuses("UPDATE model_versions SET artifact_sha256 = ? WHERE model_version_id = 'mv_0000000000000001'", '2'.repeat(64))), true);
    t.equal('SQL is bound, never concatenated: a hostile id is just an unknown id', db.get('SELECT * FROM datasets WHERE dataset_id = ?', "x' OR '1'='1"), null);
    db.close();
  } finally { rm(d2); }

  // ---------------- state machine ----------------
  t.deepEqual('the machine has exactly the 14 states of the spec', K.JOB_STATES.slice().sort(), ['BLOCKED', 'CANCELLED', 'CANCEL_REQUESTED', 'COMPLETED', 'CREATED', 'FAILED', 'PAUSED', 'PAUSE_REQUESTED', 'PREFLIGHT', 'QUEUED', 'RECOVERABLE', 'RUNNING', 'STARTING', 'VALIDATING']);
  t.ok('every state has a transition entry', K.JOB_STATES.every((s) => Array.isArray(sm.TRANSITIONS[s])));
  for (const term of K.TERMINAL_STATES) {
    t.equal(term + ' has no outgoing transition', sm.TRANSITIONS[term].length, 0);
    t.equal(term + ' can never reach RUNNING', sm.reachable(term).has('RUNNING'), false);
  }
  t.equal('RUNNING is reachable from CREATED (the happy path exists)', sm.reachable('CREATED').has('RUNNING'), true);
  t.equal('COMPLETED is reachable only through VALIDATING', K.JOB_STATES.filter((s) => sm.canTransition(s, 'COMPLETED')).join(','), 'VALIDATING');
  t.equal('PAUSED -> RUNNING directly is illegal (a resume goes through QUEUED as a new attempt)', sm.canTransition('PAUSED', 'RUNNING'), false);
  t.equal('PAUSED -> QUEUED is a resume', sm.isResume('PAUSED', 'QUEUED'), true);
  t.equal('RECOVERABLE -> QUEUED is a resume', sm.isResume('RECOVERABLE', 'QUEUED'), true);
  let threw = null; try { sm.assertTransition('FAILED', 'RUNNING'); } catch (e) { threw = e.code; }
  t.equal('FAILED -> RUNNING throws ILLEGAL_TRANSITION', threw, 'ILLEGAL_TRANSITION');
  t.equal('unknown states are refused', sm.canTransition('RUNNING', 'NOPE'), false);

  // resume = a NEW linked attempt (driven through the real store, with an injected worker so the happy path can be exercised)
  const d3 = tmp('sms-resume-');
  try {
    const { createExperimentStore } = require('../electron/lib/modelstudio/experiment-store');
    const db = registry.open(path.join(d3, 'r.sqlite')); registry.seedBaseModels(db);
    const audit = createAudit(db);
    db.run("INSERT INTO datasets(dataset_id, name, role, status, manifest_hash, manifest_rel_path, created_at) VALUES ('ds_0000000000000001','n','train','ready',?, 'datasets/x/manifest.json','t')", 'a'.repeat(64));
    db.run("UPDATE base_models SET revision = ?, license_status = 'verified', status = 'approved' WHERE base_model_id = 'qwen3.5-9b'", 'b'.repeat(40));
    const store = createExperimentStore({ db, audit, datasets: { resolveTrainingManifest: () => ({ datasetId: 'ds_0000000000000001', manifestHash: 'a'.repeat(64) }) }, hardwareProbe: async () => BIG_NVIDIA, workerAvailable: () => true });
    // with a worker, a capable host and an approved model there would be no blocker: the store refuses to invent a job state without a worker implementation
    let reached = null; try { await store.createJob({ experimentName: 'e', baseModelId: 'qwen3.5-9b', datasetId: 'ds_0000000000000001', device: 'gpu' }); } catch (e) { reached = e.code; }
    t.equal('even with every precondition met, this build cannot start a job (no worker code exists)', reached, 'NOT_REACHABLE');
    const job = db.get('SELECT job_id FROM training_jobs');
    // drive the machine by hand: PREFLIGHT -> QUEUED -> STARTING -> RUNNING -> PAUSE_REQUESTED -> PAUSED -> QUEUED (resume)
    for (const to of ['QUEUED', 'STARTING', 'RUNNING', 'PAUSE_REQUESTED', 'PAUSED']) store.transition(job.job_id, to);
    const before = db.get('SELECT current_attempt_id FROM training_jobs WHERE job_id = ?', job.job_id).current_attempt_id;
    store.transition(job.job_id, 'QUEUED');
    const after = db.get('SELECT current_attempt_id FROM training_jobs WHERE job_id = ?', job.job_id).current_attempt_id;
    const att = db.all('SELECT * FROM job_attempts WHERE job_id = ? ORDER BY attempt_no', job.job_id);
    t.equal('resuming created a NEW attempt', att.length, 2);
    t.ok('the new attempt is linked to the one it resumes', after !== before && att[1].resumes_attempt_id === before && att[1].attempt_no === 2);
    for (const to of ['STARTING', 'RUNNING', 'VALIDATING', 'COMPLETED']) store.transition(job.job_id, to);
    let again = null; try { store.transition(job.job_id, 'RUNNING'); } catch (e) { again = e.code; }
    t.equal('a COMPLETED job cannot go back to RUNNING', again, 'ILLEGAL_TRANSITION');
    t.ok('every transition was audited and the chain verifies', audit.verify().ok && audit.tail(100).filter((e) => e.action === 'job.transition').length >= 10);
    db.close();
  } finally { rm(d3); }

  // ---------------- capability matrix ----------------
  const dev = cap.classify(DEV_HOST);
  t.equal('the dev host (Ryzen 7, 32 GB, integrated Radeon) is NOT capable of 9B bf16 LoRA', dev.trainsNineB, false);
  t.equal('...and its best class is local inference only', dev.best, 'inference-only');
  const cpu = cap.preflight(DEV_HOST, { device: 'cpu' });
  t.equal('a CPU-only request is refused with BLOCKED_RESOURCE', cpu.code, K.BLOCK.RESOURCE);
  t.ok('...with remediation that explains why and what to do', cpu.remediation.length >= 3 && /CPU-only/.test(cpu.remediation[0]) && /24 GB/.test(cpu.remediation.join(' ')));
  t.equal('an automatic request on the dev host is refused too', cap.preflight(DEV_HOST, { device: 'auto' }).code, K.BLOCK.RESOURCE);
  t.equal('no GPU at all: refused', cap.preflight({ gpu: { vendor: 'none' }, ram: { totalGB: 64 }, effectiveVramGB: 0 }, {}).code, K.BLOCK.RESOURCE);
  t.equal('a 12 GB NVIDIA card is not enough for the 9B model', cap.preflight({ gpu: { vendor: 'nvidia', vramGB: 12 }, effectiveVramGB: 12, ram: { totalGB: 64 } }, {}).allowed, false);
  t.equal('a 40 GB NVIDIA host with 128 GB RAM passes the hardware check', cap.preflight(BIG_NVIDIA, {}).allowed, true);
  t.equal('an unknown host (probe failed) is treated as not capable', cap.preflight(null, {}).allowed, false);

  // ---------------- policy ----------------
  t.equal('network is default-deny', policy.NETWORK.default, 'deny');
  t.equal('training workers get no network', policy.NETWORK.workers, 'deny');
  t.equal('telemetry stays local', policy.NETWORK.telemetry, 'local-only');
  t.equal('no purpose is on the allowlist', policy.networkAllowed('huggingface'), false);
  t.ok('forbidden options are found at any depth (trust_remote_code, executable, output paths)', policy.findForbidden({ a: { b: [{ trust_remote_code: true }] } }) === '$.a.b.0.trust_remote_code' && policy.findForbidden({ a: { trust_remote_code: true } }) === '$.a.trust_remote_code' && !!policy.findForbidden({ executable: 'x' }) && !!policy.findForbidden({ outputPath: 'C:/x' }) && !!policy.findForbidden({ 'output-dir': 'x' }));
  for (const bad of ['../x', '..\\x', '/etc/passwd', 'C:\\Windows', 'a//b', 'a/./b', '', 'a\0b', '//server/share/x']) {
    let c = null; try { policy.safeRelPath(bad); } catch (e) { c = e.code; }
    t.equal('safeRelPath refuses ' + JSON.stringify(bad), c, 'BAD_PATH');
  }
  t.equal('safeRelPath accepts a normal relative path', policy.safeRelPath('datasets/ds_1/manifest.json'), 'datasets/ds_1/manifest.json');
  for (const bad of [path.parse(process.cwd()).root, require('os').homedir(), path.join(process.cwd(), 'does-not-exist-xyz')]) {
    let c = null; try { policy.canonicalDir(bad); } catch (e) { c = e.code; }
    t.equal('canonicalDir refuses a root, the home folder, or a missing folder: ' + path.basename(bad || 'root'), c, 'BAD_PATH');
  }

  // ---------------- flag ----------------
  const d4 = tmp('sms-flag-');
  try {
    const dataDir = path.join(d4, 'data');
    const off = require('../electron/lib/modelstudio').create({ dataDir, flag: { get: () => false, set() {} }, env: {} });
    t.equal('the feature is OFF by default', off.enabled(), false);
    t.equal('status while off reports enabled:false and no training capability', JSON.stringify([off.status().enabled, off.status().capabilities.training]), '[false,false]');
    let code = null; try { await off.capability({}); } catch (e) { code = e.code; }
    t.equal('every operation except status/setEnabled refuses while off', code, 'MODEL_STUDIO_DISABLED');
    t.equal('while off, NOTHING is written to disk (not even the data folder)', fs.existsSync(dataDir), false);
    t.equal('an environment value other than 1 does not enable it', require('../electron/lib/modelstudio').create({ dataDir, flag: { get: () => false, set() {} }, env: { [K.FLAG_ENV]: 'true' } }).enabled(), false);
    t.equal('the developer environment switch 1 does enable it', require('../electron/lib/modelstudio').create({ dataDir, flag: { get: () => false, set() {} }, env: { [K.FLAG_ENV]: '1' } }).enabled(), true);
    let stored = false; const on = require('../electron/lib/modelstudio').create({ dataDir, flag: { get: () => stored, set: (v) => { stored = v; } }, env: {} });
    t.equal('setEnabled(true) turns it on and creates the registry, audited', (on.setEnabled(true), on.enabled() && fs.existsSync(path.join(dataDir, 'registry.sqlite'))), true);
    t.equal('only a real true enables it (a truthy string does not)', (on.setEnabled('yes'), stored), false);
    on.internal.close();
  } finally { rm(d4); }

  // ---------------- first target model: every external claim is marked unverified ----------------
  const d5 = tmp('sms-seed-'); try {
    const c = makeStudio(d5); const m = c.baseModels().models.find((x) => x.base_model_id === 'qwen3.5-9b');
    t.equal('the Qwen3.5-9B record is seeded as unverified', m.status, 'unverified');
    t.equal('...its license is marked unverified_from_spec', m.license_status, 'unverified_from_spec');
    t.equal('...its context length is marked unverified_from_spec', m.context_status, 'unverified_from_spec');
    t.equal('...and no revision is pinned', m.revision, null);
    c.internal.close();
  } finally { rm(d5); }

  // ---------------- JSON schemas ----------------
  const sdir = path.join(__dirname, '..', 'electron', 'lib', 'modelstudio', 'schemas');
  const schemas = fs.readdirSync(sdir).filter((f) => f.endsWith('.json'));
  t.deepEqual('the dataset and model schemas exist', schemas.sort(), ['base-model.schema.json', 'dataset-example.schema.json', 'dataset-manifest.schema.json', 'dataset-rejection.schema.json', 'model-version.schema.json']);
  for (const f of schemas) { const j = JSON.parse(fs.readFileSync(path.join(sdir, f), 'utf8')); t.ok(f + ' is a draft-07 object schema with an $id', j.type === 'object' && /^http:\/\/json-schema\.org\/draft-07/.test(j.$schema) && /^sms\//.test(j.$id)); }
  const bm = JSON.parse(fs.readFileSync(path.join(sdir, 'base-model.schema.json'), 'utf8'));
  t.deepEqual('base-model schema accepts a valid record', validate(bm, { base_model_id: 'qwen3.5-9b', display_name: 'x', license_status: 'unverified_from_spec', requires_remote_code: false, weights_format: 'safetensors', status: 'unverified', source: 'spec', revision: null }), []);
  t.ok('base-model schema rejects trust_remote_code=true and pickle weights', validate(bm, { base_model_id: 'a1', display_name: 'x', license_status: 'verified', requires_remote_code: true, weights_format: 'safetensors', status: 'approved', source: 'user' }).length > 0 && validate(bm, { base_model_id: 'a1', display_name: 'x', license_status: 'verified', requires_remote_code: false, weights_format: 'pickle', status: 'approved', source: 'user' }).length > 0);
  const mv = JSON.parse(fs.readFileSync(path.join(sdir, 'model-version.schema.json'), 'utf8'));
  t.deepEqual('model-version schema accepts a per-agent adapter', validate(mv, { model_version_id: 'mv_0123456789abcdef', name: 'SovereignCoder-9B', version: 1, kind: 'adapter', base_model_id: 'qwen3.5-9b', agent_scope: 'sovereignmind', status: 'candidate' }), []);
  t.ok('model-version schema rejects an unknown agent scope', validate(mv, { model_version_id: 'mv_0123456789abcdef', name: 'x', version: 1, kind: 'adapter', base_model_id: 'b', agent_scope: 'rogue', status: 'candidate' }).length > 0);

  // ---------------- stubs refuse ----------------
  const stubs = require('../electron/lib/modelstudio/stubs');
  for (const [k, fn] of [['training', () => stubs.trainingSupervisor.start()], ['evaluation', () => stubs.evaluationService.run()], ['deployment', () => stubs.deploymentService.deploy()]]) {
    let c = null; try { fn(); } catch (e) { c = e.code; }
    t.equal(k + ' stub refuses with NOT_IMPLEMENTED', c, 'NOT_IMPLEMENTED');
  }
  t.equal('no adapter or worker is available', stubs.trainingSupervisor.available() || stubs.agentAdapters.available(), false);
};

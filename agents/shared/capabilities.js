'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { atomicWrite, err, now } = require('./util');

/* Model Capability Registry.
 *
 * Records what has been MEASURED about a model, not what its name or the server's metadata suggests. One entry per
 * (provider, model, digest, runtime version, inference configuration). Evidence is kept per capability; the status is always
 * recomputed from the evidence, never set by hand:
 *   unknown      nothing known
 *   advertised   the server claims it, no trial has confirmed it
 *   observed     at least one trial succeeded, not enough to rely on
 *   verified     enough trials and a high enough lower confidence bound (see statusOf)
 *   unsupported  enough trials, none succeeded
 * A single successful call never reaches "verified".
 *
 * Writers (probe/import tools) take a lock and merge. Agents open the registry read-only: they consult evidence and apply their own
 * policy; they cannot change evidence, and one agent's policy never affects another's. */

const SCHEMA = 1;
const CAPABILITIES = ['nativeToolCalls', 'textRecovery', 'structuredJson', 'streaming', 'parallelToolCalls', 'cancellation', 'context', 'reasoning', 'coding'];
const MIN_TRIALS_VERIFIED = 10;
const MIN_TRIALS_UNSUPPORTED = 8;
const VERIFIED_LOWER_BOUND = 0.7;
const MAX_EVIDENCE = 40;

function defaultDir() {
  if (process.env.CODESOVEREIGN_CAPABILITY_DIR) return path.resolve(process.env.CODESOVEREIGN_CAPABILITY_DIR);
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'CodeSovereign', 'model-capabilities');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'codesovereign', 'model-capabilities');
}

// Wilson score interval lower bound (95%): what the success rate is at least, given few trials
function wilsonLower(passes, n) {
  if (!n) return 0;
  const z = 1.96, p = passes / n, d = 1 + z * z / n;
  return Math.max(0, (p + z * z / (2 * n) - z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n)) / d);
}

function statusOf(trials, passes, advertised) {
  if (trials >= MIN_TRIALS_UNSUPPORTED && passes === 0) return 'unsupported';
  if (trials >= MIN_TRIALS_VERIFIED && wilsonLower(passes, trials) >= VERIFIED_LOWER_BOUND) return 'verified';
  if (passes > 0) return 'observed';
  return advertised ? 'advertised' : 'unknown';
}

function configHash(config) {
  const c = config || {};
  return crypto.createHash('sha256').update(JSON.stringify({ numCtx: c.numCtx == null ? null : Number(c.numCtx) })).digest('hex').slice(0, 12);
}

function keyOf(id) {
  if (!id || typeof id.provider !== 'string' || typeof id.model !== 'string') throw err('BAD_IDENTITY', 'identity needs a provider and a model');
  return [id.provider, id.model, id.digest || 'no-digest', id.runtimeVersion || 'no-version', configHash(id.config || { numCtx: id.numCtx })].join('|');
}

function newEntry(id) {
  const config = { numCtx: id.numCtx == null ? (id.config && id.config.numCtx) : id.numCtx };
  return {
    key: keyOf(Object.assign({}, id, { config })),
    identity: { provider: id.provider, model: id.model, digest: id.digest || null, runtimeVersion: id.runtimeVersion || null, config: { numCtx: config.numCtx == null ? null : Number(config.numCtx) }, configHash: configHash(config), family: id.family || null, parameterSize: id.parameterSize || null, quantization: id.quantization || null, modelContext: id.modelContext || null, advertised: Array.isArray(id.advertised) ? id.advertised.slice(0, 20) : [] },
    firstSeen: now(), updatedAt: now(), capabilities: {}, perf: { runs: [] }, resources: {}
  };
}

// which capabilities the server's own metadata claims (claims only; never evidence)
function advertisedFor(entry, name) {
  const a = entry.identity.advertised || [];
  if (name === 'nativeToolCalls') return a.indexOf('tools') >= 0;
  return false;
}

function recompute(entry) {
  for (const name of Object.keys(entry.capabilities)) {
    const cap = entry.capabilities[name];
    const arch = cap.archived || { trials: 0, passes: 0 };
    let trials = arch.trials, passes = arch.passes;
    for (const ev of cap.evidence || []) { if (ev.excluded) continue; trials += ev.trials || 0; passes += ev.passes || 0; }
    cap.trials = trials; cap.passes = passes;
    cap.rate = trials ? Number((passes / trials).toFixed(3)) : null;
    cap.lowerBound = Number(wilsonLower(passes, trials).toFixed(3));
    cap.advertised = advertisedFor(entry, name);
    if (name === 'context') {
      const byLen = new Map();
      for (const ev of cap.evidence || []) if (ev.tokens && !ev.excluded) { const r = byLen.get(ev.tokens) || { t: 0, p: 0 }; r.t += ev.trials || 0; r.p += ev.passes || 0; byLen.set(ev.tokens, r); }
      // usableTokens: the longest tested length recalled in every trial (at least 3). It is a measurement, not a reliability claim:
      // the status only becomes "verified" when that length meets the same trial-count and lower-bound rule as every other capability.
      let usable = 0, tested = 0, usableTrials = 0, usablePasses = 0;
      for (const [len, r] of byLen) { tested = Math.max(tested, len); if (r.t >= 3 && r.p === r.t && len > usable) { usable = len; usableTrials = r.t; usablePasses = r.p; } }
      cap.usableTokens = usable; cap.testedTokens = tested;
      cap.status = usable > 0 ? (usableTrials >= MIN_TRIALS_VERIFIED && wilsonLower(usablePasses, usableTrials) >= VERIFIED_LOWER_BOUND ? 'verified' : 'observed') : (trials >= 3 && passes === 0 ? 'unsupported' : (passes > 0 ? 'observed' : 'unknown'));
    } else cap.status = statusOf(trials, passes, cap.advertised);
  }
  // capabilities the server advertises but nothing has tested yet still appear
  for (const name of CAPABILITIES) if (!entry.capabilities[name] && advertisedFor(entry, name)) entry.capabilities[name] = { status: 'advertised', advertised: true, trials: 0, passes: 0, rate: null, lowerBound: 0, evidence: [] };
  entry.advertisedMismatch = Object.keys(entry.capabilities).filter((n) => entry.capabilities[n].advertised && entry.capabilities[n].status === 'unsupported');
  entry.updatedAt = now();
  return entry;
}

function validEntry(e) {
  return !!(e && typeof e === 'object' && typeof e.key === 'string' && e.identity && typeof e.identity.provider === 'string' && typeof e.identity.model === 'string' && e.capabilities && typeof e.capabilities === 'object' && !Array.isArray(e.capabilities) &&
    Object.values(e.capabilities).every((c) => c && typeof c === 'object' && Array.isArray(c.evidence || []) && (c.evidence || []).every((ev) => ev && Number.isFinite(ev.trials) && Number.isFinite(ev.passes) && ev.passes >= 0 && ev.passes <= ev.trials)));
}

const digestOf = (entries) => crypto.createHash('sha256').update(JSON.stringify(entries)).digest('hex');

class CapabilityRegistry {
  /* opts: dir, readOnly. Read-only registries never create, lock, quarantine or write anything. */
  constructor(opts) {
    const o = opts || {};
    this.dir = path.resolve(o.dir || defaultDir());
    this.file = path.join(this.dir, 'registry.json');
    this.lockFile = path.join(this.dir, 'registry.lock');
    this.readOnly = !!o.readOnly;
    this.problems = [];
  }

  /* -> {entries, problems:[{code, message}]}. Never throws on bad data: a damaged file yields an empty (or partial) registry and a problem. */
  load() {
    const problems = [];
    let raw;
    try { raw = fs.readFileSync(this.file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { entries: {}, problems }; problems.push({ code: 'UNREADABLE', message: String(e.message) }); return { entries: {}, problems }; }
    let doc;
    try { doc = JSON.parse(raw); } catch (_) { problems.push({ code: 'CORRUPT', message: 'registry file is not valid JSON' }); this._quarantine(raw, 'corrupt'); return { entries: {}, problems }; }
    if (!doc || typeof doc !== 'object' || typeof doc.entries !== 'object' || doc.entries === null || Array.isArray(doc.entries)) { problems.push({ code: 'CORRUPT', message: 'registry file has the wrong shape' }); this._quarantine(raw, 'corrupt'); return { entries: {}, problems }; }
    if (doc.schema !== SCHEMA) { problems.push({ code: 'SCHEMA', message: 'registry schema ' + doc.schema + ' is not supported (expected ' + SCHEMA + '); it was left untouched' }); return { entries: {}, problems, incompatible: true }; }
    if (doc.sha256 !== digestOf(doc.entries)) { problems.push({ code: 'TAMPERED', message: 'registry checksum does not match its contents' }); this._quarantine(raw, 'tampered'); return { entries: {}, problems }; }
    const entries = {};
    for (const [k, e] of Object.entries(doc.entries)) { if (validEntry(e) && e.key === k) entries[k] = e; else problems.push({ code: 'BAD_ENTRY', message: 'skipped an invalid entry' }); }
    return { entries, problems };
  }

  _quarantine(raw, why) {
    if (this.readOnly) return;
    try { atomicWrite(path.join(this.dir, 'registry.json.' + why + '-' + Date.now()), raw, 0o600); fs.unlinkSync(this.file); } catch (_) { /* leave it */ }
  }

  _lock() {
    fs.mkdirSync(this.dir, { recursive: true });
    const deadline = Date.now() + 10000;
    for (;;) {
      try { const fd = fs.openSync(this.lockFile, 'wx'); fs.writeSync(fd, String(process.pid)); fs.closeSync(fd); return; } catch (e) {
        if (e.code !== 'EEXIST' && e.code !== 'EPERM' && e.code !== 'EACCES' && e.code !== 'EBUSY') throw e; // Windows reports a lock file that is being deleted as EPERM
        try { if (Date.now() - fs.statSync(this.lockFile).mtimeMs > 30000) fs.unlinkSync(this.lockFile); } catch (_) { /* raced */ }
        if (Date.now() > deadline) throw err('REGISTRY_LOCKED', 'the capability registry is locked by another process');
        const t = Date.now() + 15; while (Date.now() < t) { /* short spin: writes are rare and tiny */ }
      }
    }
  }
  _unlock() { try { fs.unlinkSync(this.lockFile); } catch (_) { /* gone */ } }

  /* read-modify-write one entry under the lock; the mutator sees the freshest data, so concurrent writers do not lose each other's evidence */
  update(identity, mutate) {
    if (this.readOnly) throw err('REGISTRY_READONLY', 'this registry handle is read-only');
    this._lock();
    try {
      const cur = this.load();
      if (cur.incompatible) throw err('REGISTRY_INCOMPATIBLE', 'the registry file uses a newer schema; refusing to overwrite it');
      const key = keyOf(Object.assign({}, identity, { config: { numCtx: identity.numCtx == null ? (identity.config && identity.config.numCtx) : identity.numCtx } }));
      const entry = cur.entries[key] || newEntry(identity);
      mutate(entry);
      recompute(entry);
      cur.entries[key] = entry;
      atomicWrite(this.file, JSON.stringify({ schema: SCHEMA, savedAt: now(), sha256: digestOf(cur.entries), entries: cur.entries }, null, 2), 0o600);
      return entry;
    } finally { this._unlock(); }
  }

  /* add evidence for one capability. ev: {method, trials, passes, source?, notes?, tokens?, detail?, id?}. An id makes the call idempotent. */
  addEvidence(identity, capability, ev) {
    if (CAPABILITIES.indexOf(capability) < 0) throw err('BAD_CAPABILITY', 'unknown capability ' + capability);
    if (!ev || !Number.isFinite(ev.trials) || !Number.isFinite(ev.passes) || ev.passes < 0 || ev.passes > ev.trials || ev.trials < 0) throw err('BAD_EVIDENCE', 'evidence needs trials >= passes >= 0');
    if (typeof ev.method !== 'string' || !ev.method) throw err('BAD_EVIDENCE', 'evidence needs a method');
    return this.update(identity, (entry) => {
      const cap = entry.capabilities[capability] || (entry.capabilities[capability] = { evidence: [], archived: { trials: 0, passes: 0 } });
      if (ev.id && cap.evidence.some((x) => x.id === ev.id)) return;
      cap.evidence.push(Object.assign({ at: now() }, ev));
      while (cap.evidence.length > MAX_EVIDENCE) { const old = cap.evidence.shift(); cap.archived = cap.archived || { trials: 0, passes: 0 }; cap.archived.trials += old.trials; cap.archived.passes += old.passes; }
    });
  }

  addPerf(identity, run, resources) {
    return this.update(identity, (entry) => {
      if (run) entry.perf.runs.push(Object.assign({ at: now() }, run));
      if (entry.perf.runs.length > 60) entry.perf.runs.splice(0, entry.perf.runs.length - 60);
      if (resources) entry.resources = Object.assign({}, entry.resources, resources);
    });
  }

  /* -> {entry|null, match:'exact'|'none', related:[entries for the same provider+model but another digest/version/config], problems} */
  lookup(identity) {
    const { entries, problems } = this.load();
    let key; try { key = keyOf(Object.assign({}, identity, { config: { numCtx: identity.numCtx == null ? (identity.config && identity.config.numCtx) : identity.numCtx } })); } catch (_) { return { entry: null, match: 'none', related: [], problems }; }
    const entry = entries[key] || null;
    const related = Object.values(entries).filter((e) => e.key !== key && e.identity.provider === identity.provider && e.identity.model === identity.model);
    return { entry, match: entry ? 'exact' : 'none', related, problems };
  }

  list() { return Object.values(this.load().entries); }
}

/* --- policy -------------------------------------------------------------------------------------------------------------------
 * decide() looks at measured evidence and the agent's OWN configuration and says ok / warn / block. It only ever narrows what runs:
 * it never enables text-form tool recovery, never lowers a permission, never skips approval, schema validation or a sandbox. */
const POLICY_MODES = ['enforce', 'warn', 'off'];

function decide(lookup, ctx) {
  const c = Object.assign({ toolCallMode: 'native', policy: {} }, ctx || {});
  const pol = Object.assign({ mode: 'enforce', allowUnsupported: false }, c.policy || {});
  const reasons = [], suggestions = [];
  const add = (level, code, message) => reasons.push({ level, code, message });
  const e = lookup && lookup.entry;
  const capOf = (n) => (e && e.capabilities[n]) || null;

  if (lookup && lookup.problems && lookup.problems.length) add('warn', 'REGISTRY_PROBLEM', 'capability registry problem: ' + lookup.problems.map((p) => p.code).join(', ') + ' (treated as no evidence)');
  if (!e) {
    add('warn', 'NO_EVIDENCE', 'no measured capability evidence for this exact model, digest, runtime version and configuration' + (lookup && lookup.related && lookup.related.length ? ' (evidence exists for ' + lookup.related.length + ' other build/configuration(s) and is not applied)' : ''));
  } else {
    const nat = capOf('nativeToolCalls'), txt = capOf('textRecovery');
    if (c.toolCallMode === 'native') {
      if (nat && nat.status === 'unsupported') {
        add('block', 'NATIVE_TOOLS_UNSUPPORTED', 'this model produced no native tool calls in ' + nat.trials + ' trials' + (nat.advertised ? ' although the server advertises tool support' : ''));
        if (txt && (txt.status === 'verified' || txt.status === 'observed')) suggestions.push({ setting: 'toolCallMode', value: 'text-fallback', requiresExplicitOptIn: true, note: 'text-form recovery worked in ' + txt.passes + '/' + txt.trials + ' trials; it is never switched on automatically' });
      } else if (!nat || nat.status === 'unknown' || nat.status === 'advertised') add('warn', 'NATIVE_TOOLS_UNVERIFIED', 'native tool calling has not been measured for this model' + (nat && nat.advertised ? ' (the server advertises it)' : ''));
      else if (nat.status === 'observed') add('warn', 'NATIVE_TOOLS_NOT_RELIABLE_YET', 'native tool calling worked in ' + nat.passes + '/' + nat.trials + ' trials, which is not enough to rely on for autonomous work');
    } else if (c.toolCallMode === 'text-fallback') {
      if (txt && txt.status === 'unsupported') add('block', 'TEXT_RECOVERY_UNSUPPORTED', 'text-form tool calls were recovered in 0 of ' + txt.trials + ' trials');
      else if (!txt || txt.status === 'unknown' || txt.status === 'advertised') add('warn', 'TEXT_RECOVERY_UNVERIFIED', 'text-form recovery has not been measured for this model');
      else if (txt.status === 'observed') add('warn', 'TEXT_RECOVERY_NOT_RELIABLE_YET', 'text-form recovery worked in ' + txt.passes + '/' + txt.trials + ' trials, which is not enough to rely on');
      if (nat && nat.status === 'verified') suggestions.push({ setting: 'toolCallMode', value: 'native', requiresExplicitOptIn: false, note: 'native tool calling is verified for this model; text fallback is unnecessary' });
    }
    const ctx = capOf('context');
    if (ctx && c.numCtx && ctx.usableTokens && c.numCtx > ctx.usableTokens * 1.25) add('warn', 'CONTEXT_BEYOND_TESTED', 'configured context ' + c.numCtx + ' is larger than the tested usable length ' + ctx.usableTokens);
    if (e.advertisedMismatch && e.advertisedMismatch.length) add('warn', 'ADVERTISED_BUT_UNSUPPORTED', 'advertised but not observed: ' + e.advertisedMismatch.join(', '));
  }

  let level = reasons.some((r) => r.level === 'block') ? 'block' : (reasons.length ? 'warn' : 'ok');
  let overridden = false;
  if (level === 'block') {
    if (pol.mode === 'off' || pol.mode === 'warn' || pol.allowUnsupported) { overridden = true; level = 'warn'; }
  }
  return { level, blocked: level === 'block', overridden, policyMode: pol.mode, toolCallMode: c.toolCallMode, match: lookup ? lookup.match : 'none', reasons, suggestions,
    evidence: e ? Object.fromEntries(Object.entries(e.capabilities).map(([n, v]) => [n, { status: v.status, trials: v.trials, passes: v.passes, lowerBound: v.lowerBound }])) : {} };
}

/* --- recommendations ----------------------------------------------------------------------------------------------------------
 * Ranks entries for a kind of work from stored measurements only. It reports gaps instead of guessing, and it never switches a model. */
const TASKS = ['tool_execution', 'coding', 'research', 'conversation'];

function recommend(entries, task, opts) {
  if (TASKS.indexOf(task) < 0) throw err('BAD_TASK', 'task must be one of ' + TASKS.join(', '));
  const o = opts || {};
  const rows = [];
  for (const e of entries) {
    if (o.provider && e.identity.provider !== o.provider) continue;
    const cap = (n) => e.capabilities[n] || null;
    const lat = latencySummary(e);
    const gaps = [], notes = [];
    let score = 0, eligible = true, needsOptIn = false;
    if (task === 'tool_execution') {
      const nat = cap('nativeToolCalls'), txt = cap('textRecovery');
      if (nat && (nat.status === 'verified' || nat.status === 'observed')) { score = nat.lowerBound * 100; if (nat.status !== 'verified') gaps.push('native tool calling not yet verified'); }
      else if (txt && (txt.status === 'verified' || txt.status === 'observed')) { score = txt.lowerBound * 60; needsOptIn = true; notes.push('only via text-form recovery, which must be switched on explicitly per agent'); if (txt.status !== 'verified') gaps.push('text-form recovery not yet verified'); }
      else { eligible = false; gaps.push('no measured tool-calling ability'); }
      const inv = cap('structuredJson'); if (inv) score += inv.lowerBound * 10; else gaps.push('structured output not measured');
    } else if (task === 'coding') {
      const c = cap('coding'); if (c && c.trials) { score = c.lowerBound * 100; if (c.status !== 'verified') gaps.push('coding benchmark small'); } else { eligible = false; gaps.push('no coding benchmark'); }
    } else if (task === 'research') {
      const r = cap('reasoning'), x = cap('context');
      if (r && r.trials) { score = r.lowerBound * 80 + (x && x.usableTokens ? Math.min(20, x.usableTokens / 400) : 0); if (r.status !== 'verified') gaps.push('reasoning benchmark small'); if (!x || !x.usableTokens) gaps.push('usable context not measured'); } else { eligible = false; gaps.push('no reasoning benchmark'); }
    } else if (task === 'conversation') {
      if (lat.warmTokensPerSec) { score = Math.min(100, lat.warmTokensPerSec * 10); gaps.push('answer quality for conversation is not benchmarked; ranking is by speed only'); } else { eligible = false; gaps.push('no speed measurements'); }
    }
    rows.push({ key: e.key, model: e.identity.model, provider: e.identity.provider, digest: e.identity.digest, runtimeVersion: e.identity.runtimeVersion, numCtx: e.identity.config.numCtx, eligible, score: Number(score.toFixed(1)), requiresTextFallbackOptIn: needsOptIn, gaps, notes, latency: lat });
  }
  rows.sort((a, b) => (b.eligible - a.eligible) || (b.score - a.score));
  return { task, advisory: 'This is a ranking of stored measurements. Nothing is switched automatically; the model in use changes only when the user changes it.', ranking: rows };
}

function latencySummary(e) {
  const runs = (e.perf && e.perf.runs) || [];
  const med = (a) => { const v = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : null; };
  const warm = runs.filter((r) => r.kind === 'warm'), cold = runs.filter((r) => r.kind === 'cold');
  return { coldStartMs: med(cold.map((r) => r.totalMs)), coldLoadMs: med(cold.map((r) => r.loadMs)), warmTtftMs: med(warm.map((r) => r.ttftMs)), warmTokensPerSec: med(warm.map((r) => r.tokensPerSec)), promptTokensPerSec: med(warm.filter((r) => r.promptTokens >= 500).map((r) => r.promptTokensPerSec)), warmRuns: warm.length, coldRuns: cold.length };
}

module.exports = { CapabilityRegistry, CAPABILITIES, TASKS, POLICY_MODES, SCHEMA, defaultDir, keyOf, configHash, statusOf, wilsonLower, decide, recommend, latencySummary, recompute, newEntry };

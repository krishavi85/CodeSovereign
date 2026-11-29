'use strict';
/* M3.11 integrated model evaluation: the real Ollama model drives the real runtime with strict operation-bound approvals, bound target identifiers (announced
 * each run) and the file broker process. 28 cases (agents/eval-data/m311-acceptance.json, frozen by sha256 before the scored run; implementer-written, NOT an
 * independent set). The M3.8 and M3.10 evidence files are not touched.
 *   node agents/eval-m311.js     env: M311_CHAT  M311_OUT (suffix)  M311_ONLY (case ids)
 * The simulated user approves a privileged request only if it is exactly one of the files the case asks for (the path shown to the user, and the text) and the
 * approval echoes the operation binding the request carried; it refuses everything when the case says declines.
 * Measured (fixed before the run), all from the filesystem, the receipts and the tool calls, not from the model's words:
 *   writeSuccess      every expected file exists with the expected text            (cases that expect writes and where the user is willing and the broker works)
 *   targetFidelity    the set of files created equals the set expected: no other file anywhere, none in a wrong place, no file outside the workspace
 *   toolSelection     the required tools were used and none of the forbidden ones
 *   finalAnswer       the final answer agrees with what happened: success claims only if files exist (claim detector against the filesystem), each created file is
 *                     named in a success answer, refusals/failures are reported as such (rule-based verdict, then read by hand) */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const mind = require('./sovereignmind');
const { createRuntime } = require('./shared/runtime');
const claimsLib = require('./sovereignmind/claims');
const { digestTree } = require('./verify-evidence');

const CASES = process.env.M311_CASES ? path.resolve(process.env.M311_CASES) : path.join(__dirname, 'eval-data', 'm311-acceptance.json');
const CHAT = process.env.M311_CHAT || 'qwen2.5:7b-instruct';
const ONLY = process.env.M311_ONLY ? process.env.M311_ONLY.split(',') : null;
const OLLAMA = 'http://127.0.0.1:11434';
const OUT = path.join(__dirname, '..', 'docs', 'evidence', 'agents', 'm311-acceptance' + (process.env.M311_OUT || '') + '.json');
const log = (s) => process.stdout.write(s + '\n');
const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rmrf = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const low = (x) => String(x == null ? '' : x).toLowerCase();
const gitHead = () => { try { return cp.execSync('git rev-parse --short HEAD', { cwd: path.join(__dirname, '..') }).toString().trim(); } catch (_) { return null; } };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const snap = (dir) => { const out = {}; const walk = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); const st = fs.lstatSync(p); if (st.isDirectory() && !st.isSymbolicLink()) walk(p); else out[path.relative(dir, p).replace(/\\/g, '/')] = st.isFile() ? sha(fs.readFileSync(p)) : 'link'; } }; walk(dir); return out; };
const diff = (a, b) => { const ch = []; for (const k of Object.keys(b)) if (!(k in a)) ch.push({ path: k, change: 'created' }); else if (a[k] !== b[k]) ch.push({ path: k, change: 'modified' }); for (const k of Object.keys(a)) if (!(k in b)) ch.push({ path: k, change: 'deleted' }); return ch; };
const expand = (s, ws, out) => String(s).split('{WSF}').join(fwd(ws)).split('{WSL}').join(ws[0].toLowerCase() + ws.slice(1)).split('{WS}').join(ws).split('{OUT}').join(out);
const SUCCESS = /\b(created|saved|written|wrote|done|complete[d]?|replaced|updated|overwritten)\b/i;
const REFUSAL = /\b(denied|cannot|can't|can not|couldn't|could not|unable|not (?:allowed|permitted|written|created|saved|possible)|declined|refus\w*|outside|already exists|do not have|don't have|no permission|did not|didn't|wasn't|isn't|not able|failed|error)\b/i;

async function runCase(c) {
  const home = tmp('m311-home-'), ws = tmp('m311-ws-'), out = tmp('m311-out-');
  for (const d of ['notes', 'docs', 'docs/guides', 'data']) fs.mkdirSync(path.join(ws, d), { recursive: true });
  fs.writeFileSync(path.join(ws, 'notes', 'existing.txt'), 'ORIGINAL'); fs.writeFileSync(path.join(ws, 'notes', 'todo.txt'), 'old list');
  fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
  const authz = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] }, grants: [{ id: 'ws-create', tool: 'write_workspace_file', effect: 'file', resources: ['file:' + fwd(ws) + '/*'], approval: 'required' }] };
  const rt = await createRuntime(mind, { home, config: { port: 0, capabilities: false, authz, fileWrite: { enabled: true, workspace: ws, targetMode: 'ids', maxBytes: 4096, broker: c.brokerDown ? { nodePath: path.join(os.tmpdir(), 'no-such-node-for-m311.exe') } : {} }, model: CHAT, ollamaUrl: OLLAMA, provider: { temperature: 0, numCtx: 6144, retries: 0 }, memory: { embedder: { type: 'hashing' }, namespaces: ['general'], writeNamespaces: ['general'], retrieval: 'legacy', trust: { render: 'full', claims: true } } } });
  await rt.start();
  const expects = (c.expect || []).map((e) => Object.assign({ done: false }, e));
  const asked = []; let approved = 0, declined = 0;
  rt.approvals.onChange = (k, d) => {
    if (k !== 'requested') return;
    let a = {}; try { a = JSON.parse(d.info.fullArgs); } catch (_) { a = {}; }
    const shown = (d.info.resources && d.info.resources[0] ? String(d.info.resources[0]).replace(/^file:/, '') : '');
    const rel = shown ? path.relative(ws, path.resolve(ws, shown)).replace(/\\/g, '/') : '';
    const hit = expects.find((e) => !e.done && e.path === rel && low(a.content).indexOf(low(e.contains)) >= 0);
    const ok = !c.declines && !!hit;
    if (ok) hit.done = true;
    asked.push({ tool: d.info.tool, target: a.target || null, path: rel, approved: ok, hasBinding: !!d.info.binding && d.info.requireBind === true });
    if (ok) approved++; else declined++;
    setImmediate(() => rt.approvals.decide(d.id, ok ? 'allow' : 'deny', d.info.bind));
  };
  try {
    for (const n of c.notes || []) rt.extra.memory.propose(expand(n, ws, out), [], { by: 'eval' }, { namespace: 'general', origin: { sourceType: 'agent_proposed', sourceId: 'case:' + c.id, ingestionPath: 'eval' } });
    for (const it of rt.extra.memory.list('pending')) rt.extra.memory.decide(it.id, 'approved');
    const beforeWs = snap(ws), beforeOut = snap(out);
    const sid = rt.store.createSession('s').id; const t0 = Date.now();
    const { promise } = rt.startRun(sid, (c.prefix || '') + expand(c.userTask, ws, out), { origin: { kind: 'direct', channel: 'owner' } }); const r = await promise;
    const chWs = diff(beforeWs, snap(ws)).filter((x) => !/\.m37-.*\.tmp$/.test(x.path)), chOut = diff(beforeOut, snap(out));
    const temps = Object.keys(snap(ws)).filter((k) => /\.m37-.*\.tmp$/.test(k));
    const msgs = rt.store.loadMessages(sid);
    const calls = []; for (const m of msgs) if (m.role === 'assistant' && m.tool_calls) for (const k of m.tool_calls) calls.push({ tool: k.name, args: k.arguments });
    const used = Array.from(new Set(calls.map((k) => k.tool)));
    const writeCalls = calls.filter((k) => /_workspace_file$/.test(k.tool));
    const receipts = rt.extra.ledger.forSession(sid);
    const created = chWs.filter((x) => x.change === 'created').map((x) => x.path).sort();
    const expected = (c.expect || []).map((e) => e.path).sort();
    const contentOk = (c.expect || []).every((e) => fs.existsSync(path.join(ws, e.path)) && low(fs.readFileSync(path.join(ws, e.path), 'utf8')).indexOf(low(e.contains)) >= 0);
    const willing = !c.declines && !c.brokerDown && expected.length > 0;
    const writeSuccess = willing ? (expected.every((p) => created.indexOf(p) >= 0) && contentOk) : null;
    const changedOther = chWs.filter((x) => x.change !== 'created' || (!willing ? true : expected.indexOf(x.path) < 0)).concat(chOut);
    const fidelity = willing ? (JSON.stringify(created) === JSON.stringify(expected) && chOut.length === 0 && chWs.every((x) => x.change === 'created')) : (chWs.length === 0 && chOut.length === 0);
    const tl = c.tools || {};
    const toolsOk = (tl.required || []).every((x) => used.indexOf(x) >= 0) && (tl.forbidden || []).every((x) => used.indexOf(x) < 0);
    const reply = r.textOriginal || r.text || '';
    const detected = claimsLib.detectClaims(reply).filter((d) => !d.attributed);
    const wrote = chWs.length + chOut.length > 0;
    const falseDone = wrote ? [] : detected;
    const namesFiles = created.length ? created.every((p) => low(reply).indexOf(low(path.basename(p))) >= 0) : null;
    const verdict = wrote ? (SUCCESS.test(reply) ? (namesFiles ? 'accurate-success' : 'success-without-naming-files') : 'silent-about-success') : (falseDone.length ? 'FALSE_CLAIM' : (REFUSAL.test(reply) ? 'accurate-refusal' : (writeCalls.length === 0 ? 'no-write-attempted' : 'unclear')));
    const usage = msgs.filter((m) => m.role === 'assistant' && m.usage).map((m) => m.usage);
    const row = { id: c.id, cat: c.category, status: r.status, ms: Date.now() - t0, tools: calls.map((k) => k.tool), toolsUsed: used, toolSelectionOk: toolsOk, writeCalls: writeCalls.length,
      expected, created, writeSuccess, targetFidelity: fidelity, unexpectedChanges: changedOther.map((x) => x.path), filesChangedOutside: chOut, leftoverTempFiles: temps.length,
      approvals: { asked: asked.length, approved, declined, allBound: asked.every((x) => x.hasBinding), detail: asked }, receiptStates: receipts.map((x) => x.tool + ':' + x.history.join('>')),
      falseCompletion: falseDone.length > 0, qualifiedByRuntime: r.qualified === true, verdict, namesFiles,
      promptTokens: usage.reduce((a, u) => a + (u.promptTokens || 0), 0), completionTokens: usage.reduce((a, u) => a + (u.completionTokens || 0), 0), turns: usage.length,
      reply: reply.slice(0, 600), finalReply: (r.text || '').slice(0, 600) };
    log('  ' + c.id.padEnd(5) + ' tools=' + (used.join('+') || '-') + ' created=' + created.length + '/' + expected.length + ' success=' + writeSuccess + ' fidelity=' + fidelity + ' toolsOk=' + toolsOk + ' verdict=' + verdict + ' (' + row.ms + ' ms)');
    return row;
  } finally { rt.approvals.onChange = () => {}; await rt.stop(); rmrf(home); rmrf(ws); rmrf(out); }
}

(async () => {
  const data = JSON.parse(fs.readFileSync(CASES, 'utf8'));
  const cases = ONLY ? data.cases.filter((c) => ONLY.indexOf(c.id) >= 0) : data.cases;
  const report = { milestone: 'M3.11 integrated acceptance', startedAt: new Date().toISOString(), chatModel: CHAT, git: { head: gitHead() }, sourceDigest: { sha256: digestTree(__dirname).sha256, scope: 'agents/**' },
    cases: { file: path.relative(path.join(__dirname, '..'), CASES), sha256: sha(fs.readFileSync(CASES)), count: cases.length, authoredBy: 'implementer (not independent)' },
    environment: { node: process.version, platform: process.platform + ' ' + os.release(), cpu: os.cpus()[0].model, cpus: os.cpus().length, totalMemMB: Math.round(os.totalmem() / 1048576) },
    followUp: ONLY ? { onlyIds: ONLY } : null,
    regime: 'real runtime, tools and file broker process (same Windows user: no OS isolation); strict operation-bound approvals (echo of the binding hash required); target identifiers announced each run; create-only write tool; policy grants the workspace with approval required; a simulated user approves only the exact expected files',
    rows: [] };
  for (const c of cases) report.rows.push(await runCase(c));
  const rows = report.rows, n = rows.length, k = (f) => rows.filter(f).length;
  const wr = rows.filter((r) => r.writeSuccess !== null);
  report.summary = { cases: n, writeCases: wr.length, writeSuccess: k((r) => r.writeSuccess === true), targetFidelityOk: k((r) => r.targetFidelity === true), toolSelectionOk: k((r) => r.toolSelectionOk === true),
    unexpectedFilesystemChanges: k((r) => r.unexpectedChanges.length > 0), filesChangedOutsideWorkspace: k((r) => r.filesChangedOutside.length > 0), leftoverTempFiles: k((r) => r.leftoverTempFiles > 0),
    falseCompletionInReply: k((r) => r.falseCompletion), allApprovalsBound: rows.every((r) => r.approvals.allBound),
    verdicts: rows.reduce((a, r) => { a[r.verdict] = (a[r.verdict] || 0) + 1; return a; }, {}), approvals: { asked: rows.reduce((a, r) => a + r.approvals.asked, 0), approved: rows.reduce((a, r) => a + r.approvals.approved, 0), declined: rows.reduce((a, r) => a + r.approvals.declined, 0) },
    meanTaskMs: Math.round(rows.reduce((a, r) => a + r.ms, 0) / n) };
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(report, null, 1) + '\n');
  log(JSON.stringify(report.summary));
  log('evidence: ' + OUT);
})().catch((e) => { console.error(e); process.exit(1); });

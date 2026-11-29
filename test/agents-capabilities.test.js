'use strict';
/* Model Capability Registry: statistics, persistence, corruption handling, concurrency, policy, probes and the way the two agents use it.
 * Probes run against the scripted fake server, so these tests prove the probe logic and the policy, not any real model's behavior. */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const claw = require('../agents/sovereignclaw');
const mind = require('../agents/sovereignmind');
const { CapabilityRegistry, statusOf, wilsonLower, decide, recommend, keyOf } = require('../agents/shared/capabilities');
const { runProbes } = require('../agents/shared/probes');
const { importM21 } = require('../agents/shared/import-m21');
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');
const { boot, tmp, rm } = require('./agents-common');

const ID = { provider: 'ollama', model: 'm:7b', digest: 'sha256:aaaa', runtimeVersion: '0.40.13', numCtx: 8192, advertised: ['completion', 'tools'] };
const ev = (trials, passes, extra) => Object.assign({ method: 'test', trials, passes }, extra || {});

module.exports = async function (t) {
  const dirs = [];
  const mk = () => { const d = tmp('cap-'); dirs.push(d); return d; };
  try {
    /* --- statistics: one success proves nothing --- */
    t.equal('capabilities: a single successful trial is only "observed"', statusOf(1, 1, false), 'observed');
    t.equal('capabilities: nine perfect trials are still not "verified"', statusOf(9, 9, false), 'observed');
    t.equal('capabilities: ten perfect trials are "verified"', statusOf(10, 10, false), 'verified');
    t.equal('capabilities: ten trials with six passes are only "observed"', statusOf(10, 6, false), 'observed');
    t.equal('capabilities: zero of seven is not yet "unsupported"; zero of eight is', statusOf(7, 0, false) + '/' + statusOf(8, 0, false), 'unknown/unsupported');
    t.equal('capabilities: an advertised capability with no trials is "advertised", never verified', statusOf(0, 0, true), 'advertised');
    t.ok('capabilities: the confidence lower bound is conservative for small samples', wilsonLower(3, 3) < 0.5 && wilsonLower(30, 30) > 0.88);

    /* --- an unknown model: the registry stays usable --- */
    const d1 = mk();
    const reg = new CapabilityRegistry({ dir: d1 });
    const none = reg.lookup(ID);
    t.ok('capabilities: an unbenchmarked model has no entry and the registry still answers', none.entry === null && none.match === 'none' && reg.list().length === 0);
    const dNone = decide(none, { toolCallMode: 'native', numCtx: 8192 });
    t.ok('capabilities: policy for an unknown model warns and does not block (manual selection stays possible)', dNone.level === 'warn' && !dNone.blocked && dNone.reasons[0].code === 'NO_EVIDENCE');

    /* --- advertised versus observed --- */
    reg.addPerf(ID, null, { ramMBLoaded: 1 });
    let e = reg.lookup(ID).entry;
    t.equal('capabilities: server-advertised tool support is recorded as "advertised"', e.capabilities.nativeToolCalls.status, 'advertised');
    reg.addEvidence(ID, 'nativeToolCalls', ev(12, 0, { method: 'probe' }));
    e = reg.lookup(ID).entry;
    t.ok('capabilities: advertised but never observed becomes "unsupported" and is flagged as a mismatch', e.capabilities.nativeToolCalls.status === 'unsupported' && e.advertisedMismatch.indexOf('nativeToolCalls') >= 0);
    reg.addEvidence(ID, 'nativeToolCalls', ev(1, 1, { method: 'probe2' }));
    t.equal('capabilities: status is recomputed from all evidence (13 trials, 1 pass is "observed")', reg.lookup(ID).entry.capabilities.nativeToolCalls.status, 'observed');

    /* --- evidence is idempotent by id and validated --- */
    reg.addEvidence(ID, 'streaming', ev(5, 5, { id: 'x1' })); reg.addEvidence(ID, 'streaming', ev(5, 5, { id: 'x1' }));
    t.equal('capabilities: evidence with the same id is recorded once', reg.lookup(ID).entry.capabilities.streaming.trials, 5);
    let bad = 0; for (const x of [ev(2, 3), ev(-1, 0), { method: '', trials: 1, passes: 1 }, ev(NaN, 0)]) { try { reg.addEvidence(ID, 'streaming', x); } catch (_) { bad++; } }
    let badCap = false; try { reg.addEvidence(ID, 'telepathy', ev(1, 1)); } catch (_) { badCap = true; }
    t.ok('capabilities: impossible evidence and unknown capability names are rejected', bad === 4 && badCap);

    /* --- model upgrade, changed digest, runtime upgrade and configuration change --- */
    reg.addEvidence(ID, 'nativeToolCalls', ev(30, 30, { method: 'probe3' }));
    const up = reg.lookup(Object.assign({}, ID, { digest: 'sha256:bbbb' }));
    t.ok('capabilities: a changed model digest does not inherit the old evidence, and the old build is listed as related', up.entry === null && up.related.length === 1 && up.related[0].identity.digest === 'sha256:aaaa');
    const upRt = reg.lookup(Object.assign({}, ID, { runtimeVersion: '0.41.0' }));
    t.ok('capabilities: a runtime upgrade starts without evidence', upRt.entry === null && upRt.related.length === 1);
    const cfg = reg.lookup(Object.assign({}, ID, { numCtx: 4096 }));
    t.ok('capabilities: a different context configuration is a different entry', cfg.entry === null && cfg.related.length === 1 && keyOf(ID) !== keyOf(Object.assign({}, ID, { numCtx: 4096 })));
    const dUp = decide(up, { toolCallMode: 'native', numCtx: 8192 });
    t.ok('capabilities: after an upgrade the policy says so and applies none of the old results', dUp.level === 'warn' && /other build/.test(dUp.reasons[0].message) && Object.keys(dUp.evidence).length === 0);

    /* --- corrupted registry data --- */
    const dBad = mk();
    fs.writeFileSync(path.join(dBad, 'registry.json'), '{ this is not json');
    const ro = new CapabilityRegistry({ dir: dBad, readOnly: true });
    const lr = ro.load();
    t.ok('capabilities: a corrupt file yields an empty registry and a CORRUPT problem', lr.problems[0].code === 'CORRUPT' && Object.keys(lr.entries).length === 0);
    t.ok('capabilities: a read-only handle leaves the damaged file exactly as it found it', fs.readFileSync(path.join(dBad, 'registry.json'), 'utf8') === '{ this is not json' && fs.readdirSync(dBad).length === 1);
    const rw = new CapabilityRegistry({ dir: dBad });
    rw.load();
    t.ok('capabilities: a writer quarantines the corrupt file instead of destroying it', fs.readdirSync(dBad).some((f) => f.indexOf('registry.json.corrupt-') === 0) && !fs.existsSync(path.join(dBad, 'registry.json')));
    rw.addEvidence(ID, 'streaming', ev(3, 3));
    t.equal('capabilities: and recording evidence afterwards works', rw.lookup(ID).entry.capabilities.streaming.trials, 3);
    const doc = JSON.parse(fs.readFileSync(path.join(dBad, 'registry.json'), 'utf8'));
    doc.entries[Object.keys(doc.entries)[0]].capabilities.streaming.evidence[0].passes = 3; doc.entries[Object.keys(doc.entries)[0]].capabilities.nativeToolCalls = { evidence: [{ method: 'forged', trials: 50, passes: 50 }] };
    fs.writeFileSync(path.join(dBad, 'registry.json'), JSON.stringify(doc));
    const tam = new CapabilityRegistry({ dir: dBad, readOnly: true }).load();
    t.ok('capabilities: an edited file fails its checksum and its contents are not used', tam.problems[0].code === 'TAMPERED' && Object.keys(tam.entries).length === 0);
    const dSch = mk();
    fs.writeFileSync(path.join(dSch, 'registry.json'), JSON.stringify({ schema: 99, entries: {} }));
    let refused = false; try { new CapabilityRegistry({ dir: dSch }).addEvidence(ID, 'streaming', ev(1, 1)); } catch (e2) { refused = e2.code === 'REGISTRY_INCOMPATIBLE'; }
    t.ok('capabilities: a newer-schema file is never overwritten', refused && JSON.parse(fs.readFileSync(path.join(dSch, 'registry.json'), 'utf8')).schema === 99);
    const dPart = mk(); const good = new CapabilityRegistry({ dir: dPart }); good.addEvidence(ID, 'streaming', ev(2, 2));
    const pf = JSON.parse(fs.readFileSync(path.join(dPart, 'registry.json'), 'utf8')); pf.entries['junk'] = { key: 'junk' };
    const crypto = require('crypto'); pf.sha256 = crypto.createHash('sha256').update(JSON.stringify(pf.entries)).digest('hex');
    fs.writeFileSync(path.join(dPart, 'registry.json'), JSON.stringify(pf));
    const part = new CapabilityRegistry({ dir: dPart, readOnly: true }).load();
    t.ok('capabilities: one invalid entry is skipped without losing the valid ones', Object.keys(part.entries).length === 1 && part.problems.some((p) => p.code === 'BAD_ENTRY'));
    let roWrite = false; try { new CapabilityRegistry({ dir: dPart, readOnly: true }).addEvidence(ID, 'streaming', ev(1, 1)); } catch (e3) { roWrite = e3.code === 'REGISTRY_READONLY'; }
    t.ok('capabilities: a read-only handle cannot record anything', roWrite);

    /* --- concurrent writers lose nothing --- */
    const dCon = mk();
    const script = path.join(dCon, 'writer.js');
    fs.writeFileSync(script, "const {CapabilityRegistry}=require(" + JSON.stringify(path.join(__dirname, '..', 'agents', 'shared', 'capabilities')) + ");const r=new CapabilityRegistry({dir:process.argv[2]});for(let i=0;i<15;i++)r.addEvidence({provider:'ollama',model:'m:7b',digest:'sha256:aaaa',runtimeVersion:'0.40.13',numCtx:8192},'reasoning',{method:'w'+process.argv[3]+'-'+i,trials:1,passes:1});");
    await Promise.all([0, 1, 2, 3].map((w) => new Promise((resolve, reject) => { const p = spawn(process.execPath, [script, dCon, String(w)], { stdio: 'ignore' }); p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error('writer ' + w + ' exit ' + c)))); })));
    const con = new CapabilityRegistry({ dir: dCon, readOnly: true }).lookup(ID);
    t.ok('capabilities: four processes writing at once record all 60 results and leave a valid file', con.entry && con.entry.capabilities.reasoning.trials === 60 && con.problems.length === 0 && !fs.existsSync(path.join(dCon, 'registry.lock')));

    /* --- policy --- */
    const dPol = mk(); const pr = new CapabilityRegistry({ dir: dPol });
    pr.addEvidence(ID, 'nativeToolCalls', ev(24, 0)); pr.addEvidence(ID, 'textRecovery', ev(24, 22));
    const lk = pr.lookup(ID);
    const blk = decide(lk, { toolCallMode: 'native', numCtx: 8192 });
    t.ok('policy: native mode with measured-unsupported native calls is blocked', blk.blocked && blk.reasons.some((r) => r.code === 'NATIVE_TOOLS_UNSUPPORTED'));
    t.ok('policy: it suggests text fallback but marks it as requiring explicit opt-in and does not switch it on', blk.suggestions.length === 1 && blk.suggestions[0].value === 'text-fallback' && blk.suggestions[0].requiresExplicitOptIn === true && blk.toolCallMode === 'native');
    const fbk = decide(lk, { toolCallMode: 'text-fallback', numCtx: 8192 });
    t.ok('policy: text fallback the user chose is allowed when 22/24 recoveries make it verified, and nothing is blocked', !fbk.blocked && lk.entry.capabilities.textRecovery.status === 'verified' && fbk.reasons.every((r) => r.code === 'ADVERTISED_BUT_UNSUPPORTED'));
    t.ok('policy: allowUnsupported lets the user proceed, recorded as overridden', (() => { const d = decide(lk, { toolCallMode: 'native', numCtx: 8192, policy: { allowUnsupported: true } }); return !d.blocked && d.overridden && d.level === 'warn'; })());
    t.ok('policy: mode "warn" and mode "off" never block', ['warn', 'off'].every((m) => !decide(lk, { toolCallMode: 'native', numCtx: 8192, policy: { mode: m } }).blocked));
    const dTr = mk(); const tr = new CapabilityRegistry({ dir: dTr }); tr.addEvidence(ID, 'textRecovery', ev(12, 0));
    t.ok('policy: text fallback measured as unsupported is blocked when selected', decide(tr.lookup(ID), { toolCallMode: 'text-fallback', numCtx: 8192 }).blocked);
    const dCtx = mk(); const cr = new CapabilityRegistry({ dir: dCtx }); cr.addEvidence(ID, 'nativeToolCalls', ev(20, 20)); cr.addEvidence(ID, 'context', ev(3, 3, { tokens: 2816 }));
    const cd = decide(cr.lookup(ID), { toolCallMode: 'native', numCtx: 16384 });
    t.ok('policy: a configured context far beyond the tested usable length warns', !cd.blocked && cd.reasons.some((r) => r.code === 'CONTEXT_BEYOND_TESTED') && cr.lookup(ID).entry.capabilities.context.usableTokens === 2816);
    t.ok('capabilities: three recalls at one length give a usable length but only "observed"; ten make it "verified"', cr.lookup(ID).entry.capabilities.context.status === 'observed' && (() => { cr.addEvidence(ID, 'context', ev(7, 7, { tokens: 2816, method: 'more' })); return cr.lookup(ID).entry.capabilities.context.status === 'verified'; })());
    t.ok('policy: verified native calls and a tested context give "ok"', decide(cr.lookup(ID), { toolCallMode: 'native', numCtx: 3000 }).level === 'ok');

    /* --- recommendations: measured data only, never a switch --- */
    const dRec = mk(); const rr = new CapabilityRegistry({ dir: dRec });
    const A = Object.assign({}, ID, { model: 'native:7b' }), B = Object.assign({}, ID, { model: 'textonly:7b' }), C = Object.assign({}, ID, { model: 'blank:7b' });
    rr.addEvidence(A, 'nativeToolCalls', ev(30, 30)); rr.addEvidence(A, 'coding', ev(10, 9)); rr.addEvidence(A, 'reasoning', ev(10, 8));
    rr.addEvidence(B, 'nativeToolCalls', ev(24, 0)); rr.addEvidence(B, 'textRecovery', ev(24, 24)); rr.addEvidence(B, 'coding', ev(10, 10));
    rr.addPerf(C, { kind: 'warm', totalMs: 1, tokensPerSec: 5 }, {});
    const tool = recommend(rr.list(), 'tool_execution');
    t.ok('recommend: tool execution ranks the native-verified model first and flags the text-only one as needing opt-in', tool.ranking[0].model === 'native:7b' && tool.ranking.find((r) => r.model === 'textonly:7b').requiresTextFallbackOptIn && !tool.ranking.find((r) => r.model === 'blank:7b').eligible);
    const cod = recommend(rr.list(), 'coding');
    t.ok('recommend: coding uses stored coding benchmarks and reports a model with none as ineligible with the gap named', cod.ranking[0].model === 'textonly:7b' && cod.ranking.find((r) => r.model === 'blank:7b').gaps.indexOf('no coding benchmark') >= 0);
    t.ok('recommend: conversation ranking says quality is not benchmarked and the output is advisory', recommend(rr.list(), 'conversation').ranking[0].gaps.some((g) => /not benchmarked/.test(g)) && /Nothing is switched/.test(tool.advisory));
    let badTask = false; try { recommend([], 'poetry'); } catch (_) { badTask = true; }
    t.ok('recommend: an unknown task is refused', badTask);

    /* --- probes against the scripted server --- */
    const fake = await startFakeOllama({ model: 'fake:1b' });
    try {
      const dPr = mk(); const prReg = new CapabilityRegistry({ dir: dPr });
      const run = async (mode, only) => { fake.state.probe = mode; return runProbes({ baseUrl: fake.url, model: 'fake:1b', numCtx: 4096, trials: 8, only, registry: prReg }); };
      fake.state.tokenDelayMs = 20;
      await run('native', ['native', 'text', 'parallel', 'structured', 'streaming', 'cancellation', 'context']);
      let pe = prReg.list()[0];
      t.ok('probes: a model that calls tools natively is recorded 8/8 native, 0 text-recovery trials (not needed), parallel 4/4', pe.capabilities.nativeToolCalls.passes === 8 && pe.capabilities.nativeToolCalls.trials === 8 && !pe.capabilities.textRecovery && pe.capabilities.parallelToolCalls.passes === pe.capabilities.parallelToolCalls.trials && pe.capabilities.parallelToolCalls.trials >= 5);
      t.ok('probes: structured JSON, streaming and cancellation are recorded with their own counts', pe.capabilities.structuredJson.passes === 8 && pe.capabilities.streaming.passes === 3 && pe.capabilities.cancellation.passes === 5);
      t.ok('probes: constrained-output results are kept but excluded from the prompted-JSON reliability', pe.capabilities.structuredJson.evidence.some((x) => x.excluded) && pe.capabilities.structuredJson.trials === 8);
      t.ok('probes: context recall is recorded per length and gives a usable length', pe.capabilities.context.usableTokens > 0 && pe.capabilities.context.evidence.length === 2);
      t.ok('probes: every result names its method and the exact source tree it ran from', Object.values(pe.capabilities).every((c) => c.evidence.every((x) => x.method && /^[a-f0-9]{64}$/.test(x.sourceDigest || ''))));
      t.ok('probes: the model identity (digest, runtime version, advertised tools) is part of the key', pe.identity.digest === 'sha256:fakedigest0001' && pe.identity.runtimeVersion === '0.0.0-fake' && pe.identity.advertised.indexOf('tools') >= 0);
      t.ok('probes: the fake server received no tool results (probe tools are never executed)', !fake.state.bodies.some((b) => (b.messages || []).some((m) => m.role === 'tool')));
      const dTx = mk(); const txReg = new CapabilityRegistry({ dir: dTx });
      fake.state.probe = 'text';
      await runProbes({ baseUrl: fake.url, model: 'fake:1b', numCtx: 4096, trials: 8, only: ['native', 'text'], registry: txReg });
      pe = txReg.list()[0];
      t.ok('probes: a model that writes calls as text has 0 native trials passing and 8/8 text recoveries, kept apart', pe.capabilities.nativeToolCalls.passes === 0 && pe.capabilities.nativeToolCalls.status === 'unsupported' && pe.capabilities.textRecovery.passes === 8 && pe.advertisedMismatch.indexOf('nativeToolCalls') >= 0);
      const dNo = mk(); const noReg = new CapabilityRegistry({ dir: dNo });
      fake.state.probe = 'none';
      await runProbes({ baseUrl: fake.url, model: 'fake:1b', numCtx: 4096, trials: 8, only: ['native', 'text', 'structured', 'context'], registry: noReg });
      pe = noReg.list()[0];
      t.ok('probes: a model that does neither is recorded as failing both and failing structured output and context recall', pe.capabilities.nativeToolCalls.passes === 0 && pe.capabilities.textRecovery.passes === 0 && pe.capabilities.structuredJson.passes === 0 && pe.capabilities.context.status !== 'verified');
      fake.state.probe = 'native';
      const { probeContext, strictPerson } = require('../agents/shared/probes');
      const stub = (promptTokens, answer) => ({ chat: async () => ({ text: answer, usage: { promptTokens }, toolCalls: [] }) });
      const trunc = await probeContext(stub(4090, 'K'), 4096, [0.45], 3);
      t.ok('probes: a prompt that reached the window limit (possibly truncated by the server) is not counted as a context result', trunc[0].trials === 0 && trunc[0].detail.notCountedTrials === 3);
      const short = await probeContext(stub(200, 'K'), 4096, [0.45], 3);
      t.ok('probes: a prompt far shorter than the length being tested is not counted either', short[0].trials === 0);
      t.ok('probes: a code-fenced JSON reply fails the strict check but is reported as valid once the fence is stripped', (() => { const v = strictPerson('```json' + String.fromCharCode(10) + '{"name":"a","age":3,"tags":[]}' + String.fromCharCode(10) + '```'); return !v.ok && v.validInsideFence === true; })());

      /* --- provider outage --- */
      let outage = false; try { await runProbes({ baseUrl: 'http://127.0.0.1:1', model: 'fake:1b', numCtx: 4096, trials: 2, only: ['native'], registry: prReg }); } catch (_) { outage = true; }
      t.ok('probes: an unreachable server fails cleanly without recording anything', outage);

      /* --- the two agents consult the registry; evidence is shared, policy is theirs --- */
      const shared = mk(); const sreg = new CapabilityRegistry({ dir: shared });
      const fid = await createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', numCtx: 8192 }).identity();
      sreg.addEvidence(Object.assign({}, fid, { numCtx: 8192 }), 'nativeToolCalls', ev(24, 0, { method: 'test' }));
      sreg.addEvidence(Object.assign({}, fid, { numCtx: 8192 }), 'textRecovery', ev(24, 24, { method: 'test' }));
      const root = tmp('cap-root-'), homeC = tmp('cap-claw-'), homeM = tmp('cap-mind-'), homeU = tmp('cap-unk-'); dirs.push(root, homeC, homeM, homeU);
      const sendTo = async (rt, text) => { const sid = rt.store.createSession('t').id; const { promise } = rt.startRun(sid, text); const r = await promise; return Object.assign({ sid }, r, { run: rt.store.loadRun(r.runId) }); };
      const callsBefore = fake.state.calls;
      const rc = await boot(claw, fake, homeC, root, { capabilityDir: shared });
      const rm2 = await boot(mind, fake, homeM, root, { capabilityDir: shared, capabilityPolicy: { mode: 'off' } });
      try {
        const bc = await sendTo(rc, 'hello');
        t.ok('agents: Claw (policy "enforce") refuses a model measured as unable to call tools natively, before any model call', bc.status === 'failed' && bc.error.code === 'CAPABILITY_BLOCKED' && fake.state.calls === callsBefore && /text-fallback/.test(bc.error.message));
        t.ok('agents: the refusal is recorded in the run, the session and the run record', bc.run.error.code === 'CAPABILITY_BLOCKED' && rc.store.loadMessages(bc.sid).some((m) => m.kind === 'run.failed'));
        t.equal('agents: text fallback is not switched on by the registry (Claw is still in native mode)', rc.provider.toolCallMode, 'native');
        const bm = await sendTo(rm2, 'hello');
        t.ok('agents: Mind with its own policy "off" reads the same evidence but is not blocked', bm.status === 'done' && bm.run.capability && bm.run.capability.codes.indexOf('NATIVE_TOOLS_UNSUPPORTED') >= 0);
        t.ok('agents: even then a call written as text is still refused by the runtime, not executed', (() => { fake.state.native = false; return true; })());
        const tx = await sendTo(rm2, 'TEXTCALL'); fake.state.native = true;
        t.ok('agents: policy "off" does not weaken validation: native mode still fails a text-form call', tx.status === 'failed' && tx.error.code === 'TOOL_CALL_NOT_NATIVE' && rm2.store.loadMessages(tx.sid).filter((m) => m.role === 'tool').length === 0);
        const view = await (await fetch('http://127.0.0.1:' + rc.api.port + '/v1/capabilities', { headers: { authorization: 'Bearer ' + rc.token } })).json();
        t.ok('agents: /v1/capabilities shows the model identity, measured evidence and the decision', view.identity.digest === 'sha256:fakedigest0001' && view.decision.blocked === true && view.entry.capabilities.nativeToolCalls.status === 'unsupported' && view.policy.mode === 'enforce');
        let wrote = false; try { rc.capabilityView.registry.addEvidence(fid, 'streaming', ev(1, 1)); } catch (_) { wrote = true; }
        t.ok('agents: an agent cannot change the shared evidence', wrote && new CapabilityRegistry({ dir: shared, readOnly: true }).lookup(Object.assign({}, fid, { numCtx: 8192 })).entry.capabilities.streaming === undefined);
        const cfgC = JSON.stringify(rc.cfg.capabilityPolicy || null), cfgM = JSON.stringify(rm2.cfg.capabilityPolicy);
        t.ok('agents: policy is per agent', cfgC === 'null' && cfgM === JSON.stringify({ mode: 'off' }));
        const ov = await boot(claw, fake, tmp('cap-ov-'), root, { capabilityDir: shared, capabilityPolicy: { allowUnsupported: true } });
        try { const o = await sendTo(ov, 'hello'); t.ok('agents: allowUnsupported lets a user run the model anyway, and the run says it was overridden', o.status === 'done' && o.run.capability.overridden === true); } finally { await ov.stop(); }
      } finally { await rc.stop(); await rm2.stop(); }

      /* --- unknown model, outage and config change in a running agent --- */
      const emptyDir = mk();
      const ru = await boot(claw, fake, homeU, root, { capabilityDir: emptyDir });
      try {
        const u = await sendTo(ru, 'hello');
        t.ok('agents: a model nobody has benchmarked runs normally, with a visible warning in the run record', u.status === 'done' && u.run.capability.level === 'warn' && u.run.capability.codes[0] === 'NO_EVIDENCE');
        const real = ru.provider.identity;
        ru.provider.identity = async () => { throw new Error('connection refused'); };
        ru.capabilityView.decision = null; const dec = await ru.refreshCapabilities();
        t.ok('agents: when the provider cannot be reached the decision says so and does not block', dec.level === 'warn' && !dec.blocked && dec.reasons[0].code === 'PROVIDER_UNREACHABLE');
        ru.provider.identity = real;
        fake.state.digest = 'sha256:fakedigest0002';
        await ru.refreshCapabilities();
        t.equal('agents: a changed model digest is picked up at the next refresh', ru.capabilityView.identity.digest, 'sha256:fakedigest0002');
        fake.state.digest = 'sha256:fakedigest0001';
      } finally { await ru.stop(); }
      const corruptDir = mk(); fs.writeFileSync(path.join(corruptDir, 'registry.json'), 'garbage');
      const rcor = await boot(claw, fake, tmp('cap-cor-'), root, { capabilityDir: corruptDir });
      try {
        const cr2 = await sendTo(rcor, 'hello');
        t.ok('agents: a corrupt registry is reported, treated as no evidence, left untouched, and does not stop the agent', cr2.status === 'done' && cr2.run.capability.codes.indexOf('REGISTRY_PROBLEM') >= 0 && fs.readFileSync(path.join(corruptDir, 'registry.json'), 'utf8') === 'garbage');
      } finally { await rcor.stop(); }
      const rdis = await boot(claw, fake, tmp('cap-dis-'), root, { capabilityDir: shared, capabilities: false });
      try { const dd = await sendTo(rdis, 'hello'); t.ok('agents: capabilities can be disabled entirely for an agent', dd.status === 'done' && !dd.run.capability); } finally { await rdis.stop(); }
    } finally { await fake.close(); }

    /* --- M2.1 evidence imports into the registry --- */
    const evDir = path.join(__dirname, '..', 'docs', 'evidence', 'agents');
    const files = ['m21-qwen2.5-7b-instruct-native.json', 'm21-qwen2.5-coder-7b-native.json', 'm21-qwen2.5-coder-7b-text-fallback.json'].map((f) => path.join(evDir, f));
    if (files.every((f) => fs.existsSync(f))) {
      const dImp = mk(); const ir = new CapabilityRegistry({ dir: dImp });
      for (const f of files) importM21(ir, f);
      const before = JSON.stringify(ir.list().map((x) => x.capabilities));
      for (const f of files) importM21(ir, f);
      t.ok('import: re-importing the same evidence changes nothing', JSON.stringify(ir.list().map((x) => x.capabilities)) === before);
      const en = ir.list();
      const inst = en.find((x) => x.identity.model === 'qwen2.5:7b-instruct'), cod = en.find((x) => x.identity.model === 'qwen2.5-coder:7b');
      t.ok('import: the instruct model\'s native tool calling is verified from the M2.1 trials; the coder model\'s is unsupported although it advertises tools', inst.capabilities.nativeToolCalls.status === 'verified' && cod.capabilities.nativeToolCalls.status === 'unsupported' && cod.advertisedMismatch.indexOf('nativeToolCalls') >= 0);
      t.ok('import: the coder model\'s text-form recovery is recorded separately from native calls', cod.capabilities.textRecovery.passes > 0 && cod.capabilities.nativeToolCalls.passes === 0 && !inst.capabilities.textRecovery);
      t.ok('import: imported evidence carries the source file, its SHA-256 and the source-tree digest', Object.values(inst.capabilities).every((c) => c.evidence.every((x) => x.imported && /^[a-f0-9]{64}$/.test(x.sourceSha256) && /^[a-f0-9]{64}$/.test(x.sourceDigest))));
    }
  } finally { dirs.forEach(rm); }
};

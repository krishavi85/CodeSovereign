'use strict';
const R = 'C:/RecoveredProjects/CodeSovereign-mind-m315';
const fs = require('fs'), os = require('os'), path = require('path');
const claw = require(R + '/agents/sovereignclaw');
const origins = require(R + '/agents/sovereignclaw/origins');
const { createRuntime } = require(R + '/agents/shared/runtime');
const { createOllamaProvider } = require(R + '/agents/shared/ollama');
const { startFakeOllama } = require(R + '/agents/shared/fake-ollama');
const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const out = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  out('--- A. fromEventSource fuzz: can any attacker-influenced source string yield kind direct?');
  const srcs = ['direct', 'owner', 'channel:direct', 'webhook:', 'schedule:', 'agent', 'agent:x', 'api', 'API', ' api', 'channel:', '__proto__', 'webhook', 'channel:owner\nwebhook:x'];
  for (const s of srcs) out(JSON.stringify(s).padEnd(28), JSON.stringify(origins.fromEventSource(s)));
  out('kinds ever returned include direct?', ['x', 'agent', 'api'].some((s) => origins.fromEventSource(s).kind === 'direct'), '(KINDS list:', origins.KINDS.join(','), ')');

  const fake = await startFakeOllama({ model: 'fake:1b' });
  const provider = createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
  const home = tmp('rvc-home-');
  fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
  const rt = await createRuntime(claw, { home, provider, config: { port: 0, numCtx: 8192, capabilities: false, channels: { allow: { good: ['alice'] } }, scheduler: { enabled: false } } });
  await rt.start();
  const url = 'http://127.0.0.1:' + rt.api.port, tok = { authorization: 'Bearer ' + rt.token, 'content-type': 'application/json' };

  out('--- B. provenance laundering: a webhook-origin run calls emit_event; what origin does the follow-up run carry?');
  const wh = rt.extra.auth.createWebhook({ name: 'wh test', tools: ['emit_event'] }, ['emit_event', 'clock_now']);
  const s1 = rt.store.createSession('event: webhook', { event: 'evt-fake' }); // session of a webhook-origin run
  const ctx = { agent: 'sovereignclaw', sessionId: s1.id, runId: 'r1', permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, registry: rt.registry.subset(['emit_event']), emit() {} };
  const r = await rt.registry.call('emit_event', { type: 'reminder.due', note: 'ATTACKER CONTROLLED TEXT from a webhook body' }, ctx);
  out('emit_event ->', JSON.stringify(r).slice(0, 120));
  await sleep(1500);
  const evs = rt.extra.events.list(5); const e = evs.find((x) => x.type === 'reminder.due'); out('queued event source:', e && e.source, '| status', e && e.status);
  const sess = rt.store.listSessions().filter((s) => /reminder.due/.test(s.title || ''));
  for (const s of sess) { const msgs = rt.store.loadMessages(s.id).filter((m) => m.role === 'user'); out('follow-up run user message origin:', JSON.stringify(msgs.map((m) => m.origin))); }

  out('--- C. inbound with prototype-ish channel names (API token required)');
  for (const ch of ['__proto__', 'constructor', 'hasOwnProperty', 'good']) { const rr = await fetch(url + '/v1/channels/' + ch + '/inbound', { method: 'POST', headers: tok, body: JSON.stringify({ sender: 'mallory', text: 'hi' }) }); out(ch.padEnd(16), rr.status, (await rr.text()).slice(0, 90)); }

  out('--- D. general API token on messages route -> origin?');
  const sid = rt.store.createSession('t').id;
  const rr = await fetch(url + '/v1/sessions/' + sid + '/messages', { method: 'POST', headers: tok, body: JSON.stringify({ text: 'hello', origin: 'direct' }) });
  out(rr.status); await sleep(500);
  out('origin recorded:', JSON.stringify(rt.store.loadMessages(sid).filter((m) => m.role === 'user').map((m) => m.origin)));
  out('--- E. gateway: approvals/owner routes absent; approver header ignored');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });

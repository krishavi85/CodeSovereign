'use strict';
/* SovereignClaw on its own: the common runtime checks plus its event queue and inbound gate. */
const fs = require('fs');
const path = require('path');
const claw = require('../agents/sovereignclaw');
const mind = require('../agents/sovereignmind');
const { runAgentSuite, boot, sleep } = require('./agents-common');

module.exports = async function (t) {
  const s = await runAgentSuite(t, claw, mind);
  try {
    const { rt } = s;
    const e = rt.extra.events.enqueue('ping', { a: 1 }, 'say pong', 'api');
    let done = null;
    for (let i = 0; i < 100 && !done; i++) { await sleep(50); const x = rt.extra.events.get(e.id); if (x.status === 'done' || x.status === 'failed') done = x; }
    t.ok('claw: an event is queued, run through the model and recorded', done && done.status === 'done' && /say pong/.test(done.result.text));
    t.ok('claw: the event ran in its own session, not an existing one', rt.store.listSessions().some((x) => x.event === e.id));
    let threw = false; try { rt.extra.events.enqueue('Bad Type!', {}); } catch (_) { threw = true; }
    t.ok('claw: an event type with unsafe characters is refused', threw);

    // a crash leaves an event marked running; the next start must run it again
    await rt.stop();
    const q = path.join(s.home, 'events', 'queue.json');
    const items = JSON.parse(fs.readFileSync(q, 'utf8'));
    items.push({ id: 'evt-crash0000000001', type: 'crashed', payload: {}, prompt: 'say recovered', source: 'api', status: 'running', attempts: 1, createdAt: new Date().toISOString() });
    fs.writeFileSync(q, JSON.stringify(items));
    const rt2 = await boot(claw, s.fake, s.home, s.root);
    let rec = null;
    for (let i = 0; i < 100 && !rec; i++) { await sleep(50); const x = rt2.extra.events.get('evt-crash0000000001'); if (x && (x.status === 'done' || x.status === 'failed')) rec = x; }
    t.ok('claw: an event that was running at a crash is re-queued and completes after restart', rec && rec.status === 'done' && rec.attempts === 2);
    t.ok('claw: it has no memory interface and no skills interface', !rt2.registry.has('memory_propose') && !rt2.registry.has('skill_view'));
    t.ok('claw: it offers no shell, network or external tool', rt2.registry.describe().every((x) => ['command', 'network', 'external'].indexOf(x.perm) < 0));
    await rt2.stop();
  } finally { await s.fake.close(); [s.root, s.outside, s.home, s.homeOther].forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* in use */ } }); }
};

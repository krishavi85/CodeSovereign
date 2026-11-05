'use strict';
/* SovereignMind on its own: the common runtime checks plus memory approval, skills and delegation limits. */
const fs = require('fs');
const claw = require('../agents/sovereignclaw');
const mind = require('../agents/sovereignmind');
const { runAgentSuite, boot, toolMsgs } = require('./agents-common');

module.exports = async function (t) {
  const s = await runAgentSuite(t, mind, claw);
  try {
    const { rt, send } = s;
    const rem = await send(rt, 'REMEMBER the cat is called Miso');
    const items = rt.extra.memory.list();
    t.ok('mind: a memory the model proposes stays pending', items.length === 1 && items[0].status === 'pending' && items[0].source.sessionId === rem.sid);
    const r0 = await send(rt, 'RECALL cat');
    t.ok('mind: pending memory is not recalled', !/Miso/.test(JSON.stringify(toolMsgs(rt, r0.sid))));
    rt.extra.memory.decide(items[0].id, 'approved');
    const r1 = await send(rt, 'RECALL cat');
    t.ok('mind: approved memory is recalled and returned to the model', /Miso/.test(JSON.stringify(toolMsgs(rt, r1.sid))) && /^Tool said: /.test(r1.text)); // M3.4: the note now follows its attribution, beyond the first characters the fake model echoes
    t.ok('mind: the model has no tool that approves memory or writes skills', !rt.registry.has('memory_approve') && !rt.registry.has('skill_save') && !rt.registry.has('skill_install'));

    // delegation limits, driven by a scripted model that asks for a fourth specialist in one turn
    const scripted = { toolCallMode: 'native', chat: async (req) => {
      const sys = req.messages[0].content;
      if (/^You are a research specialist/.test(sys)) return { text: 'found it', toolCalls: [] };
      const done = req.messages.filter((m) => m.role === 'tool').length;
      if (done === 0) return { text: '', toolCalls: [1, 2, 3, 4].map((i) => ({ id: 'c' + i, name: 'delegate_task', arguments: { role: 'researcher', task: 'question number ' + i } })) };
      return { text: 'all done', toolCalls: [] };
    }, health: async () => ({ ok: true }), info: async () => ({}) };
    const rt2 = await require('../agents/shared/runtime').createRuntime(mind, { home: s.homeOther + '-d', provider: scripted, config: { port: 0 } });
    await rt2.start();
    const d = rt2.store.createSession('d');
    const { promise } = rt2.startRun(d.id, 'ask four specialists');
    const dr = await promise;
    const tm = toolMsgs(rt2, d.id);
    t.ok('mind: three delegations run; the fourth is refused deterministically', dr.status === 'done' && tm.length === 4 && tm.filter((x) => x.ok).length === 3 && /at most 3/.test(tm[3].content));
    const subs = rt2.store.listSessions().filter((x) => x.parentSessionId === d.id);
    t.ok('mind: each specialist ran in its own session with its own run', subs.length === 3 && subs.every((x) => rt2.store.loadMessages(x.id)[0].content.indexOf('ask four') < 0));
    t.ok('mind: specialists have no delegate tool (depth is capped)', !rt2.registry.subset(['memory_search', 'skill_list', 'skill_view', 'read_file', 'clock_now']).has('delegate_task'));
    await rt2.stop();
    try { fs.rmSync(s.homeOther + '-d', { recursive: true, force: true }); } catch (_) { /* in use */ }
  } finally { await s.rt.stop().catch(() => {}); await s.fake.close(); [s.root, s.outside, s.home, s.homeOther].forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* in use */ } }); }
};

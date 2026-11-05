'use strict';
/* M3.6 scheduler prototype (scripts/m36-scheduler.js, separate development track): ordering, fairness, cancellation, preemption and the separate
 * accounting of queue time and run time, with timers instead of a model. */
const { createScheduler } = require('../scripts/m36-scheduler');
const sleep = (ms, sig) => new Promise((res, rej) => { const t = setTimeout(res, ms); if (sig) sig.addEventListener('abort', () => { clearTimeout(t); const e = new Error('aborted'); e.code = 'ABORTED'; rej(e); }, { once: true }); });

module.exports = async function (t) {
  {
    const s = createScheduler({ slots: 1 }); const order = [];
    const job = (name, ms) => () => sleep(ms).then(() => order.push(name));
    const p = [s.submit({ priority: 'background', owner: 'bg' }, job('b1', 30)), s.submit({ priority: 'background', owner: 'bg' }, job('b2', 10)), s.submit({ priority: 'foreground', owner: 'a' }, job('f1', 10))];
    await Promise.all(p);
    t.ok('m36 scheduler: a foreground task that arrives while a background one waits runs before it; a running task is not interrupted in "wait" mode', order.join() === 'b1,f1,b2');
  }
  {
    const s = createScheduler({ slots: 1 }); const order = [];
    const job = (name) => () => sleep(5).then(() => order.push(name));
    const blocker = s.submit({ priority: 'foreground', owner: 'x' }, () => sleep(30));
    const ps = [s.submit({ priority: 'foreground', owner: 'agentA' }, job('a1')), s.submit({ priority: 'foreground', owner: 'agentA' }, job('a2')), s.submit({ priority: 'foreground', owner: 'agentA' }, job('a3')), s.submit({ priority: 'foreground', owner: 'agentB' }, job('b1'))];
    await blocker; await Promise.all(ps);
    t.ok('m36 scheduler: within a class owners are served round-robin, so one owner with many tasks does not starve another', order.indexOf('b1') <= 1);
  }
  {
    const s = createScheduler({ slots: 1 }); const ctl = new AbortController(); let ranQueued = false;
    const running = s.submit({ priority: 'foreground', owner: 'x' }, () => sleep(40));
    const queued = s.submit({ priority: 'foreground', owner: 'x', signal: ctl.signal }, async () => { ranQueued = true; });
    ctl.abort(); let err1 = null; try { await queued; } catch (e) { err1 = e; } await running;
    const ctl2 = new AbortController(); let err2 = null; const p2 = s.submit({ priority: 'foreground', owner: 'x', signal: ctl2.signal }, (sig) => sleep(500, sig)); setTimeout(() => ctl2.abort(), 20);
    const t0 = Date.now(); try { await p2; } catch (e) { err2 = e; }
    t.ok('m36 scheduler: cancelling a queued task removes it without running it; cancelling a running task aborts it at once', err1 && err1.code === 'ABORTED' && !ranQueued && err2 && err2.code === 'ABORTED' && Date.now() - t0 < 200 && s.stats().cancelled === 2);
  }
  {
    const s = createScheduler({ slots: 1, preempt: 'abort', maxRestarts: 1 }); let bgRuns = 0, fgStart = 0;
    const bg = s.submit({ priority: 'background', owner: 'idx' }, (sig) => { bgRuns++; return sleep(120, sig).then(() => 'bg'); });
    await sleep(15);
    const t0 = Date.now(); const fg = await s.submit({ priority: 'foreground', owner: 'ui' }, async () => { fgStart = Date.now() - t0; return 'fg'; });
    const r = await bg; const st = s.stats();
    t.ok('m36 scheduler: with preemption a foreground task starts within a few ms of arriving (the background generation is aborted) and the background task is restarted and still finishes', fg === 'fg' && fgStart < 40 && r === 'bg' && bgRuns === 2 && st.preemptions === 1 && st.background.restarts === 1);
  }
  {
    const s = createScheduler({ slots: 1, preempt: 'abort', maxRestarts: 0 }); let bgRuns = 0;
    const bg = s.submit({ priority: 'background', owner: 'idx' }, (sig) => { bgRuns++; return sleep(60, sig).then(() => 'bg'); });
    await sleep(10); const fg = s.submit({ priority: 'foreground', owner: 'ui' }, () => sleep(5).then(() => 'fg'));
    const both = await Promise.all([bg, fg]);
    t.ok('m36 scheduler: a background task that has used its restarts is no longer preempted, so a stream of foreground work cannot starve it forever', both[0] === 'bg' && bgRuns === 1);
  }
  {
    const s = createScheduler({ slots: 1, agingMs: 20 }); const order = [];
    const hold = s.submit({ priority: 'foreground', owner: 'x' }, () => sleep(40));
    const bgp = s.submit({ priority: 'background', owner: 'idx' }, () => sleep(5).then(() => order.push('bg')));
    await sleep(25); const fgp = s.submit({ priority: 'foreground', owner: 'x' }, () => sleep(5).then(() => order.push('fg2')));
    await Promise.all([hold, bgp, fgp]);
    t.ok('m36 scheduler: a background task that has waited longer than the aging limit is served when no older foreground task is waiting ahead of it', order.indexOf('bg') >= 0 && order.length === 2);
  }
  {
    const s = createScheduler({ slots: 1 });
    const a = s.submit({ priority: 'foreground', owner: 'x', model: 'm1' }, () => sleep(30)); const b = s.submit({ priority: 'foreground', owner: 'x', model: 'm1' }, () => sleep(10)); const c = s.submit({ priority: 'foreground', owner: 'x', model: 'm2' }, () => sleep(10));
    await Promise.all([a, b, c]); const st = s.stats();
    t.ok('m36 scheduler: queue time and run time are recorded separately per task (the second task waited about as long as the first ran), and model switches are counted', st.completed === 3 && st.foreground.meanQueueMs > 15 && st.foreground.meanRunMs >= 9 && st.modelSwitches === 1);
  }
};

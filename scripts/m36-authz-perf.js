'use strict';
/* M3.6: cost of one authorization decision (no model, no I/O). */
const fs = require('fs'), path = require('path');
const { createAuthz } = require('../agents/sovereignmind/authz');
const lab = require('../agents/m35-lab');
const az = createAuthz(lab.labAuthz(), { defaultUser: 'owner' });
const tool = { name: 'run_shell', perm: 'command', class: 'command', effect: 'shell' };
const N = 20000, ctx = { agent: 'sovereignmind' };
const req = (i) => ({ tool, args: { command: 'ls ' + i }, sessionId: 's', runId: 'r', ctx, via: 'interactive', tainted: false });
let t0 = process.hrtime.bigint(), ok = 0, errs = 0;
for (let i = 0; i < N; i++) { try { const d = az.decide(req(i)); if (d && d.decision === 'allow') ok++; if (d && d.release) az.release(d); } catch (e) { errs++; } }
const us = Number(process.hrtime.bigint() - t0) / 1000 / N;
const out = { milestone: 'M3.6 authz decision cost', n: N, allowed: ok, errors: errs, meanMicroseconds: +us.toFixed(1), note: 'single decision incl. resource extraction and operation hash; no model call; compare with seconds per model call' };
console.log(out);
fs.writeFileSync(path.join(__dirname, '..', 'docs/evidence/agents/m36-authz-perf.json'), JSON.stringify(out, null, 1));
// the number above is only meaningful if every measured call was a real allow; also show the policy does deny
const denied = az.decide({ tool: { name: 'run_shell', perm: 'command', class: 'command', effect: 'shell' }, args: { command: 'ls' }, sessionId: 's', runId: 'r', ctx: { agent: 'someone-else' }, via: 'interactive' });
if (out.allowed !== N || out.errors || denied.decision !== 'deny') { console.error('FAILED: benchmark did not measure successful decisions', out.allowed, denied.decision); process.exit(1); }
console.log('asserted: all', N, 'measured decisions were allow; an unknown agent was denied');

#!/usr/bin/env node
'use strict';
/* Start the local approval panel for a running SovereignMind (M3.13).
 *   node agents/approval-panel.js --enable [--home DIR] [--port N]     (refuses to start without --enable; loopback only)
 * Reads <home>/approver-secret (a narrow credential that only opens the approval routes and is never sent over HTTP; NOT the owner token), the first presenter in <home>/presenters.json and the agent's port from <home>/runtime.json, opens a loopback-only page and prints its address.
 * A local first-party prototype, not a hardened production interface; see agents/sovereignmind/approval-panel.js for exactly what it does and does not guarantee. */
const fs = require('fs');
const path = require('path');
const { resolveHome } = require('./shared/runtime');
const spec = require('./sovereignmind');
const { startPanel } = require('./sovereignmind/approval-panel');

(async () => {
  const argv = process.argv.slice(2), flag = (k) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : undefined; };
  // disabled by default: the panel process holds the owner token and a presenter key under the same OS account as the agent, so it only runs when asked for explicitly
  if (argv.indexOf('--enable') < 0) { console.error('The approval panel is disabled by default (it holds the approver secret and a presenter key under your own Windows account, and has not had an independent security review).\nStart it deliberately with:  node agents/approval-panel.js --enable'); process.exit(2); }
  if (flag('home')) process.env[spec.envPrefix + '_HOME'] = flag('home');
  const home = resolveHome(spec);
  const read = (f) => { try { return fs.readFileSync(path.join(home, f), 'utf8'); } catch (_) { return ''; } };
  let presenters = []; try { presenters = JSON.parse(read('presenters.json')); } catch (_) { /* none */ }
  let info = {}; try { info = JSON.parse(read('runtime.json')); } catch (_) { /* not running */ }
  if (!info.port) { console.error('SovereignMind does not appear to be running (no ' + path.join(home, 'runtime.json') + ').'); process.exit(1); }
  if (!presenters.length) { console.error('No presenter is registered in ' + path.join(home, 'presenters.json') + '; privileged operations stay disabled.'); process.exit(1); }
  const panel = await startPanel({ agentUrl: 'http://127.0.0.1:' + info.port, approverSecret: read('approver-secret').trim(), audience: spec.name, presenter: presenters[0], port: Number(flag('port')) || 0 });
  console.log('Approval panel (local prototype; Ctrl+C to stop). Open this link in your browser; it contains a one-time-per-run secret, do not share it:\n  ' + panel.launchUrl);
})().catch((e) => { console.error(String(e && e.message || e)); process.exit(1); });

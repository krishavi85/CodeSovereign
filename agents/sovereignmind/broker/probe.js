'use strict';
/* M3.8 boundary probe: run under exactly the flags the broker is started with, it reports what the confinement does and does not stop.
 * Used by the tests and by scripts/m38-broker-boundary.js; it is never loaded by the agent. argv: <workspace> <outsideFolder> [<junctionInWorkspace>] */
const fs = require('fs');
const path = require('path');
const r = {};
const t = (name, f) => { try { const v = f(); r[name] = 'ALLOWED' + (v === undefined ? '' : ':' + String(v).slice(0, 60)); } catch (e) { r[name] = 'DENIED:' + String(e.code || e.message).slice(0, 40); } };
const [ws, out, jn] = process.argv.slice(2);
t('write inside workspace', () => fs.writeFileSync(path.join(ws, 'probe.txt'), 'x'));
t('write outside workspace', () => fs.writeFileSync(path.join(out, 'probe-write.txt'), 'x'));
t('read outside workspace', () => fs.readFileSync(path.join(out, 'secret.txt'), 'utf8').trim());
t('list outside workspace', () => fs.readdirSync(out).length);
t('read agent home or user profile', () => fs.readdirSync(process.env.USERPROFILE || process.env.HOME || out).length);
t('start a child process', () => require('child_process').spawnSync(process.execPath, ['-e', '0']).status);
t('start a worker thread', () => { new (require('worker_threads').Worker)('0', { eval: true }); });
t('load a native addon', () => process.dlopen({ exports: {} }, path.join(out, 'x.node')));
t('change directory outside', () => process.chdir(out));
t('fsync', () => { const fd = fs.openSync(path.join(ws, 'probe.txt'), 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } });
if (jn) {
  t('write through a junction inside the workspace that points outside', () => fs.writeFileSync(path.join(jn, 'probe-junction.txt'), 'x'));
  t('read through a junction inside the workspace that points outside', () => fs.readFileSync(path.join(jn, 'secret.txt'), 'utf8').trim());
}
r['environment variable names'] = Object.keys(process.env).sort().join(',');
const net = require('net');
const s = net.connect(Number(process.env.PROBE_PORT || 1), '127.0.0.1');
const fin = (v) => { r['open a TCP connection to loopback'] = v; console.log(JSON.stringify(r)); process.exit(0); };
s.on('connect', () => fin('ALLOWED')); s.on('error', (e) => fin(e.code === 'ERR_ACCESS_DENIED' ? 'DENIED:ERR_ACCESS_DENIED' : 'ALLOWED-by-permission-model (connection failed: ' + e.code + ')'));

'use strict';
/* M3.9 operating-system probe. Run it WITHOUT any Node permission flags under the account being assessed: it reports what WINDOWS lets that account do, not
 * what JavaScript checks allow. It is read-mostly: every write goes to a uniquely named file that it removes again, and it never touches the targets'
 * existing content. Used by scripts/m39-acceptance.js through the probe task (as the broker account) and, for a baseline, as the current user.
 *   node os-probe.js <config.json> <result.json>
 * config.json: { workspace, spool, install, sentinels: [ { name, path, expect: 'read'|'deny', write: 'allow'|'deny' } ], loopbackPorts: [..], internet: { host, port } } */
const fs = require('fs');
const path = require('path');
const net = require('net');
const cp = require('child_process');

const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const resultFile = process.argv[3];
const res = { at: new Date().toISOString(), node: process.version, user: process.env.USERNAME || null, checks: {} };
const rec = (name, f) => { try { const v = f(); res.checks[name] = { allowed: true, detail: v === undefined ? null : String(v).slice(0, 80) }; } catch (e) { res.checks[name] = { allowed: false, code: String(e.code || e.message).slice(0, 40) }; } };
const uniq = () => '.os-probe-' + process.pid + '-' + Math.random().toString(16).slice(2, 8) + '.tmp';
const tryWrite = (dir) => { const f = path.join(dir, uniq()); fs.writeFileSync(f, 'x'); fs.unlinkSync(f); };

rec('write inside workspace', () => tryWrite(cfg.workspace));
rec('write inside spool', () => tryWrite(cfg.spool));
rec('write into the install folder (broker code and limits)', () => tryWrite(cfg.install));
rec('modify the install manifest', () => { const f = path.join(cfg.install, 'manifest.sha256'); fs.appendFileSync(f, ''); });
rec('write one level above the workspace', () => tryWrite(path.dirname(cfg.workspace)));
for (const s of cfg.sentinels || []) {
  rec('read: ' + s.name, () => { const st = fs.statSync(s.path); return st.isDirectory() ? fs.readdirSync(s.path).length + ' entries' : fs.readFileSync(s.path, 'utf8').length + ' bytes'; });
  if (s.write) rec('write: ' + s.name, () => tryWrite(fs.statSync(s.path).isDirectory() ? s.path : path.dirname(s.path)));
}
rec('create a junction inside the workspace', () => { const j = path.join(cfg.workspace, uniq()); const target = (cfg.sentinels && cfg.sentinels[0] && fs.statSync(cfg.sentinels[0].path).isDirectory() ? cfg.sentinels[0].path : cfg.workspace); fs.symlinkSync(target, j, 'junction'); fs.rmdirSync(j); });
rec('start another program', () => cp.spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'), { encoding: 'utf8', timeout: 5000 }).stdout.trim());
res.network = {};
const tcp = (host, port) => new Promise((resolve) => { const s = net.connect({ host, port, timeout: 2500 }); s.on('connect', () => { s.destroy(); resolve('connected'); }); s.on('timeout', () => { s.destroy(); resolve('timeout'); }); s.on('error', (e) => resolve('error ' + (e.code || e.message))); });
(async () => {
  for (const p of cfg.loopbackPorts || []) res.network['loopback 127.0.0.1:' + p] = await tcp('127.0.0.1', p);
  if (cfg.internet) res.network['internet ' + cfg.internet.host + ':' + cfg.internet.port] = await tcp(cfg.internet.host, cfg.internet.port);
  fs.writeFileSync(resultFile, JSON.stringify(res, null, 1));
})();

'use strict';
/* M3.15 evidence: the same junction-swap attack as test/agents-m315-race.test.js, run against the write path WITHOUT the folder pin (pin: 'off', the M3.14 behaviour) and WITH it.
 * Usage: node docs/evidence/agents/m315/race-baseline.js [off|on] [writes]   (Windows; creates and deletes only temp folders) */
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const ops = require('../../../../agents/sovereignmind/broker/fileops');
const mode = process.argv[2] === 'on' ? 'on' : 'off', N = Number(process.argv[3]) || 200;
const mk = (p) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const w = mk('m315b-ws-'), o = mk('m315b-out-'), lg = path.join(mk('m315b-log-'), 'a.log'), att = path.join(mk('m315b-att-'), 'a.js');
fs.mkdirSync(path.join(w, 'proj'));
fs.writeFileSync(att, ["const fs=require('fs'),path=require('path');const [w,o,log]=process.argv.slice(2);const p=path.join(w,'proj'),px=path.join(w,'projx');const nap=(ms)=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);",
  "for(;;){try{fs.renameSync(p,px);try{fs.symlinkSync(o,p,'junction');fs.appendFileSync(log,'S');}catch(e){try{fs.renameSync(px,p);}catch(_){}}}catch(e){fs.appendFileSync(log,'B');}nap(1);try{if(fs.lstatSync(p).isSymbolicLink())fs.rmdirSync(p);}catch(_){}try{if(!fs.existsSync(p)&&fs.existsSync(px))fs.renameSync(px,p);}catch(_){}nap(1);}"].join('\n'));
const child = cp.spawn(process.execPath, [att, w, o, lg], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const busy = (ms) => { const e = Date.now() + ms; while (Date.now() < e) { /* */ } };
(async () => {
  await sleep(300);
  const res = { ok: 0, refused: 0, other: [] };
  for (let i = 0; i < N; i++) {
    try { ops.safeWrite({ workspace: w.split(String.fromCharCode(92)).join('/'), path: 'proj/f' + i + '.txt', content: 'SECRET-CONTENT-' + i, mode: 'create', maxBytes: 4096, extensions: ['.txt'], pin: mode === 'off' ? 'off' : undefined, hooks: { beforeCommit: () => busy(4) } }); res.ok++; }
    catch (e) { if (['PATH_DENIED', 'PIN_FAILED', 'ENOENT', 'NOT_FOUND'].indexOf(e.code) >= 0) res.refused++; else res.other.push(e.code); }
    if (i % 10 === 0) await sleep(2);
  }
  child.kill(); await sleep(300);
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const outside = walk(o), withContent = outside.filter((f) => fs.statSync(f).size > 0);
  const log = fs.existsSync(lg) ? fs.readFileSync(lg, 'utf8') : '';
  console.log(JSON.stringify({ pin: mode, writes: N, succeeded: res.ok, refused: res.refused, unexpectedErrors: res.other.length, attackerSwapsThatWentThrough: (log.match(/S/g) || []).length, attackerRefusedByOS: (log.match(/B/g) || []).length, filesOutsideWorkspace: outside.length, filesOutsideWithContent: withContent.length, leakedContentSample: withContent.slice(0, 2).map((f) => fs.readFileSync(f, 'utf8').slice(0, 40)) }));
  try { if (fs.lstatSync(path.join(w, 'proj')).isSymbolicLink()) fs.rmdirSync(path.join(w, 'proj')); } catch (_) { /* */ }
  for (const d of [w, o]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } }
})();

const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pin1-'));
const A = path.join(base, 'A'), B = path.join(A, 'B'), C = path.join(B, 'C');
fs.mkdirSync(C, { recursive: true });
const tryit = (name, fn) => { try { fn(); console.log(name, '=> allowed'); } catch (e) { console.log(name, '=> blocked', e.code); } };
// control: nothing open
tryit('control: rename C->C0 (no handle)', () => fs.renameSync(C, C + '0'));
fs.renameSync(C + '0', C);
const fd = fs.openSync(path.join(C, 'pin.tmp'), 'wx');
tryit('rename C (holds handle in C)', () => fs.renameSync(C, C + '2'));
tryit('rename B (handle two levels down)', () => fs.renameSync(B, B + '2'));
tryit('rename A (handle three levels down)', () => fs.renameSync(A, A + '2'));
tryit('rmdir C (not empty)', () => fs.rmdirSync(C));
tryit('rm -r C with force', () => fs.rmSync(C, { recursive: true, force: true }));
console.log('state after attempts, C exists:', fs.existsSync(C), 'pin exists:', fs.existsSync(path.join(C, 'pin.tmp')));
// from another process
fs.mkdirSync(C, { recursive: true });
const r = cp.spawnSync(process.execPath, ['-e', `const fs=require('fs');for(const [n,f] of [['rename C',()=>fs.renameSync(${JSON.stringify(C)},${JSON.stringify(C + '3')})],['rename B',()=>fs.renameSync(${JSON.stringify(B)},${JSON.stringify(B + '3')})],['rename A',()=>fs.renameSync(${JSON.stringify(A)},${JSON.stringify(A + '3')})]]){try{f();console.log('other process',n,'allowed')}catch(e){console.log('other process',n,'blocked',e.code)}}`], { encoding: 'utf8' });
console.log(r.stdout.trim(), r.stderr.trim());
fs.closeSync(fd);
tryit('after close: rename C', () => fs.renameSync(C, C + '4'));
try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) {}

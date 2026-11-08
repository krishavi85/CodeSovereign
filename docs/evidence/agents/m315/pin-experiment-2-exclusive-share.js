const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pin2-'));
const outside = path.join(base, 'OUTSIDE'); fs.mkdirSync(outside);
const A = path.join(base, 'A'), B = path.join(A, 'B'), C = path.join(B, 'C');
fs.mkdirSync(C, { recursive: true });
const EXLOCK = 0x10000000;
const flags = fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | EXLOCK;
const pin = path.join(C, '.pin');
const fd = fs.openSync(pin, flags, 0o600);
console.log('pin opened, fd', fd);
try { fs.openSync(pin, 'r'); console.log('second open of the pin in the same process: allowed (share not exclusive)'); } catch (e) { console.log('second open of the pin: blocked', e.code); }
const other = (label, code) => { const r = cp.spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' }); console.log(label, '=>', (r.stdout + r.stderr).trim().replace(/\n/g, ' | ')); };
const q = JSON.stringify;
other('other process: rename C, B, A', `const fs=require('fs');for(const [n,a,b] of [['C',${q(C)},${q(C+'x')}],['B',${q(B)},${q(B+'x')}],['A',${q(A)},${q(A+'x')}]]){try{fs.renameSync(a,b);console.log(n,'ALLOWED')}catch(e){console.log(n,'blocked',e.code)}}`);
other('other process: rm -rf C', `const fs=require('fs');try{fs.rmSync(${q(C)},{recursive:true,force:true});console.log('ALLOWED, C exists:',fs.existsSync(${q(C)}))}catch(e){console.log('blocked',e.code)}`);
other('other process: rm -rf A (whole chain)', `const fs=require('fs');try{fs.rmSync(${q(A)},{recursive:true,force:true});console.log('ALLOWED, A exists:',fs.existsSync(${q(A)}))}catch(e){console.log('blocked',e.code)}`);
other('other process: delete the pin', `const fs=require('fs');try{fs.unlinkSync(${q(pin)});console.log('ALLOWED')}catch(e){console.log('blocked',e.code)}`);
other('other process: swap C for a junction (rename away, then junction)', `const fs=require('fs');try{fs.renameSync(${q(C)},${q(C+'y')});fs.symlinkSync(${q(outside)},${q(C)},'junction');console.log('SWAPPED')}catch(e){console.log('blocked',e.code)}`);
other('other process: replace C by delete+junction via cmd rmdir /s', `const cp=require('child_process');const r=cp.spawnSync('cmd',['/c','rmdir /s /q '+${q(C)}],{encoding:'utf8'});console.log('rmdir exit',r.status,(r.stderr||'').trim().slice(0,100));console.log('C still real dir:',require('fs').existsSync(${q(pin)}))`);
// our own work continues normally
const tmp = path.join(C, 'x.tmp'); fs.writeFileSync(tmp, 'data'); fs.linkSync(tmp, path.join(C, 'target.txt')); fs.unlinkSync(tmp);
console.log('writing and hard-linking in the pinned folder works:', fs.readFileSync(path.join(C, 'target.txt'), 'utf8'));
console.log('realpath of the pin is where we expect:', fs.realpathSync.native(pin).toLowerCase() === pin.toLowerCase());
fs.closeSync(fd); fs.unlinkSync(pin);
other('after release: rename C', `const fs=require('fs');try{fs.renameSync(${q(C)},${q(C+'z')});console.log('ALLOWED')}catch(e){console.log('blocked',e.code)}`);
try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) {}

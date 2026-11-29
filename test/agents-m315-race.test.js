'use strict';
/* M3.15 priority 3: race-resistant file operations on Windows. A write pins its target folder with an exclusive-share file; while the pin is held the operating system refuses to rename,
 * delete or replace that folder or any folder above it. This test attacks it from a second process. Scope: the Windows sharing rule on the development machine (NTFS). It does not
 * test other file systems (ReFS, FAT, network shares), and it is not an operating-system isolation claim: it narrows one race inside one trusted process pair. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const ops = require('../agents/sovereignmind/broker/fileops');
const { createBrokerClient } = require('../agents/sovereignmind/broker/client');

const tmp = (p) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const busy = (ms) => { const e = Date.now() + ms; while (Date.now() < e) { /* hold the window open, as a slow disk would */ } };
const list = (d) => { const out = []; const walk = (x) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const f = path.join(x, e.name); if (e.isDirectory()) walk(f); else out.push(f); } }; walk(d); return out; };

module.exports = async function (t) {
  const cleanup = [];
  const mk = (p) => { const d = tmp(p); cleanup.push(d); return d; };
  const win = process.platform === 'win32';
  try {
    const canJunction = (() => { const a = mk('m315x-probe-'), b = mk('m315x-probe-t-'); try { fs.symlinkSync(b, path.join(a, 'j'), 'junction'); return true; } catch (_) { return false; } })();
    const mkws = () => { const w = mk('m315x-ws-'), o = mk('m315x-out-'); fs.mkdirSync(path.join(w, 'proj')); return { w, o, ws: fwd(w), base: { workspace: fwd(w), maxBytes: 4096, extensions: ['.txt'] } }; };

    /* ---------- the normal path ---------- */
    {
      const { w, ws, base } = mkws();
      const r = ops.safeWrite(Object.assign({ path: 'proj/a.txt', content: 'hello', mode: 'create' }, base));
      t.ok('normal: the write reports whether the folder was pinned (true on Windows)', r.pinned === win && fs.readFileSync(path.join(w, 'proj', 'a.txt'), 'utf8') === 'hello');
      t.ok('normal: nothing is left behind in the folder (no pin, no temp file)', fs.readdirSync(path.join(w, 'proj')).join() === 'a.txt');
      t.ok('normal: the pin is released after the write, so the folder can be renamed again', (() => { try { fs.renameSync(path.join(w, 'proj'), path.join(w, 'proj2')); fs.renameSync(path.join(w, 'proj2'), path.join(w, 'proj')); return true; } catch (_) { return false; } })());
      let e1 = null; try { ops.safeWrite(Object.assign({ path: 'proj/a.txt', content: 'again', mode: 'create' }, base)); } catch (e) { e1 = e; }
      t.ok('failure: a write that fails (file exists) releases its pin too', !!e1 && e1.code === 'EXISTS' && fs.readdirSync(path.join(w, 'proj')).join() === 'a.txt' && (() => { try { fs.renameSync(path.join(w, 'proj'), path.join(w, 'proj3')); fs.renameSync(path.join(w, 'proj3'), path.join(w, 'proj')); return true; } catch (_) { return false; } })());
      void ws;
    }

    if (!win) { t.ok('this platform has no folder pin: the pin tests below apply to Windows only and were not run', true); return; }

    /* ---------- the swap hook cannot move the folder or any folder above it ---------- */
    {
      const w = mk('m315x-chain-'); fs.mkdirSync(path.join(w, 'a', 'b', 'c'), { recursive: true });
      const res = {};
      ops.safeWrite({ workspace: fwd(w), path: 'a/b/c/x.txt', content: 'deep', mode: 'create', maxBytes: 4096, extensions: ['.txt'], hooks: { beforeCommit: () => {
        for (const [n, from] of [['c', 'a/b/c'], ['b', 'a/b'], ['a', 'a']]) { try { fs.renameSync(path.join(w, from), path.join(w, from + '_x')); res[n] = 'MOVED'; } catch (e) { res[n] = e.code; } }
      } } });
      t.ok('chain: while the write is in progress the target folder and BOTH ancestors refuse to be renamed', res.c === 'EPERM' && res.b === 'EPERM' && res.a === 'EPERM');
      t.ok('chain: the write finished in the real, unmoved folder', fs.readFileSync(path.join(w, 'a', 'b', 'c', 'x.txt'), 'utf8') === 'deep');
      // a recursive delete of the folder from inside the window: the folder (held by the pin) survives. The attacker CAN remove the write's own temp file (it is a normal file), which fails that one write
      // with a clear code; it cannot redirect the write anywhere.
      let del = null, err = null;
      try { ops.safeWrite({ workspace: fwd(w), path: 'a/b/c/y.txt', content: 'deep2', mode: 'create', maxBytes: 4096, extensions: ['.txt'], hooks: { beforeCommit: () => { try { fs.rmSync(path.join(w, 'a', 'b', 'c'), { recursive: true, force: true }); } catch (e) { del = e.code; } } } }); } catch (e) { err = e; }
      t.ok('chain: a recursive delete of the folder does not remove it; the write either completes or fails with TEMP_LOST, and nothing is written elsewhere', fs.existsSync(path.join(w, 'a', 'b', 'c')) && (err === null ? fs.readFileSync(path.join(w, 'a', 'b', 'c', 'y.txt'), 'utf8') === 'deep2' : err.code === 'TEMP_LOST') && !fs.existsSync(path.join(w, 'y.txt')) && del !== 'never');
    }

    /* ---------- a swap that happens BEFORE the pin is placed is detected; only an empty marker could ever land outside ---------- */
    if (canJunction) {
      const { w, o, base } = mkws();
      let err = null;
      try { ops.safeWrite(Object.assign({ path: 'proj/s.txt', content: 'MUST-NOT-LEAVE', mode: 'create', hooks: { beforePin: () => { fs.renameSync(path.join(w, 'proj'), path.join(w, 'proj-moved')); fs.symlinkSync(o, path.join(w, 'proj'), 'junction'); } } }, base)); } catch (e) { err = e; }
      t.ok('before the pin: the swap is detected, the write is refused at the pin stage', !!err && err.code === 'PATH_DENIED' && err.stage === 'pin');
      t.ok('before the pin: nothing was written outside the workspace (the empty pin file was removed again) and the content exists nowhere', list(o).length === 0 && list(w).every((f) => { try { return !/MUST-NOT-LEAVE/.test(fs.readFileSync(f, 'utf8')); } catch (_) { return true; } }));
    } else t.ok('before the pin: junction creation is not permitted in this environment (case not exercised)', true);

    /* ---------- the old window, made deterministic: a swap between the last folder check and the creation of the temp file ---------- */
    if (canJunction) {
      const run = (pin) => {
        const { w, o, base } = mkws(); const seen = { blocked: null, outsideDuringWrite: null };
        let err = null;
        try {
          ops.safeWrite(Object.assign({ path: 'proj/s.txt', content: 'MUST-NOT-LEAVE', mode: 'create', pin, hooks: {
            beforeTemp: () => { try { fs.renameSync(path.join(w, 'proj'), path.join(w, 'proj-moved')); fs.symlinkSync(o, path.join(w, 'proj'), 'junction'); } catch (e) { seen.blocked = e.code; } },
            beforeCommit: () => { seen.outsideDuringWrite = list(o).some((f) => { try { return /MUST-NOT-LEAVE/.test(fs.readFileSync(f, 'utf8')); } catch (_) { return false; } }); }
          } }, base));
        } catch (e) { err = e; }
        const after = list(o).length;
        return { seen, err, after, w, o };
      };
      const off = run('off');
      t.ok('baseline (no pin, the M3.14 behaviour): the swap goes through and the approved CONTENT is written outside the workspace for a moment, then removed (finding C-F2 reproduced)', off.seen.blocked === null && off.seen.outsideDuringWrite === true && !!off.err);
      const on = run(undefined);
      t.ok('with the pin: the same swap is refused by the operating system; the content is never written outside, and the write completes in the real folder', on.seen.blocked === 'EPERM' && on.seen.outsideDuringWrite === false && on.after === 0 && !on.err && fs.readFileSync(path.join(on.w, 'proj', 's.txt'), 'utf8') === 'MUST-NOT-LEAVE');
    } else t.ok('old window: junction creation is not permitted in this environment (case not exercised)', true);

    /* ---------- fail closed: if the pin cannot be taken, nothing is written ---------- */
    {
      const { w, base } = mkws();
      const realOpen = fs.openSync; let hit = 0;
      fs.openSync = function (p, flags, ...rest) { if (typeof flags === 'number' && (flags & 0x10000000)) { hit++; throw Object.assign(new Error('simulated'), { code: 'EACCES' }); } return realOpen.call(fs, p, flags, ...rest); };
      let err = null; try { ops.safeWrite(Object.assign({ path: 'proj/p.txt', content: 'x', mode: 'create' }, base)); } catch (e) { err = e; } finally { fs.openSync = realOpen; }
      t.ok('fail closed: a pin that cannot be taken refuses the write; no temp file, no target', hit === 1 && !!err && err.code === 'PIN_FAILED' && fs.readdirSync(path.join(w, 'proj')).length === 0);
    }

    /* ---------- the attacker: a second process swapping the folder for a junction in a loop while many writes run ---------- */
    if (canJunction) {
      const { w, o, base } = mkws();
      const logFile = path.join(mk('m315x-log-'), 'attack.log');
      const attacker = path.join(mk('m315x-att-'), 'attacker.js');
      fs.writeFileSync(attacker, [
        "const fs=require('fs'),path=require('path');",
        "const [w,o,log]=process.argv.slice(2);const p=path.join(w,'proj'),px=path.join(w,'projx');",
        "const nap=(ms)=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);",
        "let ok=0,blocked=0;",
        "for(;;){",
        "  try{fs.renameSync(p,px);try{fs.symlinkSync(o,p,'junction');ok++;fs.appendFileSync(log,'S');}catch(e){try{fs.renameSync(px,p);}catch(_){}}}catch(e){blocked++;fs.appendFileSync(log,'B');}",
        "  nap(1);",
        "  try{const st=fs.lstatSync(p);if(st.isSymbolicLink()){fs.rmdirSync(p);}}catch(_){}",
        "  try{if(!fs.existsSync(p)&&fs.existsSync(px))fs.renameSync(px,p);}catch(_){}",
        "  nap(1);",
        "}"
      ].join('\n'));
      const child = cp.spawn(process.execPath, [attacker, w, o, logFile], { stdio: 'ignore' });
      await sleep(300);
      const outcomes = { ok: 0, denied: 0, other: [] }; const wrote = [];
      for (let i = 0; i < 120; i++) {
        const name = 'f' + i + '.txt', content = 'content-' + i + '-' + 'z'.repeat(20);
        try { const r = ops.safeWrite(Object.assign({ path: 'proj/' + name, content, mode: 'create', hooks: { beforeCommit: () => busy(4) } }, base)); outcomes.ok++; wrote.push({ name, content, path: r.path }); }
        catch (e) { if (e.code === 'PATH_DENIED' || e.code === 'PIN_FAILED' || e.code === 'ENOENT' || e.code === 'NOT_FOUND') outcomes.denied++; else outcomes.other.push(e.code + ':' + e.message.slice(0, 80)); }
        if (i % 10 === 0) await sleep(2);
      }
      child.kill(); await sleep(300);
      // put the folder back whatever state the killed attacker left it in
      try { const st = fs.lstatSync(path.join(w, 'proj')); if (st.isSymbolicLink()) fs.rmdirSync(path.join(w, 'proj')); } catch (_) { /* absent */ }
      try { if (!fs.existsSync(path.join(w, 'proj')) && fs.existsSync(path.join(w, 'projx'))) fs.renameSync(path.join(w, 'projx'), path.join(w, 'proj')); } catch (_) { /* */ }
      const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
      const swaps = (log.match(/S/g) || []).length, refused = (log.match(/B/g) || []).length;
      const outside = list(o);
      const leakedWithContent = outside.filter((f) => { try { return fs.statSync(f).size > 0; } catch (_) { return false; } });
      console.log('  attack run: ' + outcomes.ok + ' writes succeeded, ' + outcomes.denied + ' refused, attacker swaps that went through ' + swaps + ', attacker renames refused by the OS ' + refused + ', empty files seen outside ' + (outside.length - leakedWithContent.length));
      t.ok('attack: the attacker really was running (it made swap attempts)', swaps + refused > 0);
      t.ok('attack: NOT ONE write put content outside the workspace', leakedWithContent.length === 0 && outside.every((f) => { try { return fs.statSync(f).size === 0; } catch (_) { return true; } }));
      // The killed attacker can leave the REAL folder renamed to projx (with a fresh empty proj beside it); reproduced under CPU load, where all missing files were found in projx and none outside. The content check therefore looks in whichever of the two holds the real folder.
      t.ok('attack: every write that reported success exists at the real path with exactly its content', wrote.every((x) => ['proj', 'projx'].some((d) => { try { return fs.readFileSync(path.join(w, d, x.name), 'utf8') === x.content; } catch (_) { return false; } })));
      t.ok('attack: the only failures were refusals (path denied or pin), never a wrong-place success or an unexpected error', outcomes.other.length === 0);
      t.ok('attack: writes did succeed while the attacker ran (the pin makes progress possible, it does not just refuse everything)', outcomes.ok > 0);
      t.ok('attack: no non-empty temp or pin file is left in the real folder', (() => { try { return fs.readdirSync(path.join(w, 'proj')).filter((n) => /\.tmp$/.test(n)).every((n) => fs.statSync(path.join(w, 'proj', n)).size === 0); } catch (_) { return true; } })());
    } else t.ok('attack: junction creation is not permitted in this environment (case not exercised)', true);

    /* ---------- through the real broker process, with the swap attempted from outside it mid-write ---------- */
    {
      const w = mk('m315x-brk-'); fs.mkdirSync(path.join(w, 'proj'));
      const bk = createBrokerClient({ workspace: fwd(w), maxBytes: 4096, extensions: ['.txt'], testDelay: { mode: 'busy', ms: 1500 }, exposeTestApi: true });
      try {
        await bk.start();
        const p = bk.write({ op: 'create', path: 'proj/b.txt', content: 'via broker', opHash: 'h', bindingHash: 'b', approvalRef: 'r' });
        await sleep(600);
        let outcome = 'MOVED'; try { fs.renameSync(path.join(w, 'proj'), path.join(w, 'proj-x')); } catch (e) { outcome = e.code; }
        let rmdir = 'REMOVED'; try { fs.rmdirSync(path.join(w, 'proj')); } catch (e) { rmdir = e.code; }
        const r = await p;
        t.ok('broker process: while the confined broker is mid-write the folder cannot be renamed or removed by another process', outcome === 'EPERM' && rmdir !== 'REMOVED' && fs.existsSync(path.join(w, 'proj')));
        t.ok('broker process: the write completes in the real folder and says it was pinned', r.ok === true && r.pinned === true && fs.readFileSync(path.join(w, 'proj', 'b.txt'), 'utf8') === 'via broker');
      } finally { await bk.stop(); }
    }
  } finally { cleanup.forEach(rm); }
};

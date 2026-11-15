#!/usr/bin/env node
'use strict';
/* A2 live acceptance (Windows x64). Uses the REAL pinned manifest in a THROWAWAY root (never your real toolchain folder):
 *   1. network path: for each pinned URL, start the real download (TLS, real redirect chain, host allowlist, announced size = pinned size) and ABORT after the first
 *      chunk, so only a few hundred KB are fetched;
 *   2. pipeline: the already-downloaded, hash-verified A0 archives are copied into the throwaway root's download cache (the downloader reuses a file whose size
 *      and SHA-256 match, so nothing big is fetched again) and install() runs for all three with the real extractor, the real doctor and a scripted confirmation;
 *   3. the real sdkmanager is started once (`--version`: no network) and the SDK licence text is READ (`--licenses` answered "n": reads, accepts nothing; this asks
 *      Google's repository for its licence text);
 *   4. remove() deletes the throwaway root again.
 * The scripted confirmation is this script, not a person: it never accepts a licence and never installs SDK packages.
 *   node scripts/android/provision-live.js [<A0 downloads folder>] [<out.json>] */
const fs = require('fs'), os = require('os'), path = require('path');
const root = path.join(__dirname, '..', '..');
const { createProvisioner } = require(path.join(root, 'electron', 'lib', 'android-provision'));
const { download } = require(path.join(root, 'electron', 'lib', 'android-provision', 'download'));
const { createSdkRunner } = require(path.join(root, 'electron', 'lib', 'android-provision', 'sdk-runner'));
const M = require(path.join(root, 'electron', 'lib', 'android-provision', 'manifest'));

const dl = process.argv[2] || path.join(process.env.LOCALAPPDATA || '', 'CodeSovereign', 'toolchains', '_downloads');
const outFile = process.argv[3] || null;
const out = { checks: [] }; const check = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && !pass ? '  ' + JSON.stringify(detail).slice(0, 300) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const man = M.defaultManifest();
  if (!man) { console.log('SKIP: the pinned archives are Windows x64 builds'); return; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2-live-')); const R = path.join(tmp, 'android');
  try {
    // 1. the real network path, aborted early
    for (const id of man.order) {
      const a = man.archives[id]; let res = null;
      for (let attempt = 0; attempt < 3 && !(res && res.ok); attempt++) {
        const ac = new AbortController(); let got = 0;
        try { await download(a, { dest: path.join(tmp, 'probe-' + id + '.zip'), signal: ac.signal, onProgress: (n) => { got = n; ac.abort(); } }); res = { ok: false, code: 'COMPLETED?' }; }
        catch (e) { res = { ok: e.code === 'ABORTED' && got > 0, code: e.code, got, msg: String(e.message).slice(0, 80) }; if (!res.ok) await sleep(3000); }
      }
      check('network: ' + id + ' - TLS, redirects (' + a.host + (a.redirectHosts.length ? ' -> ' + a.redirectHosts.filter((h) => h !== a.host).join(' / ') : '') + '), announced size equals the pinned ' + a.bytes + ' B, first chunk received, then aborted', res.ok, res);
      check('network: ' + id + ' - an aborted download leaves no partial or final file', !fs.existsSync(path.join(tmp, 'probe-' + id + '.zip')) && !fs.existsSync(path.join(tmp, 'probe-' + id + '.zip.part')));
    }
    // 2. the pipeline from the verified archives
    const audit = []; let asked = 0;
    const confirm = async (q) => { asked++; return { granted: true, evidence: { outcome: 'approved', dialogId: 'script' } }; };   // a script, not a person
    const p = createProvisioner({ root: R, manifest: man, confirm, audit: (a, d) => audit.push(a + ' ' + JSON.stringify(d)), sleep });
    const cache = {}; for (const id of man.order) { const a = man.archives[id]; const f = path.basename(new URL(a.url).pathname); const src = path.join(dl, id === 'cmdline-tools' ? 'cmdline' : id === 'jdk' ? 'jdk' : 'gradle', f); cache[id] = src; }
    const have = man.order.every((id) => fs.existsSync(cache[id]));
    check('prerequisite: the three verified A0 archives are on disk', have, cache);
    if (have) {
      for (const id of man.order) { const a = man.archives[id]; const dest = path.join(R, '_downloads', id, path.basename(new URL(a.url).pathname)); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(cache[id], dest); }
      const pl0 = p.plan();
      check('plan: three items missing, each with its exact URL/size/hash', pl0.items.length === 3 && pl0.items.every((i) => i.state === 'missing' && i.cachedDownload));
      const t0 = Date.now(); const results = {};
      for (const id of man.order) { const r = await p.install(id); results[id] = r.status; check('install ' + id + ' with the real extractor from the hash-verified archive', r.status === 'installed' && r.reusedDownload === true, r); }
      check('plan: after the three installs the JDK, tools and Gradle are present (the SDK packages and licence are not)', p.plan().items.every((i) => i.state === 'present') && p.plan().licence.accepted === false && p.plan().packages.state === 'missing', p.plan().blockers);
      check('the real doctor agrees: JDK 17, Gradle 8.13 and the command-line tools found in the owned folder', (() => { const d = require(path.join(root, 'electron', 'lib', 'android-doctor')).diagnose({ root: R, env: {} }); const g = (id) => d.items.find((i) => i.id === id).ok; return g('jdk') && g('gradle') && g('cmdline-tools') && !g('license') && d.blockers.includes('ANDROID_LICENSE_NOT_ACCEPTED'); })());
      check('install of all three took ' + Math.round((Date.now() - t0) / 1000) + ' s and asked exactly 3 times', asked === 3, { asked });
      // 3. the real sdkmanager
      const sdk = createSdkRunner({ root: R, packages: man.packages });
      const v = await sdk.run(['--version'], { timeoutMs: 120000 });
      check('real sdkmanager (java.exe started directly, no shell): --version answers', v.code === 0 && /^\d+\.\d+/.test(String(v.stdout).trim()), { code: v.code, out: String(v.stdout).slice(0, 60), err: String(v.stderr).slice(0, 100) });
      const lp = await p.licencePrepare();
      check('licence: the REAL licence text is read (every prompt answered "n"): it is the Android SDK License Agreement, its SHA-256 is returned, NOTHING is accepted, no licence file exists and no SDK package was installed', lp.status === 'prepared' && lp.licences.join() === 'android-sdk-license' && /^License android-sdk-license:/.test(lp.text) && /This is the Android Software Development Kit License Agreement/.test(lp.text) && lp.text.length > 5000 && !/Loading package|Computing updates|\[=+/.test(lp.text) && /^[0-9a-f]{64}$/.test(lp.sha256) && !fs.existsSync(path.join(R, 'sdk', 'licenses', 'android-sdk-license')) && !fs.existsSync(path.join(R, 'sdk', 'platform-tools')) && !fs.existsSync(path.join(R, 'sdk', 'platforms')), { status: lp.status, code: lp.code, len: lp.text && lp.text.length, sha: lp.sha256 && lp.sha256.slice(0, 16) });
      const lp2 = await p.licencePrepare();
      check('licence: reading it twice gives the byte-identical text (the same SHA-256), which is what acceptance later requires', lp2.status === 'prepared' && lp2.sha256 === lp.sha256, { a: lp.sha256 && lp.sha256.slice(0, 16), b: lp2.sha256 && lp2.sha256.slice(0, 16) });
      check('nothing from the archives was run apart from the sdkmanager calls above, and no system setting was touched (audit lists only toolchain.* events)', audit.every((l) => /^toolchain\./.test(l)), audit.map((l) => l.split(' ')[0]));
      // 4. remove
      const rm = await p.remove();
      check('remove: the throwaway toolchain folder is deleted again (reversible)', rm.status === 'removed' && !fs.existsSync(R), rm);
    }
    // read-only look at the real owned folder (no changes)
    const real = createProvisioner({ root: path.join(process.env.LOCALAPPDATA || '', 'CodeSovereign', 'toolchains', 'android'), manifest: man, confirm: async () => ({ granted: false }) });
    const rp = real.plan(); out.realFolder = { ready: rp.ready, blockers: rp.blockers, managed: rp.managed, states: rp.items.map((i) => i.id + ':' + i.state) };
    console.log('real folder (read-only):', JSON.stringify(out.realFolder));
  } catch (e) { out.error = String(e && e.stack || e); console.log('ERROR', out.error); }
  finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* */ } }
})().finally(() => { out.pass = out.checks.length > 0 && out.checks.every((c) => c.pass) && !out.error; if (outFile) fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); console.log(out.pass ? 'ALL PASS (' + out.checks.length + ')' : 'FAILED'); process.exit(out.pass ? 0 : 1); });

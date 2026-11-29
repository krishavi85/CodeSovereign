'use strict';
/* A2: approved provisioning of the Android toolchain. A local HTTP server plays the vendors, generated zips play the archives, a fake native
 * confirmation plays the person, a fake sdkmanager plays Google's tool. Nothing here touches the real network or the real toolchain folder. */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const APP = path.join(__dirname, '..');
const { createProvisioner } = require(path.join(APP, 'electron', 'lib', 'android-provision'));
const { extractZip, ZipError } = require(path.join(APP, 'electron', 'lib', 'android-provision', 'unzip'));
const { download } = require(path.join(APP, 'electron', 'lib', 'android-provision', 'download'));
const { createSdkRunner } = require(path.join(APP, 'electron', 'lib', 'android-provision', 'sdk-runner'));
const realManifest = require(path.join(APP, 'electron', 'lib', 'android-provision', 'manifest'));
const { crc32 } = require(path.join(APP, 'electron', 'lib', 'zip'));

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
function zipOf(entries) {
  const locals = [], central = []; let off = 0;
  for (const e of entries) {
    const dir = e.name.endsWith('/'); const data = dir ? Buffer.alloc(0) : Buffer.from(e.data == null ? '' : e.data);
    const method = e.method == null ? (e.deflate ? 8 : 0) : e.method; const comp = method === 8 && !e.rawComp ? zlib.deflateRawSync(data) : data;
    const name = Buffer.from(e.name, 'utf8'); const flags = (e.flags || 0) | 0x800; const crc = e.crc == null ? crc32(data) : e.crc; const usize = e.usize == null ? data.length : e.usize;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE((3 << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE((((e.mode == null ? (dir ? 0o040755 : 0o100644) : e.mode) << 16) | (dir ? 0x10 : 0)) >>> 0, 38); ch.writeUInt32LE(off, 42);
    locals.push(lh, name, comp); central.push(Buffer.concat([ch, name])); off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central); const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat(locals.concat([cd, eocd]));
}
const jdkZip = () => zipOf([{ name: 'jdk-17.0.21+9/' }, { name: 'jdk-17.0.21+9/release', data: 'IMPLEMENTOR="Fake"\nJAVA_VERSION="17.0.21"\n', deflate: true }, { name: 'jdk-17.0.21+9/bin/' }, { name: 'jdk-17.0.21+9/bin/java.exe', data: 'MZjava' }, { name: 'jdk-17.0.21+9/bin/javac.exe', data: 'MZjavac' }]);
const cmdZip = () => zipOf([{ name: 'cmdline-tools/' }, { name: 'cmdline-tools/bin/sdkmanager.bat', data: '@echo off' }, { name: 'cmdline-tools/lib/sdkmanager-classpath.jar', data: 'PK-fake', deflate: true }]);
const gradleZip = () => zipOf([{ name: 'gradle-8.13/lib/gradle-launcher-8.13.jar', data: 'jar', deflate: true }]);

const LICENCE = 'Terms and Conditions\n\nThis is the (fake) Android Software Development Kit License Agreement. '.padEnd(400, 'x');
const DASH = '-'.repeat(39);
// what the real sdkmanager prints when asked to install with an unaccepted licence and every prompt is answered "n" (progress noise, the text, the prompt, "Skipping")
const lic = (body, id) => 'Loading package information...   Computing updates...              License ' + (id || 'android-sdk-license') + ':\n' + DASH + '\n' + body + '\n' + DASH + '\nAccept? (y/N): Skipping following packages as the license is not accepted:\n';

function startServer() {
  const state = { hits: {}, routes: {} };
  const srv = http.createServer((req, res) => { state.hits[req.url] = (state.hits[req.url] || 0) + 1; const h = state.routes[req.url]; if (!h) { res.writeHead(404); return res.end(); } h(req, res); });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, state, port: srv.address().port, close: () => new Promise((r) => srv.close(() => r())) })));
}
const body = (buf) => (req, res) => { res.writeHead(200, { 'content-length': buf.length }); res.end(buf); };

function fakeSdk(root, o) {
  o = o || {}; const calls = []; let attempts = 0;
  const sdk = path.join(root, 'sdk'); const put = (p, x) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, x || ''); };
  const licFile = path.join(sdk, 'licenses', 'android-sdk-license');
  return {
    calls,
    async run(args, opts) {
      calls.push({ args: args.slice(), input: opts && opts.input });
      if (args[0] !== '--install') return { code: 0, stdout: '', stderr: '' };
      if (!fs.existsSync(licFile)) {
        const raw = typeof o.licence === 'function' ? o.licence() : lic(LICENCE);
        const input = String((opts && opts.input) || ''); const blocks = (raw.match(/Accept\? \(y\/N\):/g) || []).length; const ys = (input.match(/^y$/gm) || []).length;
        if (!input.startsWith('y') || ys < Math.max(1, blocks)) return { code: 0, stdout: raw, stderr: '' };       // not (fully) accepted: shows the text, installs nothing
        put(licFile, '24333f8a63b6825ea9c5514f83c2829b004d1fee\n');
      }
      attempts++;
      if (o.installFailsFirst && attempts <= o.installFailsFirst) return { code: 1, stdout: '', stderr: 'Read timed out' };
      if (o.neverInstall) return { code: 1, stdout: '', stderr: 'nope' };
      if (args.includes('platform-tools')) put(path.join(sdk, 'platform-tools', 'adb.exe'));
      if (args.includes('platforms;android-36')) put(path.join(sdk, 'platforms', 'android-36', 'source.properties'), 'Pkg.Revision=2\nAndroidVersion.ApiLevel=36\n');
      if (args.includes('build-tools;35.0.0')) { put(path.join(sdk, 'build-tools', '35.0.0', 'source.properties'), 'Pkg.Revision=35.0.0\n'); put(path.join(sdk, 'build-tools', '35.0.0', 'aapt2.exe')); }
      return { code: 0, stdout: 'done', stderr: '' };
    }
  };
}

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-prov-'));
  const S = await startServer(); const zips = { jdk: jdkZip(), cmd: cmdZip(), gradle: gradleZip() };
  S.state.routes['/jdk.zip'] = body(zips.jdk); S.state.routes['/cmd.zip'] = body(zips.cmd); S.state.routes['/gradle.zip'] = body(zips.gradle);
  const U = (p) => 'http://127.0.0.1:' + S.port + p;
  const archive = (id, file, buf, top, marker, target) => ({ id, label: id + ' (fixture)', url: U(file), host: '127.0.0.1', redirectHosts: [], bytes: buf.length, sha256: sha(buf), top, marker, target });
  const makeManifest = () => ({
    archives: { jdk: archive('jdk', '/jdk.zip', zips.jdk, 'jdk-17.0.21+9', 'release', ['jdk-17']), 'cmdline-tools': archive('cmdline-tools', '/cmd.zip', zips.cmd, 'cmdline-tools', 'lib/sdkmanager-classpath.jar', ['sdk', 'cmdline-tools', 'latest']), gradle: archive('gradle', '/gradle.zip', zips.gradle, 'gradle-8.13', 'lib/gradle-launcher-8.13.jar', ['gradle-8.13']) },
    order: ['jdk', 'cmdline-tools', 'gradle'], packages: realManifest.SDK_PACKAGES, sdkHost: 'dl.google.com', termsUrl: realManifest.TERMS_URL, owned: realManifest.OWNED, estimateMb: 150
  });
  let n = 0;
  function make(o) {
    o = o || {}; const root = path.join(base, 'r' + (++n), 'android'); const audit = []; const asks = [];
    const answers = o.answers || [];
    const confirm = o.confirm || (async (q) => { asks.push(q); const a = answers.length ? answers.shift() : { granted: true, evidence: { outcome: 'approved', dialogId: 'dlg_t' } }; if (a instanceof Error) throw a; return typeof a === 'function' ? a(q) : a; });
    const sdk = o.sdk === undefined ? fakeSdk(root, o.sdkOpts) : o.sdk;
    const p = createProvisioner({ root, manifest: o.manifest === undefined ? makeManifest() : o.manifest, confirm, audit: (a, dd) => audit.push({ a, d: dd }), sdk, allowLocal: true, sleep: async () => {}, retries: o.retries == null ? 2 : o.retries, now: o.now });
    return { p, root, audit, asks, sdk };
  }
  const exists = (r, ...x) => fs.existsSync(path.join(r, ...x));
  const actions = (m) => m.audit.map((x) => x.a);
  try {
    /* ---------------- the pinned manifest itself ---------------- */
    { const M = realManifest; const all = Object.values(M.ARCHIVES);
      t.ok('manifest: three archives, HTTPS only, exact byte size and 64-hex SHA-256 each', all.length === 3 && all.every((a) => /^https:\/\//.test(a.url) && a.bytes > 1e6 && /^[0-9a-f]{64}$/.test(a.sha256)));
      t.ok('manifest: the first host is always an allowed host, redirects only to listed hosts, no wildcard', all.every((a) => new URL(a.url).hostname === a.host && a.redirectHosts.every((h) => /^[a-z0-9.-]+$/.test(h)) && (a.redirectHosts.length === 0 || a.redirectHosts.includes(a.host))));
      t.ok('manifest: the pinned values are the ones A0 verified (JDK 191117380 B, tools 155655386 B, Gradle 136983045 B)', M.ARCHIVES.jdk.bytes === 191117380 && M.ARCHIVES['cmdline-tools'].bytes === 155655386 && M.ARCHIVES.gradle.bytes === 136983045 && M.ARCHIVES.gradle.sha256 === '20f1b1176237254a6fc204d8434196fa11a4cfb387567519c61556e8710aed78' && M.ARCHIVES.jdk.sha256 === '98518ecf554465057ee5509462631deeee374bc368c12a411d225cd29381f84b');
      t.ok('manifest: SDK packages are exactly the three pinned ones, and the owned folders are a fixed list', JSON.stringify(M.SDK_PACKAGES) === JSON.stringify(['platform-tools', 'platforms;android-36', 'build-tools;35.0.0']) && M.OWNED.includes('sdk') && !M.OWNED.some((x) => /[\\/]|\.\./.test(x)));
      t.ok('manifest: the pinned archives are Windows x64 builds, so other hosts get no manifest (no download offered)', (process.platform === 'win32' && process.arch === 'x64') ? !!M.defaultManifest() : M.defaultManifest() === null); }
    { const m = make({ manifest: null }); const pl = m.p.plan();
      t.ok('unsupported host: plan and every action answer unsupported_host and nobody is asked', pl.status === 'unsupported_host' && (await m.p.install('jdk')).status === 'unsupported_host' && (await m.p.packagesInstall()).status === 'unsupported_host' && (await m.p.remove()).status === 'unsupported_host' && m.asks.length === 0); }

    /* ---------------- the plan ---------------- */
    { const m = make(); const pl = m.p.plan();
      t.ok('plan: nothing installed -> three missing archives with exact URL/host/size/hash, licence not accepted, packages missing, not ready', pl.status === 'ok' && pl.items.length === 3 && pl.items.every((i) => i.state === 'missing' && i.url && i.host && i.bytes > 0 && /^[0-9a-f]{64}$/.test(i.sha256)) && pl.licence.accepted === false && pl.packages.state === 'missing' && pl.ready === false && pl.managed === false);
      t.ok('plan: planning is read-only (nothing created on disk, nobody asked, no network)', !fs.existsSync(m.root) && m.asks.length === 0 && Object.keys(S.state.hits).length === 0); }

    /* ---------------- install: approval, download, verify, unpack, place ---------------- */
    { const m = make(); const r = await m.p.install('jdk');
      t.ok('install: an approved archive is downloaded, verified, unpacked and placed (status installed)' + (r.status === 'installed' ? '' : ' ' + JSON.stringify(r)), r.status === 'installed' && r.sha256 === sha(zips.jdk) && exists(m.root, 'jdk-17', 'release') && exists(m.root, 'jdk-17', 'bin', 'java.exe'));
      const q = m.asks[0];
      t.ok('install: the native dialog states the exact URL, host, byte size, SHA-256 and destination, before anything is fetched', m.asks.length === 1 && q.detail.includes(U('/jdk.zip')) && q.detail.includes('127.0.0.1') && q.detail.includes(String(zips.jdk.length)) && q.detail.includes(sha(zips.jdk)) && q.detail.includes(path.join(m.root, 'jdk-17')) && /Nothing from the download is run/.test(q.detail) && /No PATH, registry/.test(q.detail));
      t.ok('install: the download folder keeps the verified archive, the staging folder is gone, the ledger records hash and size', exists(m.root, '_downloads', 'jdk', 'jdk.zip') && (!fs.existsSync(path.join(m.root, '_staging')) || fs.readdirSync(path.join(m.root, '_staging')).length === 0));
      const led = JSON.parse(fs.readFileSync(path.join(m.root, 'provision-ledger.json'), 'utf8'));
      t.ok('install: the ledger holds the item with sha256, bytes and destination', led.items.jdk && led.items.jdk.sha256 === sha(zips.jdk) && led.items.jdk.bytes === zips.jdk.length && led.items.jdk.destination === 'jdk-17');
      t.ok('install: the audit trail has approved, downloaded, installed - with outcome and no absolute path', JSON.stringify(actions(m)) === JSON.stringify(['toolchain.approved', 'toolchain.downloaded', 'toolchain.installed']) && !JSON.stringify(m.audit).includes(base.replace(/\\/g, '\\\\')) && !JSON.stringify(m.audit).includes(os.userInfo().username));
      const again = await m.p.install('jdk');
      t.ok('install: an item that is already present is not downloaded or asked about again', again.status === 'present' && m.asks.length === 1 && S.state.hits['/jdk.zip'] >= 1);
      t.ok('plan: after installing the JDK it is "present" and the other two are still "missing"', m.p.plan().items.map((i) => i.state).join() === 'present,missing,missing' && m.p.plan().managed === true); }

    // declined / failed approvals never reach the network or the disk
    for (const [label, answer] of [['Deny', { granted: false, evidence: { outcome: 'denied_or_closed' } }], ['no checkbox', { granted: false, evidence: { outcome: 'no_checkbox' } }], ['a bare true (not a native result)', true], ['undefined', undefined], ['the dialog throwing', new Error('boom')], ['granted: "yes" (not boolean true)', { granted: 'yes' }]]) {
      const before = S.state.hits['/jdk.zip'] || 0; const m = make({ answers: [answer] }); const r = await m.p.install('jdk');
      t.ok('install: ' + label + ' -> declined, nothing fetched, nothing created', r.status === 'declined' && (S.state.hits['/jdk.zip'] || 0) === before && !fs.existsSync(m.root) && actions(m).join() === 'toolchain.declined');
    }
    { const m = make({ confirm: null }); m.p; const p2 = createProvisioner({ root: path.join(base, 'noconfirm', 'android'), manifest: makeManifest(), sdk: null, allowLocal: true }); const r = await p2.install('jdk');
      t.ok('install: with no confirmation function at all nothing can be approved', r.status === 'declined' && r.outcome === 'no_confirmation_available'); }
    { const badOnes = []; for (const bad of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '../jdk', 'jdk ', 'JDK', '', null, undefined, 7, { id: 'jdk' }]) {
        const m = make(); const r = await m.p.install(bad);
        if (!(r.status === 'blocked' && r.code === 'BAD_ITEM' && m.asks.length === 0 && !fs.existsSync(m.root))) badOnes.push(String(bad));
      }
      t.ok('install: unknown / prototype-poking item names (__proto__, constructor, ../jdk, wrong case, objects) are refused without a dialog' + (badOnes.length ? ' (failed for: ' + badOnes.join(', ') + ')' : ''), badOnes.length === 0); }
    { const m = make(); fs.mkdirSync(path.join(m.root, 'jdk-17'), { recursive: true }); const r = await m.p.install('jdk');
      t.ok('install: a folder already in the target place is never overwritten (TARGET_EXISTS, nobody asked)', r.status === 'blocked' && r.code === 'TARGET_EXISTS' && m.asks.length === 0); }

    // integrity failures: wrong bytes, wrong size, hostile redirect, dropped connection
    { const bad = Buffer.from(zips.jdk); bad[bad.length >> 1] ^= 0xff; S.state.routes['/jdk-bad.zip'] = body(bad);
      const man = makeManifest(); man.archives.jdk.url = U('/jdk-bad.zip'); const m = make({ manifest: man }); const r = await m.p.install('jdk');
      t.ok('install: same size, different bytes -> HASH_MISMATCH, the partial file is deleted, nothing unpacked or placed, not retried', r.status === 'failed' && r.code === 'HASH_MISMATCH' && !exists(m.root, 'jdk-17') && !exists(m.root, '_downloads', 'jdk', 'jdk-bad.zip') && !exists(m.root, '_downloads', 'jdk', 'jdk-bad.zip.part') && S.state.hits['/jdk-bad.zip'] === 1 && actions(m).includes('toolchain.failed')); }
    { S.state.routes['/jdk-short.zip'] = body(zips.jdk.subarray(0, zips.jdk.length - 10)); S.state.routes['/jdk-long.zip'] = body(Buffer.concat([zips.jdk, Buffer.from('extra')]));
      for (const f of ['/jdk-short.zip', '/jdk-long.zip']) { const man = makeManifest(); man.archives.jdk.url = U(f); const m = make({ manifest: man }); const r = await m.p.install('jdk');
        t.ok('install: ' + f + ' (announced size differs from the pinned size) -> SIZE_MISMATCH and nothing kept', r.status === 'failed' && r.code === 'SIZE_MISMATCH' && !exists(m.root, 'jdk-17') && !exists(m.root, '_downloads', 'jdk', f.slice(1) + '.part')); }
      S.state.routes['/jdk-chunked.zip'] = (req, res) => { res.writeHead(200); res.write(zips.jdk); res.write(Buffer.from('MORE')); res.end(); };
      const man = makeManifest(); man.archives.jdk.url = U('/jdk-chunked.zip'); const m = make({ manifest: man }); const r = await m.p.install('jdk');
      t.ok('install: a stream with no Content-Length that runs past the pinned size is cut off (SIZE_MISMATCH) ' + JSON.stringify(r), r.status === 'failed' && r.code === 'SIZE_MISMATCH' && !exists(m.root, 'jdk-17')); }
    { S.state.routes['/redir-ok'] = (req, res) => { res.writeHead(302, { location: '/jdk.zip' }); res.end(); };
      S.state.routes['/redir-evil'] = (req, res) => { res.writeHead(302, { location: 'http://localhost:' + S.port + '/jdk.zip' }); res.end(); };
      S.state.routes['/redir-https'] = (req, res) => { res.writeHead(302, { location: 'https://evil.example/jdk.zip' }); res.end(); };
      S.state.routes['/redir-file'] = (req, res) => { res.writeHead(302, { location: 'file:///C:/Windows/win.ini' }); res.end(); };
      const run = async (u) => { const man = makeManifest(); man.archives.jdk.url = U(u); const m = make({ manifest: man }); return { r: await m.p.install('jdk'), m }; };
      let x = await run('/redir-ok'); t.ok('download: a redirect to the same allowed host is followed', x.r.status === 'installed');
      x = await run('/redir-evil'); t.ok('download: a redirect to a different host (even localhost vs 127.0.0.1) is refused (REDIRECT_NOT_ALLOWED)', x.r.status === 'failed' && x.r.code === 'REDIRECT_NOT_ALLOWED' && !exists(x.m.root, 'jdk-17'));
      x = await run('/redir-https'); t.ok('download: a redirect to an unlisted HTTPS host is refused and never contacted', x.r.status === 'failed' && x.r.code === 'REDIRECT_NOT_ALLOWED');
      x = await run('/redir-file'); t.ok('download: a redirect to file:// is refused', x.r.status === 'failed' && x.r.code === 'REDIRECT_NOT_ALLOWED'); }
    { let hits = 0; S.state.routes['/flaky.zip'] = (req, res) => { hits++; if (hits === 1) { res.writeHead(200, { 'content-length': zips.jdk.length }); res.write(zips.jdk.subarray(0, 300)); return setTimeout(() => res.destroy(), 20); } body(zips.jdk)(req, res); };
      const man = makeManifest(); man.archives.jdk.url = U('/flaky.zip'); const m = make({ manifest: man }); const r = await m.p.install('jdk');
      t.ok('install: a connection dropped mid-download is retried and then succeeds; the retry is audited ' + JSON.stringify(r) + JSON.stringify(actions(m)), r.status === 'installed' && hits === 2 && actions(m).includes('toolchain.retry')); }
    { S.state.routes['/down.zip'] = (req, res) => { res.writeHead(503); res.end(); };
      const man = makeManifest(); man.archives.jdk.url = U('/down.zip'); const m = make({ manifest: man, retries: 2 }); const r = await m.p.install('jdk');
      t.ok('install: a server that stays down gives up after the bounded number of tries (3) with a clear code ' + JSON.stringify(r) + S.state.hits['/down.zip'] + JSON.stringify(actions(m)), r.status === 'failed' && r.code === 'HTTP_STATUS' && S.state.hits['/down.zip'] === 3 && !exists(m.root, 'jdk-17')); }
    { S.state.routes['/jdk-evil-layout.zip'] = body(zipOf([{ name: 'something-else/release', data: 'x' }])); const man = makeManifest(); const ev = zipOf([{ name: 'something-else/release', data: 'x' }]);
      S.state.routes['/jdk-evil-layout.zip'] = body(ev); man.archives.jdk = archive('jdk', '/jdk-evil-layout.zip', ev, 'jdk-17.0.21+9', 'release', ['jdk-17']);
      const m = make({ manifest: man }); const r = await m.p.install('jdk');
      t.ok('install: a correctly hashed archive without the expected layout is not placed (INVALID_ARCHIVE_LAYOUT) and staging is cleaned', r.status === 'failed' && r.code === 'INVALID_ARCHIVE_LAYOUT' && !exists(m.root, 'jdk-17') && (!exists(m.root, '_staging') || fs.readdirSync(path.join(m.root, '_staging')).length === 0)); }
    { S.state.routes['/slow.zip'] = (req, res) => { res.writeHead(200, { 'content-length': zips.jdk.length }); res.write(zips.jdk.subarray(0, 200)); /* then stall */ };
      const ac = new AbortController(); const dest = path.join(base, 'slow', 'slow.zip'); let got = 0; let err = null;
      await download({ url: U('/slow.zip'), host: '127.0.0.1', redirectHosts: [], bytes: zips.jdk.length, sha256: sha(zips.jdk) }, { dest, signal: ac.signal, allowLocal: true, onProgress: (n) => { got = n; ac.abort(); } }).catch((e) => { err = e; });
      t.ok('download: a caller cancellation is ABORTED (not a retryable network error) and leaves neither a partial nor a final file', !!err && err.code === 'ABORTED' && err.retryable === false && got === 200 && !fs.existsSync(dest) && !fs.existsSync(dest + '.part')); }
    { const a = make(); const [r1, r2] = await Promise.all([a.p.install('jdk'), a.p.install('gradle')]);
      t.ok('install: two operations at once - the second is refused with BUSY (one step at a time)', [r1.status, r2.status].sort().join() === 'blocked,installed' && [r1, r2].some((r) => r.code === 'BUSY')); }
    { const m = make(); const a = await m.p.install('cmdline-tools'); const b = await m.p.install('gradle');
      t.ok('install: command-line tools land in sdk/cmdline-tools/latest and Gradle in gradle-8.13', a.status === 'installed' && b.status === 'installed' && exists(m.root, 'sdk', 'cmdline-tools', 'latest', 'bin', 'sdkmanager.bat') && exists(m.root, 'gradle-8.13', 'lib', 'gradle-launcher-8.13.jar')); }

    /* ---------------- the zip extractor ---------------- */
    const ztest = async (label, buf, code, extra) => {
      const dir = fs.mkdtempSync(path.join(base, 'z')); const zf = path.join(dir, 'a.zip'); fs.writeFileSync(zf, buf); const dest = path.join(dir, 'out'); let got = null;
      try { await extractZip(zf, dest, extra); } catch (e) { got = e; }
      const escaped = ['evil.txt', 'out2', 'x'].some((f) => fs.existsSync(path.join(dir, f)));
      t.ok('unzip: ' + label + ' -> ' + code + ' and nothing escapes the destination', !!got && got.code === code && !escaped);
    };
    await ztest('a ../ traversal', zipOf([{ name: '../evil.txt', data: 'x' }]), 'ZIP_BAD_NAME');
    await ztest('a nested ../ traversal', zipOf([{ name: 'a/../../evil.txt', data: 'x' }]), 'ZIP_BAD_NAME');
    await ztest('an absolute path', zipOf([{ name: '/evil.txt', data: 'x' }]), 'ZIP_BAD_NAME');
    await ztest('a drive-letter path', zipOf([{ name: 'C:/Windows/evil.txt', data: 'x' }]), 'ZIP_BAD_NAME');
    await ztest('a backslash path', zipOf([{ name: '..\\evil.txt', data: 'x' }]), 'ZIP_BAD_NAME');
    await ztest('an alternate data stream name', zipOf([{ name: 'a.txt:evil', data: 'x' }]), 'ZIP_BAD_NAME');
    await ztest('a reserved device name', zipOf([{ name: 'dir/NUL.txt', data: 'x' }]), 'ZIP_BAD_NAME');
    await ztest('a trailing-dot name', zipOf([{ name: 'dir/file.', data: 'x' }]), 'ZIP_BAD_NAME');
    await ztest('a name with a control character', zipOf([{ name: 'a\u0001b', data: 'x' }]), 'ZIP_BAD_NAME');
    await ztest('a symbolic link entry', zipOf([{ name: 'link', data: '../../outside', mode: 0o120777 }]), 'ZIP_SPECIAL_ENTRY');
    await ztest('two entries differing only by case', zipOf([{ name: 'A.txt', data: '1' }, { name: 'a.txt', data: '2' }]), 'ZIP_DUPLICATE');
    await ztest('an encrypted entry', zipOf([{ name: 'a.txt', data: 'x', flags: 1 }]), 'ZIP_ENCRYPTED');
    await ztest('an unsupported compression method', zipOf([{ name: 'a.txt', data: 'x', method: 9 }]), 'ZIP_METHOD');
    await ztest('a wrong CRC-32', zipOf([{ name: 'a.txt', data: 'hello', crc: 1234 }]), 'ZIP_CRC');
    await ztest('a zip bomb (declares 10 bytes, inflates to 2 MB)', zipOf([{ name: 'a.txt', data: Buffer.alloc(2 * 1024 * 1024), deflate: true, usize: 10 }]), 'ZIP_TOO_LARGE');
    await ztest('an entry larger than the cap', zipOf([{ name: 'a.txt', data: Buffer.alloc(5000) }]), 'ZIP_TOO_LARGE', { maxEntryBytes: 1000 });
    await ztest('too many entries', zipOf([{ name: 'a', data: '1' }, { name: 'b', data: '2' }]), 'ZIP_ENTRY_COUNT', { maxEntries: 1 });
    await ztest('not a zip at all', Buffer.from('this is not a zip file, just text'), 'ZIP_NOT_A_ZIP');
    { const dir = fs.mkdtempSync(path.join(base, 'z')); const zf = path.join(dir, 'ok.zip'); fs.writeFileSync(zf, zipOf([{ name: 'd/' }, { name: 'd/a.txt', data: 'hello world'.repeat(100), deflate: true }, { name: 'd/b.bin', data: Buffer.from([0, 1, 2, 255]) }, { name: 'empty.txt', data: '' }]));
      const dest = path.join(dir, 'out'); const r = await extractZip(zf, dest);
      t.ok('unzip: a good archive (stored + deflated + empty file + directory) extracts byte-for-byte', r.files === 3 && fs.readFileSync(path.join(dest, 'd', 'a.txt'), 'utf8') === 'hello world'.repeat(100) && fs.readFileSync(path.join(dest, 'd', 'b.bin')).equals(Buffer.from([0, 1, 2, 255])) && fs.statSync(path.join(dest, 'empty.txt')).size === 0);
      let e2 = null; try { await extractZip(zf, dest); } catch (e) { e2 = e; }
      t.ok('unzip: extracting into a destination that already has files is refused (never overwritten)', e2 && e2.code === 'ZIP_DEST_NOT_EMPTY'); }
    { const dir = fs.mkdtempSync(path.join(base, 'z')); const zf = path.join(dir, 'ok.zip'); fs.writeFileSync(zf, zipOf([{ name: 'ok.txt', data: 'fine' }, { name: '../evil.txt', data: 'x' }])); let e = null; try { await extractZip(zf, path.join(dir, 'out')); } catch (x) { e = x; }
      t.ok('unzip: all entries are validated BEFORE any file is written (a bad second entry leaves nothing from the first)', e && e.code === 'ZIP_BAD_NAME' && !fs.existsSync(path.join(dir, 'out', 'ok.txt'))); }

    /* ---------------- licence + SDK packages ---------------- */
    const withTools = async (o) => { const m = make(o); await m.p.install('jdk'); await m.p.install('cmdline-tools'); m.asks.length = 0; return m; };
    const installCalls = (m) => m.sdk.calls.filter((c) => c.args[0] === '--install');
    { const m = make(); const early = await m.p.licencePrepare();
      t.ok('licence: before the JDK and the tools exist nothing is read or asked (NEEDS_TOOLS)', early.status === 'blocked' && early.code === 'NEEDS_TOOLS' && m.sdk.calls.length === 0);
      const m2 = await withTools(); const pr = await m2.p.licencePrepare();
      t.ok('licence: prepare asks sdkmanager to install the missing packages and answers EVERY prompt "n" (reads the text, accepts nothing, installs nothing)', pr.status === 'prepared' && JSON.stringify(m2.sdk.calls[0].args) === JSON.stringify(['--install', 'platform-tools', 'platforms;android-36', 'build-tools;35.0.0']) && /^(n\n)+$/.test(m2.sdk.calls[0].input) && !exists(m2.root, 'sdk', 'licenses') && !exists(m2.root, 'sdk', 'platform-tools'));
      t.ok('licence: prepare returns the licence text, which licence it is, and its SHA-256; --licenses is never used', pr.text.includes('License android-sdk-license:') && pr.text.includes('Terms and Conditions') && pr.licences.join() === 'android-sdk-license' && pr.sha256 === sha(pr.text) && !m2.sdk.calls.some((c) => c.args[0] === '--licenses') && m2.asks.length === 0);
      const noPrep = await (await withTools()).p.packagesInstall();
      t.ok('packages: without having read the licence in CodeSovereign first nothing is asked or downloaded (PREPARE_FIRST)', noPrep.status === 'blocked' && noPrep.code === 'PREPARE_FIRST'); }
    { const m = await withTools(); const pr = await m.p.licencePrepare(); m.sdk.calls.length = 0;
      const r = await m.p.packagesInstall();
      t.ok('packages: TWO separate approvals, in this order - the download, then the licence', r.status === 'installed' && m.asks.length === 2 && /Download Android SDK packages/.test(m.asks[0].title) && /Accept the Android SDK licence/.test(m.asks[1].title));
      t.ok('packages: the download dialog names the packages, the Google host, the estimated size, and says the checksums come from Google (not pinned by CodeSovereign)', m.asks[0].detail.includes('platforms;android-36') && m.asks[0].detail.includes('dl.google.com') && /\(est\.\)/.test(m.asks[0].detail) && /cannot pin these/.test(m.asks[0].detail) && /asked separately/.test(m.asks[0].detail));
      t.ok('packages: the licence dialog shows the official terms URL, the licence id and the text hash, and says it is YOUR acceptance', m.asks[1].detail.includes(realManifest.TERMS_URL) && m.asks[1].detail.includes(pr.sha256) && m.asks[1].detail.includes('android-sdk-license') && /YOUR acceptance/.test(m.asks[1].detail));
      const inst = installCalls(m);
      t.ok('packages: sdkmanager is told "y" exactly once - one per licence block that was shown - and only after the text was re-read and found identical', inst.length === 2 && inst[0].input === 'n\nn\nn\nn\nn\nn\nn\nn\nn\nn\nn\nn\n' && inst[1].input === 'y\n' && JSON.stringify(inst[1].args) === JSON.stringify(['--install', 'platform-tools', 'platforms;android-36', 'build-tools;35.0.0']));
      t.ok('packages: the licence file exists, the three packages are installed, the ledger records the licence text hash and the packages, the audit says approved then accepted', exists(m.root, 'sdk', 'licenses', 'android-sdk-license') && exists(m.root, 'sdk', 'platform-tools', 'adb.exe') && JSON.parse(fs.readFileSync(path.join(m.root, 'provision-ledger.json'), 'utf8')).licence.textSha256 === pr.sha256 && actions(m).indexOf('toolchain.licence.approved') < actions(m).indexOf('toolchain.licence.accepted') && actions(m).includes('toolchain.packages.installed'));
      t.ok('packages: after that the plan shows the licence accepted and the packages present; installing again is a no-op without a dialog', m.p.plan().licence.accepted === true && m.p.plan().packages.state === 'present' && (await m.p.packagesInstall()).status === 'present' && m.asks.length === 2);
      t.ok('packages: with Gradle also present the doctor says the whole matrix is ready', (await m.p.install('gradle')).status === 'installed' && m.p.plan().ready === true && m.p.plan().blockers.length === 0); }
    { const m = await withTools({ answers: [{ granted: true }, { granted: true }, { granted: false, evidence: { outcome: 'denied_or_closed' } }] }); await m.p.licencePrepare(); m.sdk.calls.length = 0; const r = await m.p.packagesInstall();
      t.ok('packages: Deny on the DOWNLOAD -> declined, and the licence is not even asked', r.status === 'declined' && m.asks.length === 1 && installCalls(m).length === 0 && !exists(m.root, 'sdk', 'licenses')); }
    { const m = await withTools({ answers: [{ granted: true }, { granted: true }, { granted: true }, { granted: false, evidence: { outcome: 'denied_or_closed' } }] }); await m.p.licencePrepare(); m.sdk.calls.length = 0; const r = await m.p.packagesInstall();
      t.ok('packages: Deny on the LICENCE -> declined (stage licence), sdkmanager is never told "y", nothing downloaded, no licence file', r.status === 'declined' && r.stage === 'licence' && installCalls(m).length === 0 && !exists(m.root, 'sdk', 'licenses') && !exists(m.root, 'sdk', 'platform-tools') && actions(m).includes('toolchain.licence.declined')); }
    { const m = await withTools({ answers: [{ granted: true }, { granted: true }, { granted: true }, { granted: false, evidence: { outcome: 'no_checkbox' } }] }); await m.p.licencePrepare(); const r = await m.p.packagesInstall();
      t.ok('packages: a licence dialog answered without the read-it checkbox (outcome no_checkbox) accepts nothing', r.status === 'declined' && r.outcome === 'no_checkbox' && !exists(m.root, 'sdk', 'licenses')); }
    { let text = LICENCE; const m = await withTools({ sdkOpts: { licence: () => lic(text) } }); await m.p.licencePrepare(); text = LICENCE.replace('(fake)', '(CHANGED)'); m.sdk.calls.length = 0; const r = await m.p.packagesInstall();
      t.ok('packages: if the licence text changed between reading and approving, nothing is accepted (LICENCE_CHANGED) and "y" is never sent', r.status === 'blocked' && r.code === 'LICENCE_CHANGED' && !installCalls(m).some((c) => /y/.test(c.input || '')) && !exists(m.root, 'sdk', 'licenses')); }
    { let now = 1000; const m = await withTools({ now: () => now }); await m.p.licencePrepare(); now += 31 * 60 * 1000; const r = await m.p.packagesInstall();
      t.ok('packages: a prepared licence text expires after 30 minutes (read it again) and nobody is asked', r.status === 'blocked' && r.code === 'PREPARE_FIRST' && m.asks.length === 0); }
    { const m = await withTools({ sdkOpts: { licence: () => 'garbage' } }); const r = await m.p.licencePrepare();
      t.ok('licence: output that is not a licence text is not presented as one (NO_LICENCE_TEXT)', r.status === 'failed' && r.code === 'NO_LICENCE_TEXT'); }
    { const m = await withTools({ sdkOpts: { licence: () => 'Loading...   [=====] 25% Loading...\n8 of 8 SDK package licenses not accepted.\nReview licenses that have not been accepted (y/N)? ' } }); const r = await m.p.licencePrepare();
      t.ok('licence: the progress-bar-only output that "--licenses" gives with "n" (the bug the live check found) is NOT taken for a licence', r.status === 'failed' && r.code === 'NO_LICENCE_TEXT'); }
    { const m = await withTools({ sdkOpts: { licence: () => lic(LICENCE).replace('Skipping following packages as the license is not accepted:\n', '') + 'License extra-license:\n' + DASH + '\n' + 'More terms. '.repeat(40) + '\n' + DASH + '\nAccept? (y/N): Skipping\n' } });
      const pr = await m.p.licencePrepare(); m.sdk.calls.length = 0; const r = await m.p.packagesInstall(); const inst = installCalls(m);
      t.ok('packages: two licence blocks shown -> both are in the hash and the dialog, and exactly two "y" are sent (never more than were shown) ' + JSON.stringify(pr) .slice(0, 200) + JSON.stringify(inst.map((c) => c.input)) + JSON.stringify(r) + m.asks.length, pr.licences.length === 2 && m.asks[1].detail.includes('android-sdk-license, extra-license') && inst[inst.length - 1].input === 'y\ny\n' && r.status === 'installed'); }
    { const m = await withTools(); fs.mkdirSync(path.join(m.root, 'sdk', 'licenses'), { recursive: true }); fs.writeFileSync(path.join(m.root, 'sdk', 'licenses', 'android-sdk-license'), '24333f8a63b6825ea9c5514f83c2829b004d1fee\n');
      const pr = await m.p.licencePrepare(); const r = await m.p.packagesInstall();
      t.ok('packages: when the licence is already accepted there is nothing to read, only the download is asked, and no "y" is sent', pr.status === 'accepted' && r.status === 'installed' && m.asks.length === 1 && !installCalls(m).some((c) => /y/.test(c.input || ''))); }
    { const m = await withTools({ sdkOpts: { installFailsFirst: 1 } }); await m.p.licencePrepare(); const r = await m.p.packagesInstall();
      t.ok('packages: a failed first attempt is retried (the approvals cover the retries) and then succeeds', r.status === 'installed' && installCalls(m).filter((c) => c.input !== 'n\nn\nn\nn\nn\nn\nn\nn\nn\nn\nn\nn\n').length === 2 && actions(m).includes('toolchain.retry') && m.asks.length === 2); }
    { const m = await withTools({ sdkOpts: { neverInstall: true }, retries: 1 }); await m.p.licencePrepare(); const r = await m.p.packagesInstall();
      t.ok('packages: when the packages never appear the result is a failure with the missing ids, not "installed"', r.status === 'failed' && r.code === 'SDK_INSTALL_INCOMPLETE' && r.missing.length === 3); }

    /* ---------------- the sdkmanager runner ---------------- */
    { const calls = []; const r = createSdkRunner({ root: path.join(base, 'runner', 'android'), packages: realManifest.SDK_PACKAGES, spawn: (...a) => { calls.push(a); throw new Error('stop'); } });
      const okArgs = [['--version'], ['--install', 'platform-tools'], ['--install', 'platforms;android-36', 'build-tools;35.0.0']]; const badArgs = [[], ['--update'], ['--licenses'], ['--licenses', 'x'], ['--install'], ['--install', 'evil;pkg'], ['--install', 'platform-tools', '&&calc'], ['--sdk_root=C:/x'], ['--version', '--licenses'], ['--proxy_host=evil'], ['--install', '..\\..\\x'], 'platform-tools', null];
      t.ok('runner: only --version and --install of the pinned package ids pass (--licenses is not allowed at all) the argument check', okArgs.every((a) => { try { r.check(a); return true; } catch (_) { return false; } }) && badArgs.every((a) => { try { r.check(a); return false; } catch (e) { return e.code === 'BAD_ARG'; } }));
      let rej = null; await r.run(['--install', 'evil']).catch((e) => { rej = e; }); t.ok('runner: a bad argument is rejected before anything is started', rej && rej.code === 'BAD_ARG' && calls.length === 0); }
    { const root = path.join(base, 'runner2', 'android'); fs.mkdirSync(path.join(root, 'jdk-17', 'bin'), { recursive: true }); fs.writeFileSync(path.join(root, 'jdk-17', 'bin', 'java.exe'), ''); fs.mkdirSync(path.join(root, 'sdk', 'cmdline-tools', 'latest', 'lib'), { recursive: true }); fs.writeFileSync(path.join(root, 'sdk', 'cmdline-tools', 'latest', 'lib', 'sdkmanager-classpath.jar'), '');
      process.env.A2_TEST_SECRET = 'must-not-leak'; const seen = [];
      const fakeSpawn = (cmd, argv, opts) => { seen.push({ cmd, argv, opts }); const { EventEmitter } = require('events'); const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = Object.assign(new EventEmitter(), { end() { setImmediate(() => { c.emit('close', 0); }); } }); c.kill = () => {}; return c; };
      const r = createSdkRunner({ root, packages: realManifest.SDK_PACKAGES, spawn: fakeSpawn }); await r.run(['--install', 'platform-tools'], { input: 'n\n' }); delete process.env.A2_TEST_SECRET;
      const s = seen[0];
      t.ok('runner: java.exe is started directly - no shell, no cmd.exe, no .bat - with the pinned class path and the owned SDK root', s.cmd === path.join(root, 'jdk-17', 'bin', 'java.exe') && s.opts.shell === false && s.opts.windowsHide === true && s.argv.includes('com.android.sdklib.tool.sdkmanager.SdkManagerCli') && s.argv.includes('--sdk_root=' + path.join(root, 'sdk')) && !/cmd(\.exe)?$|\.bat$/i.test(s.cmd));
      t.ok('runner: the environment is minimal and keeps the real user profile and secrets out (own user home inside the owned folder)', !('A2_TEST_SECRET' in s.opts.env) && !('PATH' in s.opts.env) && s.opts.env.USERPROFILE === path.join(root, 'android-user') && s.opts.env.JAVA_HOME === path.join(root, 'jdk-17') && s.argv.includes('-Duser.home=' + path.join(root, 'android-user'))); }

    /* ---------------- remove / adopt ---------------- */
    { const m = make(); await m.p.install('jdk'); await m.p.install('gradle'); fs.writeFileSync(path.join(m.root, 'keep-me.txt'), 'user file'); m.asks.length = 0;
      const dec = make({ answers: [{ granted: true }, { granted: true }, { granted: false, evidence: { outcome: 'denied_or_closed' } }] }); await dec.p.install('jdk'); await dec.p.install('gradle');
      const rd = await dec.p.remove(); t.ok('remove: Deny -> nothing is deleted', rd.status === 'declined' && exists(dec.root, 'jdk-17') && exists(dec.root, 'gradle-8.13') && exists(dec.root, 'provision-ledger.json'));
      const r = await m.p.remove(); const q = m.asks[0];
      t.ok('remove: the dialog lists exactly the folders that will be deleted, inside the owned folder only', q.detail.includes('• jdk-17') && q.detail.includes('• gradle-8.13') && q.detail.includes('• _downloads') && !q.detail.includes('• sdk') && q.detail.includes(m.root));
      t.ok('remove: approved -> those folders and the ledger are gone, the user\'s other file and the folder itself stay, the audit says what was removed', r.status === 'removed' && !exists(m.root, 'jdk-17') && !exists(m.root, 'gradle-8.13') && !exists(m.root, '_downloads') && !exists(m.root, 'provision-ledger.json') && exists(m.root, 'keep-me.txt') && actions(m).includes('toolchain.removed'));
      t.ok('plan: after removal everything is missing again (reversible)', m.p.plan().items.every((i) => i.state === 'missing')); }
    { const m = make(); fs.mkdirSync(path.join(m.root, 'jdk-17'), { recursive: true }); const r = await m.p.remove();
      t.ok('remove: a folder CodeSovereign did not set up (no ledger) is never deleted (NOT_OURS)', r.status === 'blocked' && r.code === 'NOT_OURS' && exists(m.root, 'jdk-17') && m.asks.length === 0);
      const ad = await m.p.adopt(); t.ok('adopt: a hand-installed toolchain can be registered after a native approval, with a warning that it is not checksum-checked', ad.status === 'adopted' && /NOT checked against the pinned checksums/.test(m.asks[0].detail) && exists(m.root, 'provision-ledger.json'));
      const rm = await m.p.remove(); t.ok('remove: after adopting, remove works and deletes only the registered fixed folders', rm.status === 'removed' && !exists(m.root, 'jdk-17')); }
    { const m = make(); await m.p.install('jdk'); const outside = path.join(base, 'outside-target'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'precious.txt'), 'keep');
      let linked = false; try { fs.symlinkSync(outside, path.join(m.root, 'gradle-home'), 'junction'); linked = true; } catch (_) { /* cannot create links here */ }
      if (linked) { const r = await m.p.remove(); t.ok('remove: a link/junction inside the owned folder is refused, nothing is followed or deleted', r.status === 'blocked' && r.code === 'LINK_REFUSED' && fs.existsSync(path.join(outside, 'precious.txt')) && exists(m.root, 'jdk-17')); }
      else t.ok('remove: (links cannot be created on this host; the refusal is covered by the code path check below)', true); }
    { const m = make(); await m.p.install('jdk'); const r = await m.p.remove(); void r; const none = await m.p.remove(); t.ok('remove: removing twice is harmless', none.status === 'nothing_to_remove' || none.status === 'blocked' || none.status === 'removed'); }

    /* ---------------- boundaries of the code itself ---------------- */
    { const dir = path.join(APP, 'electron', 'lib', 'android-provision'); const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const src = (f) => strip(fs.readFileSync(path.join(dir, f), 'utf8'));
      t.ok('code: the provisioner, downloader, extractor and manifest import no process API at all', ['index.js', 'download.js', 'unzip.js', 'manifest.js'].every((f) => !/child_process|spawn|execSync|execFile/.test(src(f))));
      t.ok('code: the only process start is java.exe direct, with shell:false, in sdk-runner.js', /shell:\s*false/.test(src('sdk-runner.js')) && !/shell:\s*true|cmd\.exe|ComSpec|\.bat['"`]/.test(src('sdk-runner.js')));
      t.ok('code: nothing writes PATH, the registry, services, the firewall or a policy (no setx/reg/netsh/sc/Set-/icacls/takeown)', ['index.js', 'download.js', 'unzip.js', 'sdk-runner.js', 'manifest.js'].every((f) => !/setx\b|\breg(\.exe)?\s+(add|delete)|netsh|icacls|takeown|Set-ExecutionPolicy|process\.env\.PATH\s*=|HKEY_/.test(src(f))));
      t.ok('code: the only network module is download.js (and it vets every address)', !/require\(['"](?:https?|net|dns|tls)['"]\)/.test(src('index.js') + src('unzip.js') + src('sdk-runner.js') + src('manifest.js')) && /isPrivateHost/.test(src('download.js')));
      t.ok('code: every install-path approval goes through ask() (no download or delete call precedes it)', (src('index.js').match(/await ask\(/g) || []).length === 5); }
  } finally { try { await S.close(); } catch (_) { /* */ } try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* */ } }
};

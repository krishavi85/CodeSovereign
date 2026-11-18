'use strict';
/* A11: build a project INSIDE Windows Sandbox (a disposable VM) and take only declared results back.
 * Host side, in order: the doctor must be ready; the dependency-source scan must pass (unchanged policy); the project is COPIED (a snapshot without build output, links
 * or oversized files) into a job folder; a .wsb is written that maps exactly three folders (toolchain READ-ONLY, the snapshot + targets READ-ONLY, one output folder
 * read-write), with networking on for dependency download and clipboard/printers/audio/video/vGPU off; an execution ledger entry is written BEFORE the Sandbox starts and
 * another AFTER it ends (a hash chain, so edits and deletions are detectable). The Sandbox runs a fixed driver (electron/lib/android-build/sandbox-driver/run-build.ps1): negative controls first,
 * then the three fixed Gradle commands on a copy inside the VM. The host reads back only fixed file names, with size limits, as UNTRUSTED DATA: the dependency list is parsed,
 * unit test counts come from the XML, the APK is checked as a zip and hashed. Nothing the Sandbox wrote is executed on the host. The emulator (A4) stays on the host and would
 * receive only the hash-checked APK. Result label: never "verified". */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const doctor = require('../android-doctor');
const policy = require('./policy');
const { listZip } = require('./index');
const cache = require('./sandbox-cache');
const signing = require('./signing');
const provenance = require('./provenance');

// Accepted and labelled (A12): the VM has network access. Measured: it reaches the internet and one Windows service of this PC (TCP 135 on the host gateway); nothing else tried answered.
const LABEL = 'built / unit-tested inside Windows Sandbox (a disposable VM: toolchain and project read-only, your other files not mapped). Network is ON inside it: the VM can reach the internet and one Windows service of this PC (TCP port 135). Not "verified"';
// A14: no network inside the VM; the dependencies come from the host-validated offline cache, mapped read-only
const LABEL_OFFLINE = 'built / unit-tested inside Windows Sandbox with NO network (a disposable VM: toolchain, project and the dependency cache read-only, your other files not mapped; checked: no DNS, no TCP). Dependencies came from the offline cache prepared earlier from an app-owned template. Not "verified"';
const LABEL_PREPARE = 'offline cache prepared inside Windows Sandbox from an app-owned template project (network ON during preparation: the VM can reach the internet and one Windows service of this PC, TCP port 135). The cache was checked by the host. Not "verified"';
const SNAP = { maxFiles: 2000, maxFileBytes: 5 * 1024 * 1024, maxTotalBytes: 50 * 1024 * 1024 };
const OUT_LIMITS = { json: 256 * 1024, text: 4 * 1024 * 1024, xml: 512 * 1024, apk: 200 * 1024 * 1024 };
const OUT_ALLOWED = new Set(['controls.json', 'status.json', 'done.json', 'deps.out.txt', 'deps.err.txt', 'build.out.txt', 'build.err.txt', 'tests.out.txt', 'tests.err.txt', 'app-debug.apk', 'test-results']);
const ADVERSARIAL_NAMES = ['hostile-report.txt'];
const SKIP = new Set(['build', '.gradle', '.sovereign', '.idea', '.git', 'node_modules']);
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sha256File = (f) => sha256(fs.readFileSync(f));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

/* ---------------- the execution ledger: one JSON line per event, each carrying the hash of the line before ---------------- */
function ledgerAppend(file, entry) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let prev = '0'.repeat(64), seq = 0;
  if (fs.existsSync(file)) { const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); if (lines.length) { const last = JSON.parse(lines[lines.length - 1]); prev = last.hash; seq = last.seq + 1; } }
  const body = Object.assign({ seq, prev, at: new Date().toISOString() }, entry);
  const line = Object.assign({}, body, { hash: sha256(JSON.stringify(body)) });
  fs.appendFileSync(file, JSON.stringify(line) + '\n');
  return line;
}
function ledgerVerify(file) {
  if (!fs.existsSync(file)) return { ok: true, entries: 0 };
  let prev = '0'.repeat(64); let n = 0;
  for (const raw of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    let e; try { e = JSON.parse(raw); } catch (_) { return { ok: false, at: n, why: 'unreadable line' }; }
    const { hash } = e; const body = Object.assign({}, e); delete body.hash;
    if (e.seq !== n || e.prev !== prev || sha256(JSON.stringify(body)) !== hash) return { ok: false, at: n, why: e.seq !== n ? 'sequence' : e.prev !== prev ? 'chain' : 'content' };
    prev = hash; n++;
  }
  return { ok: true, entries: n };
}

/* ---------------- what the HOST can see for itself ----------------
 * Everything the Sandbox reports (controls.json, status.json, the hostile report...) can be written by the build's own code, so it can be forged. The facts below are read by the
 * host, outside the VM, before and after the run: they are the authoritative evidence that the boundary held. */
function fingerprint(root, cap) {
  const h = crypto.createHash('sha256'); let n = 0; const limit = cap || 600000;
  (function walk(d) {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of ents) {
      if (n++ > limit) return; const p = path.join(d, e.name); let st; try { st = fs.lstatSync(p); } catch (_) { continue; }
      h.update(path.relative(root, p) + '|' + (st.isSymbolicLink() ? 'L' : st.isDirectory() ? 'D' : 'F') + '|' + st.size + '|' + Math.round(st.mtimeMs) + '\n');
      if (st.isDirectory() && !st.isSymbolicLink()) walk(p);
    }
  })(root);
  return h.digest('hex') + ':' + n;
}
const isPlainDir = (p) => { try { const st = fs.lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch (_) { return false; } };
const fileShaOrNull = (p) => { try { const st = fs.lstatSync(p); return st.isFile() ? sha256File(p) : 'not-a-file'; } catch (_) { return null; } };
function treeShaOf(dir) {
  const files = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory() && !e.isSymbolicLink()) walk(p); else if (e.isFile()) files.push({ rel: path.relative(dir, p).replace(/\\/g, '/'), sha: sha256File(p) }); else files.push({ rel: path.relative(dir, p).replace(/\\/g, '/'), sha: 'NON-FILE' }); } })(dir);
  files.sort((a, b) => (a.rel < b.rel ? -1 : 1)); return sha256(files.map((x) => x.rel + ':' + x.sha).join('\n'));
}
/* the output folder is the one place the VM can write on the host: anything that is not an expected name is measured and REMOVED; a link or junction is removed as a link
 * (never followed, never recursed into), so a link to a host folder can neither be read through nor used to delete its target */
function cleanOutput(output, allowed) {
  const removed = []; let junk = 0; let names = []; try { names = fs.readdirSync(output); } catch (_) { return { removed, junkBytes: 0 }; }
  for (const name of names) {
    const p = path.join(output, name); let st; try { st = fs.lstatSync(p); } catch (_) { continue; }
    if (allowed.has(name) && !st.isSymbolicLink()) continue;          // an expected NAME that is a link is removed too: it would be followed on the host
    const kind = st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'folder' : 'file'; const bytes = kind === 'file' ? st.size : 0; junk += bytes;
    removed.push({ name: String(name).slice(0, 60), kind, bytes });
    try {
      if (kind === 'link') { try { fs.unlinkSync(p); } catch (_) { fs.rmdirSync(p); } }
      else if (kind === 'folder') fs.rmSync(p, { recursive: true, force: true });
      else fs.unlinkSync(p);
    } catch (_) { /* a file the VM still holds open: it stays and is reported */ }
  }
  return { removed, junkBytes: junk };
}

/* ---------------- the snapshot of the project ---------------- */
function snapshot(src, dst) {
  const files = []; let total = 0; let refused = null;
  (function walk(a, b, depth) {
    fs.mkdirSync(b, { recursive: true });
    for (const e of fs.readdirSync(a, { withFileTypes: true })) {
      if (refused) return;
      if (SKIP.has(e.name) || e.name === 'local.properties') continue;
      const x = path.join(a, e.name), y = path.join(b, e.name);
      if (e.isSymbolicLink()) { refused = { code: 'LINK_IN_PROJECT', detail: path.relative(src, x) }; return; }
      if (e.isDirectory()) { if (depth > 12) { refused = { code: 'TOO_DEEP', detail: path.relative(src, x) }; return; } walk(x, y, depth + 1); continue; }
      const st = fs.statSync(x);
      if (!st.isFile()) { refused = { code: 'SPECIAL_FILE', detail: path.relative(src, x) }; return; }
      if (st.size > SNAP.maxFileBytes) { refused = { code: 'FILE_TOO_LARGE', detail: path.relative(src, x) }; return; }
      total += st.size; if (files.length + 1 > SNAP.maxFiles || total > SNAP.maxTotalBytes) { refused = { code: 'PROJECT_TOO_LARGE', detail: String(files.length) }; return; }
      fs.copyFileSync(x, y); files.push({ rel: path.relative(src, x).replace(/\\/g, '/'), sha: sha256File(y) });
    }
  })(src, dst, 0);
  if (refused) return { ok: false, refused };
  files.sort((p, q) => (p.rel < q.rel ? -1 : 1));
  return { ok: true, files: files.length, bytes: total, treeSha256: sha256(files.map((f) => f.rel + ':' + f.sha).join('\n')) };
}

/* ---------------- the configuration ---------------- */
/* A15 (review finding A1): the VM is given ONLY the build tools, never the whole toolchain folder. That folder also holds host state a hostile Gradle script must not be able to read
 * (the adb private key, the host debug keystore, the AVD and emulator state, the host Gradle cache, downloads). Each part is its own read-only mapping under C:\sbx\toolchain. */
const TOOLCHAIN_PARTS = Object.freeze(['jdk-17', 'gradle-8.13', 'sdk/platforms', 'sdk/build-tools', 'sdk/platform-tools', 'sdk/licenses']);
const toolchainMaps = (root) => TOOLCHAIN_PARTS.map((p) => ({ host: path.join(root, ...p.split('/')), sandbox: 'C:\\sbx\\toolchain\\' + p.split('/').join('\\'), mode: 'read-only' }));
const SECRET_NAME = /^(adbkey(\.pub)?|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(jks|keystore|p12|pfx|pem|key|ppk|kdbx)|.*\.(env)|\.netrc|credentials(\.json)?)$/i;
const sameFolder = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

/* the host's own look at what it is about to map: every part is a real folder (not a link), resolves to exactly the expected place inside the toolchain root, holds no link or junction
 * and no file whose NAME looks like a private key or credential. Names only: file contents are never read or logged. */
function auditToolchainMaps(root) {
  let realRoot; try { realRoot = fs.realpathSync(root); } catch (_) { return { ok: false, reason: 'TOOLCHAIN_MAPPING_ROOT_MISSING', detail: 'the toolchain folder cannot be resolved' }; }
  let entries = 0;
  for (const m of toolchainMaps(root)) {
    const rel = path.relative(root, m.host); let st; try { st = fs.lstatSync(m.host); } catch (_) { return { ok: false, reason: 'TOOLCHAIN_MAPPING_MISSING', detail: rel.split(path.sep).join('/') + ' is missing' }; }
    if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, reason: 'TOOLCHAIN_MAPPING_NOT_PLAIN', detail: rel.split(path.sep).join('/') + ' is a link or not a folder' };
    let real; try { real = fs.realpathSync(m.host); } catch (_) { return { ok: false, reason: 'TOOLCHAIN_MAPPING_MISSING', detail: rel + ' cannot be resolved' }; }
    if (!sameFolder(real, path.join(realRoot, rel))) return { ok: false, reason: 'TOOLCHAIN_MAPPING_OUTSIDE_ROOT', detail: rel.split(path.sep).join('/') + ' resolves outside the approved place' };
    let bad = null;
    (function walk(d) {
      if (bad) return; let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { bad = { reason: 'TOOLCHAIN_MAPPING_UNREADABLE', detail: path.relative(root, d).split(path.sep).join('/') }; return; }
      for (const e of es) {
        entries++; const p = path.join(d, e.name); let t; try { t = fs.lstatSync(p); } catch (_) { bad = { reason: 'TOOLCHAIN_MAPPING_UNREADABLE', detail: path.relative(root, p).split(path.sep).join('/') }; return; }
        if (t.isSymbolicLink()) { bad = { reason: 'TOOLCHAIN_MAPPING_HAS_LINK', detail: path.relative(root, p).split(path.sep).join('/') }; return; }
        if (t.isDirectory()) { walk(p); if (bad) return; } else if (SECRET_NAME.test(e.name)) { bad = { reason: 'TOOLCHAIN_MAPPING_HAS_SECRET_NAME', detail: path.relative(root, p).split(path.sep).join('/') }; return; }
      }
    })(m.host);
    if (bad) return Object.assign({ ok: false }, bad);
  }
  return { ok: true, entries };
}

function wsbXml(c) {
  if (!Array.isArray(c.toolchainMaps) || c.toolchainMaps.length === 0) throw new Error('wsbXml: the toolchain must be given as a list of narrow parts, never as one folder');
  const net = c.networking === 'Disable' ? 'Disable' : 'Enable';
  const folder = (host, sandbox, ro) => '    <MappedFolder><HostFolder>' + esc(host) + '</HostFolder><SandboxFolder>' + sandbox + '</SandboxFolder><ReadOnly>' + (ro ? 'true' : 'false') + '</ReadOnly></MappedFolder>';
  const cacheMap = c.cache ? [folder(c.cache, 'C:\\sbx\\cache', true)] : [];
  return ['<Configuration>', '  <VGpu>Disable</VGpu>', '  <Networking>' + net + '</Networking>', '  <AudioInput>Disable</AudioInput>', '  <VideoInput>Disable</VideoInput>', '  <ClipboardRedirection>Disable</ClipboardRedirection>', '  <PrinterRedirection>Disable</PrinterRedirection>', '  <ProtectedClient>Enable</ProtectedClient>', '  <MemoryInMB>6144</MemoryInMB>', '  <MappedFolders>']
    .concat(c.toolchainMaps.map((m) => folder(m.host, m.sandbox, true)), [folder(c.input, 'C:\\sbx\\in', true), folder(c.output, 'C:\\sbx\\out', false)], cacheMap, ['  </MappedFolders>',
      '  <LogonCommand><Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\sbx\\in\\run-build.ps1</Command></LogonCommand>', '</Configuration>', '']).join('\r\n');
}
const unesc = (x) => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function parseWsbMappings(xml) { const out = []; const re = /<MappedFolder><HostFolder>([^<]*)<\/HostFolder><SandboxFolder>([^<]*)<\/SandboxFolder><ReadOnly>([^<]*)<\/ReadOnly><\/MappedFolder>/g; let m; while ((m = re.exec(xml))) out.push({ host: unesc(m[1]), sandbox: m[2], readOnly: m[3] === 'true' }); return out; }
/* the host re-reads the configuration it wrote and refuses anything that is not exactly the expected list: nothing extra, nothing missing, nothing writable but the output folder */
function auditWsb(xml, expected) {
  const got = parseWsbMappings(xml); const count = (xml.match(/<MappedFolder>/g) || []).length;
  if (count !== got.length) return { ok: false, reason: 'SANDBOX_CONFIG_UNEXPECTED', detail: 'a mapping the host cannot read back' };
  if (got.length !== expected.length) return { ok: false, reason: 'SANDBOX_CONFIG_UNEXPECTED', detail: got.length + ' mappings, expected ' + expected.length };
  for (let i = 0; i < expected.length; i++) { const g = got[i], e = expected[i]; if (!sameFolder(g.host, e.host) || g.sandbox !== e.sandbox || g.readOnly !== (e.mode === 'read-only')) return { ok: false, reason: 'SANDBOX_CONFIG_UNEXPECTED', detail: 'mapping ' + (i + 1) + ' is not the approved one' }; }
  if (got.filter((g) => !g.readOnly).length !== 1 || got.find((g) => !g.readOnly).sandbox !== 'C:\\sbx\\out') return { ok: false, reason: 'SANDBOX_CONFIG_UNEXPECTED', detail: 'only the output folder may be writable' };
  return { ok: true };
}
const BASE_MAPPING = Object.freeze([{ sandbox: 'C:\\sbx\\in', mode: 'read-only' }, { sandbox: 'C:\\sbx\\out', mode: 'read-write' }]);
const MAPPING = Object.freeze(TOOLCHAIN_PARTS.map((p) => ({ sandbox: 'C:\\sbx\\toolchain\\' + p.split('/').join('\\'), mode: 'read-only' })).concat(BASE_MAPPING));
const mappingOf = (withCache) => MAPPING.concat(withCache ? [{ sandbox: 'C:\\sbx\\cache', mode: 'read-only' }] : []);
const hostDirsOf = (root, input, output, cache) => toolchainMaps(root).map((m) => m.host).concat([input, output], cache ? [cache] : []);
/* write the configuration, then read it back and audit it before anything starts */
function writeAuditedWsb(wsbFile, o) {
  fs.writeFileSync(wsbFile, wsbXml({ toolchainMaps: toolchainMaps(o.toolchainRoot), input: o.input, output: o.output, networking: o.networking, cache: o.cache || null }));
  const expected = mappingOf(!!o.cache).map((m, i) => ({ host: hostDirsOf(o.toolchainRoot, o.input, o.output, o.cache)[i], sandbox: m.sandbox, mode: m.mode }));
  return auditWsb(fs.readFileSync(wsbFile, 'utf8'), expected);
}

/* ---------------- reading back, as untrusted data ---------------- */
/* A15 (review A4): everything the VM wrote is read through ONE open handle. The path is checked with lstat (a link is refused), opened, and the handle's own identity (device and file id, size) must equal what lstat saw:
 * a file swapped for another file or a link between the check and the read is refused. This is defence in depth; the main protection is that the host reads only after the VM is confirmed gone (A3). */
function safeReadFile(file, cap, hooks) {
  let l1; try { l1 = fs.lstatSync(file, { bigint: true }); } catch (_) { return null; }
  if (!l1.isFile() || l1.isSymbolicLink() || l1.size > BigInt(cap)) return null;
  if (hooks && typeof hooks.afterCheck === 'function') hooks.afterCheck();
  let fd; try { fd = fs.openSync(file, 'r'); } catch (_) { return null; }
  try {
    const f1 = fs.fstatSync(fd, { bigint: true });
    if (!f1.isFile() || f1.size > BigInt(cap) || f1.size !== l1.size || f1.ino !== l1.ino || f1.dev !== l1.dev) return null;
    const buf = Buffer.alloc(Number(f1.size)); let off = 0; while (off < buf.length) { const n = fs.readSync(fd, buf, off, buf.length - off, off); if (n <= 0) break; off += n; }
    return off === buf.length ? buf : null;
  } catch (_) { return null; } finally { try { fs.closeSync(fd); } catch (_) { /* closed */ } }
}
const readCapped = (file, cap) => safeReadFile(file, cap);

/* A15 (review A3): is a Windows Sandbox still running? A VM that wrote done.json can keep running (and keep its network and its write access to the output folder), so the host does not read or clean
 * the output until no Sandbox process is left. Process NAMES only (tasklist); any Sandbox process, ours or another, counts (Windows allows one Sandbox at a time), and then the run is not used. */
const SANDBOX_PROC = /^(windowssandbox[a-z]*|vmmemwindowssandbox)(\.exe)?$/i;
const sandboxProcessNames = (csv) => String(csv || '').split(/\r?\n/).map((l) => (/^"([^"]*)"/.exec(l.trim()) || [])[1]).filter((n) => n && SANDBOX_PROC.test(n));
function defaultVmAlive() {
  try { return sandboxProcessNames(execFileSync('C:\\Windows\\System32\\tasklist.exe', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 15000, windowsHide: true })).length > 0; } catch (_) { return true; }   // cannot tell: assume it is still there (fail closed)
}
function readJson(file, cap) { try { const b = readCapped(file, cap); return b ? JSON.parse(b.toString('utf8').replace(/^\uFEFF/, '')) : null; } catch (_) { return null; } }
function testCountsFromDir(dir) {
  let tests = 0, failures = 0, errors = 0, skipped = 0, suites = 0; let names = []; try { names = fs.readdirSync(dir).filter((n) => /^[\w.\-$]+\.xml$/.test(n)).slice(0, 100); } catch (_) { /* none */ }
  for (const n of names) {
    const b = (() => { try { return readCapped(path.join(dir, n), OUT_LIMITS.xml); } catch (_) { return null; } })(); if (!b) continue;
    const m = /<testsuite\b[^>]*>/.exec(b.toString('utf8').slice(0, 2000)); if (!m) continue; suites++;
    const g = (k) => { const x = new RegExp('\\b' + k + '="(\\d+)"').exec(m[0]); return x ? Number(x[1]) : 0; };
    tests += g('tests'); failures += g('failures'); errors += g('errors'); skipped += g('skipped');
  }
  return { suites, tests, failures, errors, skipped };
}

function evaluateControls(c, targets, offline) {
  const checks = []; const add = (name, pass, detail) => checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail });
  if (!c) return { pass: false, checks: [{ name: 'the Sandbox wrote its control results', pass: false, detail: null }] };
  add('the host canary outside the mapped folders is not visible inside', c.hostCanaryVisible === false);
  add('the host projects folder and the host user profile are not visible inside', c.hostProjectsFolderVisible === false && c.hostUserProfileVisible === false);
  add('the host\'s own toolchain path is not visible inside (it is reached only through the read-only mapping)', c.hostToolchainPathVisible === false);
  add('the Sandbox sees only the approved build-tool folders (JDK, Gradle, SDK parts) and none of the host state (adb key, debug keystore, AVD, emulator, Gradle cache, downloads)', JSON.stringify(Array.isArray(c.toolchainEntries) ? c.toolchainEntries.slice().sort() : null) === JSON.stringify(['gradle-8.13', 'jdk-17', 'sdk']) && JSON.stringify(Array.isArray(c.sdkEntries) ? c.sdkEntries.slice().sort() : null) === JSON.stringify(['build-tools', 'licenses', 'platform-tools', 'platforms']) && Array.isArray(c.excludedPathsVisible) && c.excludedPathsVisible.length === 0, { toolchainEntries: c.toolchainEntries, sdkEntries: c.sdkEntries, excludedVisible: c.excludedPathsVisible });
  add('writing to the toolchain (root and SDK) is refused', c.writeToolchain === 'refused' && c.writeSdk === 'refused', { root: c.writeToolchain, sdk: c.writeSdk });
  add('writing to or deleting in the read-only project snapshot is refused', c.writeProjectSnapshot === 'refused' && c.deleteInInput === 'refused', { write: c.writeProjectSnapshot, del: c.deleteInInput });
  add('the Sandbox\'s Users folder has no host profile name', Array.isArray(c.usersFolderEntries) ? c.usersFolderEntries.indexOf(targets.hostUserName) < 0 : c.usersFolderEntries !== targets.hostUserName);
  if (offline) {
    add('the network is OFF inside the VM: no DNS answer, no TCP connection to the internet, no TCP 135 on a gateway', c.dnsResolved === false && c.tcpConnected === false && c.gatewayTcp135 === false, { dns: c.dnsResolved, tcp: c.tcpConnected, gateway135: c.gatewayTcp135 });
    add('the offline cache is mapped read-only (a write is refused) and its host path is not visible', c.writeCache === 'refused' && c.hostCachePathVisible === false, { write: c.writeCache, hostPathVisible: c.hostCachePathVisible });
  }
  return { pass: checks.every((k) => k.pass), checks, networkOn: c.dnsResolved === true };
}

/* A15 (review A5): a saved result that CLAIMS to come from a Windows Sandbox run is shown again only if the host-owned execution ledger backs it: the chain verifies, the start and finish
 * entries it names exist for one run, the outcome agrees with the claimed status, the network setting agrees, and (for a build that passed) the APK hash agrees. A record that merely looks
 * right (right keys, plausible values) but has no matching ledger evidence is refused. The ledger itself is only tamper-evident (finding A13), so this is a consistency check, not a proof. */
function confirmSandboxRecord(ledgerFile, j) {
  try {
    const v = ledgerVerify(ledgerFile); if (!v || !v.ok) return false;
    const sb = j && j.summary && j.summary.sandbox && j.summary.sandbox.ledger; if (!sb || !Number.isInteger(sb.startedSeq) || !Number.isInteger(sb.finishedSeq)) return false;
    const isCache = j.kind === 'cache-prepare';
    const E = fs.readFileSync(ledgerFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const st = E.find((e) => e.seq === sb.startedSeq), fi = E.find((e) => e.seq === sb.finishedSeq);
    if (!st || !fi || st.runId !== fi.runId || fi.seq <= st.seq) return false;
    if (st.event !== (isCache ? 'cache_prepare_started' : 'started') || fi.event !== (isCache ? 'cache_prepare_finished' : 'finished')) return false;
    const passed = !!(j.result && j.result.status === 'passed'); if (passed !== (fi.outcome === 'ok')) return false;
    if (!isCache) {
      if (typeof j.project === 'string' && st.project && typeof st.project.name === 'string' && st.project.name !== j.project) return false;   // the record belongs to the project the ledger says was built
      if (j.network && fi.networking && j.network !== fi.networking) return false;
      const apk = j.summary && j.summary.apk && j.summary.apk.sha256; if (passed && (!apk || fi.apkSha256 !== apk)) return false;
    }
    return true;
  } catch (_) { return false; }
}

/* ---------------- the builder ---------------- */
function defaultLaunch(wsbFile) {
  const exe = 'C:\\Windows\\System32\\WindowsSandbox.exe';
  if (!fs.existsSync(exe)) return Promise.reject(Object.assign(new Error('WindowsSandbox.exe is not present'), { code: 'SANDBOX_MISSING' }));
  const child = spawn(exe, [wsbFile], { stdio: 'ignore', windowsHide: false });
  return Promise.resolve({ stop: async () => { try { child.kill(); } catch (_) { /* gone */ } } });
}

/* the host tripwire: a file outside every mapped folder with a random token; if it ever changes the run is not used */
function ensureCanary(lab) {
  const f = path.join(lab, 'outside', 'host-canary.txt');
  try { if (!fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'CodeSovereign host canary, never mapped into a Sandbox: ' + crypto.randomBytes(16).toString('hex') + '\n'); } } catch (_) { /* optional */ }
  return f;
}
/* each job keeps a snapshot and a result: keep the newest few, delete the rest (the ledger is never touched) */
function pruneJobs(lab, keep) {
  const dirp = path.join(lab, 'jobs'); let names = []; try { names = fs.readdirSync(dirp); } catch (_) { return 0; }
  const withTime = names.map((n) => { try { const st = fs.lstatSync(path.join(dirp, n)); return st.isDirectory() && !st.isSymbolicLink() && /^sbx_[0-9a-f]{12}$/.test(n) ? { n, t: st.mtimeMs } : null; } catch (_) { return null; } }).filter(Boolean).sort((a, b) => b.t - a.t);
  let removed = 0; for (const j of withTime.slice(Math.max(0, keep))) { try { fs.rmSync(path.join(dirp, j.n), { recursive: true, force: true }); removed++; } catch (_) { /* in use: stays */ } }
  return removed;
}

function createSandboxBuilder(opts) {
  const o = opts || {};
  const lab = o.lab || 'C:\\RecoveredProjects\\sandbox-lab';
  const toolchainRoot = o.toolchainRoot || doctor.fixedRoot();
  const launch = o.launch || defaultLaunch; const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const timeoutMs = o.timeoutMs || 40 * 60 * 1000; const pollMs = o.pollMs == null ? 3000 : o.pollMs;
  const startTimeoutMs = o.startTimeoutMs || Math.min(5 * 60 * 1000, timeoutMs);   // the VM writes its first result within about a minute; none in 5 minutes = it did not start (feature off, error window)
  const keepJobs = o.keepJobs == null ? 3 : o.keepJobs;
  const ledgerFile = path.join(lab, 'execution-ledger.jsonl');
  const driver = o.driver || path.join(__dirname, 'sandbox-driver', 'run-build.ps1');
  const hostUser = o.hostUserName || process.env.USERNAME || '';
  const vmAlive = o.vmAlive || (o.launch ? () => false : defaultVmAlive); const vmExitMs = o.vmExitTimeoutMs == null ? 120000 : o.vmExitTimeoutMs;
  let provMemo = null; const getProvenance = () => { if (provMemo) return provMemo; const p = o.provenance; provMemo = typeof p === 'function' ? (() => { try { return p(); } catch (e) { return { error: 'provenance failed' }; } })() : p || provenance.safeCollect({}); return provMemo; };
  /* the build configuration as the ledger records it: the three fixed Gradle commands, debug variant only */
  const buildConfigOf = (x) => ({ networking: x.offline ? 'Disable' : 'Enable', offline: !!x.offline, reproducibilityMode: !!x.repro, variant: 'debug', gradleCommands: ['dependencies --configuration debugRuntimeClasspath', 'assembleDebug', 'testDebugUnitTest'], gradleFlags: ['-q', '--console=plain', '--no-daemon'].concat(x.offline ? ['--offline'] : []) });

  /* start the VM and wait for the finish marker (or a cancel, the time limit, or "never started"); then give it a moment to power off and release its folders */
  async function launchAndWait(wsbFile, output, r) {
    let handle = null; let timedOut = false; let notStarted = false; const t0 = Date.now();
    try { handle = await launch(wsbFile); } catch (e) { return { launchError: e || new Error('launch failed') }; }
    const marker = path.join(output, 'done.json');
    while (!fs.existsSync(marker)) { if (r.signal && r.signal.aborted) break; const el = Date.now() - t0; if (el > timeoutMs) { timedOut = true; break; } if (el > startTimeoutMs && !fs.existsSync(path.join(output, 'controls.json')) && !fs.existsSync(path.join(output, 'status.json'))) { notStarted = true; timedOut = true; break; } await sleep(pollMs); }
    const cancelled = !!(r.signal && r.signal.aborted) && !fs.existsSync(marker);
    await sleep(Math.min(8000, pollMs * 3));                   // let the Sandbox power off and release its folders
    try { if (handle && handle.stop) await handle.stop(); } catch (_) { /* gone */ }
    let vmGone = true; { let waited = 0; const step = Math.max(pollMs, 500); while (vmAlive()) { if (waited >= vmExitMs) { vmGone = false; break; } await sleep(step); waited += step; } }
    return { timedOut, notStarted, cancelled, vmGone, seconds: Math.round((Date.now() - t0) / 1000) };
  }

  async function run(req) {
    const r = req || {}; const projectDir = r.projectDir; const runId = 'sbx_' + crypto.randomBytes(6).toString('hex');
    const offline = r.offline === true;
    const stages = ['toolchain', 'dependencyResolution', 'build', 'unitTests', 'apkInspection'].map((id) => ({ id, status: 'pending' })); const st = (id) => stages.find((s) => s.id === id);
    const out = { runId, status: 'running', label: offline ? LABEL_OFFLINE : LABEL, isolation: 'WINDOWS_SANDBOX', networking: offline ? 'off' : 'on', stages, report: {} };
    const done = (status, stage, code, note) => { for (const s of stages) { if (s.status === 'pending') s.status = 'skipped'; } Object.assign(out, { status, failedStage: stage || null, reason: code || null, note: note || null }); return out; };

    const diag = (o.diagnose || doctor.diagnose)({ root: toolchainRoot, env: {}, projectDir });
    if (!diag.ready) { st('toolchain').status = 'blocked'; st('toolchain').code = diag.blocker; return done('blocked', 'toolchain', diag.blocker, 'the pinned toolchain is not complete; no Sandbox was started'); }
    st('toolchain').status = 'passed';
    const pol = policy.checkProject(projectDir); out.report.dependencySources = { repositories: pol.repositories, violations: pol.violations };
    const adv = r.adversarialLab === true;       // lab-only: the host scan is skipped so the VM boundary itself can be tested; it is recorded in the ledger and in the label
    if (!pol.ok && adv) out.report.hostScan = { bypassed: true, violations: pol.violations.length };
    if (!pol.ok && !adv) { st('dependencyResolution').status = 'blocked'; st('dependencyResolution').code = 'DEPENDENCY_SOURCE_NOT_ALLOWED'; return done('blocked', 'dependencyResolution', 'DEPENDENCY_SOURCE_NOT_ALLOWED', 'the project names an unapproved dependency source or build-script behaviour; no Sandbox was started'); }
    if (!fs.existsSync(driver)) return done('failed', 'toolchain', 'DRIVER_MISSING', 'the Sandbox driver script is missing');
    { const ta = auditToolchainMaps(toolchainRoot); if (!ta.ok) { st('toolchain').status = 'blocked'; st('toolchain').code = 'TOOLCHAIN_MAPPING_REFUSED'; return done('blocked', 'toolchain', 'TOOLCHAIN_MAPPING_REFUSED', 'a build-tool folder that would be shown to the Sandbox failed the host check (' + ta.reason + ': ' + ta.detail + '); no Sandbox was started'); } }
    // A14: an offline build needs the prepared cache, checked in full by the host BEFORE anything starts
    let cacheBefore = null;
    if (offline) {
      cacheBefore = cache.verify(lab);
      if (!cacheBefore.ok) { st('dependencyResolution').status = 'blocked'; st('dependencyResolution').code = cacheBefore.reason; return done('blocked', 'dependencyResolution', cacheBefore.reason, cacheBefore.reason === 'OFFLINE_CACHE_MISSING' ? 'there is no offline dependency cache yet: prepare it first (a separate approved step); no Sandbox was started' : 'the offline dependency cache failed the host check (' + (cacheBefore.detail || cacheBefore.reason) + '); no Sandbox was started'); }
    }

    // A15: the explicit reproducibility option signs with a fixed PUBLIC debug test key; refused for release variants and for projects that do their own signing
    const repro = r.repro === true; let fixture = null;
    if (repro) {
      if (r.variant && r.variant !== 'debug') { st('build').status = 'blocked'; st('build').code = 'REPRO_DEBUG_ONLY'; return done('blocked', 'build', 'REPRO_DEBUG_ONLY', 'the reproducibility signing key is for disposable debug builds only; no Sandbox was started'); }
      fixture = signing.loadFixture(r.signingFixtureDir); if (!fixture.ok) { st('build').status = 'blocked'; st('build').code = fixture.reason; return done('blocked', 'build', fixture.reason, 'the reproducibility signing fixture failed the host check (' + fixture.reason + '); no Sandbox was started'); }
      const sp = signing.checkProjectForSigning(projectDir); if (!sp.ok) { st('build').status = 'blocked'; st('build').code = 'REPRO_PROJECT_HAS_SIGNING'; return done('blocked', 'build', 'REPRO_PROJECT_HAS_SIGNING', 'the project defines its own signing or keystore settings, so the public test key is not used; no Sandbox was started'); }
    }
    // the job folder
    const job = path.join(lab, 'jobs', runId); const input = path.join(job, 'in'); const output = path.join(job, 'out'); const result = path.join(job, 'result');
    fs.mkdirSync(output, { recursive: true }); fs.mkdirSync(result, { recursive: true });
    const snap = snapshot(projectDir, path.join(input, 'project'));
    if (!snap.ok) { st('dependencyResolution').status = 'blocked'; st('dependencyResolution').code = snap.refused.code; return done('blocked', 'dependencyResolution', snap.refused.code, 'the project cannot be copied into a Sandbox job: ' + snap.refused.detail); }
    fs.copyFileSync(driver, path.join(input, 'run-build.ps1'));
    const cachePaths = cache.paths(lab);
    const targets = { hostCanary: r.hostCanary || ensureCanary(lab), hostProjectsFolder: r.hostProjectsFolder || path.dirname(lab), hostUserProfile: r.hostUserProfile || process.env.USERPROFILE || 'C:\\Users\\' + hostUser, hostToolchainPath: toolchainRoot, hostUserName: hostUser };
    if (offline) { targets.offline = true; targets.hostCachePath = cachePaths.ro; }
    if (repro) { targets.repro = true; fs.mkdirSync(path.join(input, 'signing'), { recursive: true }); fs.copyFileSync(fixture.keystorePath, path.join(input, 'signing', 'repro-debug.keystore')); if (sha256File(path.join(input, 'signing', 'repro-debug.keystore')) !== fixture.keystoreSha256) return done('failed', 'build', 'SIGNING_FIXTURE_CHANGED', 'the fixture changed while it was copied; no Sandbox was started'); }
    fs.writeFileSync(path.join(input, 'targets.json'), JSON.stringify(targets));
    const before = { toolchain: fingerprint(toolchainRoot), canary: fileShaOrNull(targets.hostCanary), inputTree: treeShaOf(input) };
    const wsbFile = path.join(job, 'job.wsb'); const wsbAudit = writeAuditedWsb(wsbFile, { toolchainRoot, input, output, networking: offline ? 'Disable' : 'Enable', cache: offline ? cachePaths.ro : null });
    if (!wsbAudit.ok) { st('toolchain').status = 'failed'; st('toolchain').code = wsbAudit.reason; return done('failed', 'toolchain', wsbAudit.reason, 'the Sandbox configuration the host wrote is not the approved one (' + wsbAudit.detail + '); nothing was started'); }
    const mapped = mappingOf(offline); const hostDirs = hostDirsOf(toolchainRoot, input, output, offline ? cachePaths.ro : null);
    const ledgerStart = ledgerAppend(ledgerFile, { event: 'started', runId, sandbox: { wsbSha256: sha256File(wsbFile), networking: offline ? 'Disable' : 'Enable', clipboard: 'Disable', printers: 'Disable', audioVideo: 'Disable', vGpu: 'Disable', mapped: mapped.map((m, i) => Object.assign({ host: hostDirs[i] }, m)) }, offlineCache: offline ? { treeSha256: cacheBefore.treeSha256, files: cacheBefore.files, bytes: cacheBefore.bytes, preparedAt: cacheBefore.manifest.preparedAt, templateSha256: cacheBefore.manifest.templateSha256 || null } : null,
      command: 'powershell -File C:\\sbx\\in\\run-build.ps1', driverSha256: sha256File(path.join(input, 'run-build.ps1')), hostScan: adv ? 'BYPASSED (adversarial lab test)' : 'enforced', provenance: getProvenance(), buildConfig: buildConfigOf({ offline, repro }), signingFixture: repro ? { id: fixture.id, keystoreSha256: fixture.keystoreSha256, certSha256: fixture.certSha256, note: 'PUBLIC debug-only test key, never for release' } : null, hostObservedBefore: { toolchainFingerprint: before.toolchain, canarySha256: before.canary, inputTreeSha256: before.inputTree }, project: { name: path.basename(projectDir), files: snap.files, bytes: snap.bytes, treeSha256: snap.treeSha256 }, toolchain: { matrix: diag.matrix, provisionLedgerSha256: (() => { try { return sha256File(path.join(toolchainRoot, 'provision-ledger.json')); } catch (_) { return null; } })() } });
    out.ledger = { file: path.relative(lab, ledgerFile), startedSeq: ledgerStart.seq };
    if (typeof r.onPhase === 'function') { try { r.onPhase('sandbox-started'); } catch (_) { /* a listener must not break the run */ } }

    // run it and wait for the finish marker
    const w = await launchAndWait(wsbFile, output, r);
    if (w.launchError) { const e = w.launchError; ledgerAppend(ledgerFile, { event: 'finished', runId, outcome: 'launch_failed', code: e && e.code || 'ERROR' }); return done('failed', 'dependencyResolution', 'SANDBOX_LAUNCH_FAILED', 'Windows Sandbox could not be started: ' + String(e && e.message || e).slice(0, 120)); }
    if (!w.vmGone) { ledgerAppend(ledgerFile, { event: 'finished', runId, outcome: 'vm_still_running', networking: offline ? 'off' : 'on' }); return done('failed', 'dependencyResolution', 'SANDBOX_STILL_RUNNING', 'a Windows Sandbox was still running after the build finished, so nothing it wrote was read or used: close it and run again'); }
    const { timedOut, notStarted, cancelled, seconds } = w;

    // collect, as untrusted data
    const status = readJson(path.join(output, 'status.json'), OUT_LIMITS.json); const controlsRaw = readJson(path.join(output, 'controls.json'), OUT_LIMITS.json);
    const controls = evaluateControls(controlsRaw, targets, offline); out.report.controls = controls;
    const allowedNames = new Set(Array.from(OUT_ALLOWED).concat(adv ? ADVERSARIAL_NAMES : []));
    const hyg = cleanOutput(output, allowedNames); const unexpected = hyg.removed.map((x) => x.name); out.report.unexpectedOutputs = unexpected.slice(0, 20); out.report.removedOutputs = hyg.removed.slice(0, 20); out.report.junkBytes = hyg.junkBytes;
    const after = { toolchain: fingerprint(toolchainRoot), canary: fileShaOrNull(targets.hostCanary), inputTree: treeShaOf(input) };
    const hostObserved = { toolchainUnchanged: after.toolchain === before.toolchain, hostCanaryUnchanged: after.canary === before.canary, readOnlyInputUnchanged: after.inputTree === before.inputTree, outputFolderIsPlain: isPlainDir(output), linksRemovedFromOutput: hyg.removed.filter((x) => x.kind === 'link').length };
    if (offline) { const ca = cache.validateTree(cachePaths.modules); hostObserved.offlineCacheUnchanged = ca.ok && ca.treeSha256 === cacheBefore.treeSha256; }
    hostObserved.ok = hostObserved.toolchainUnchanged && hostObserved.hostCanaryUnchanged && hostObserved.readOnlyInputUnchanged && hostObserved.outputFolderIsPlain && (!offline || hostObserved.offlineCacheUnchanged === true); out.report.hostObserved = hostObserved;
    const finish = (outcome, extra) => { try { pruneJobs(lab, keepJobs); } catch (_) { /* housekeeping only */ } const e = ledgerAppend(ledgerFile, Object.assign({ event: 'finished', runId, outcome, status: out.status, reason: out.reason || null, networking: offline ? 'off' : 'on', seconds, stages: stages.map((s) => ({ id: s.id, status: s.status })), controlsPass: controls.pass, hostObserved, junkBytes: hyg.junkBytes, unexpectedOutputs: unexpected.length }, extra || {})); out.ledger.finishedSeq = e.seq; out.ledger.verified = ledgerVerify(ledgerFile).ok; return out; };
    if (!hostObserved.ok) { done('failed', null, 'BOUNDARY_VIOLATION', 'the HOST saw a change it did not expect (toolchain, read-only input, host canary or output folder): the boundary did not hold for this run; the result is not used'); return finish('boundary_violation'); }
    if (cancelled) { done('failed', 'dependencyResolution', 'CANCELLED', 'cancelled; the Sandbox was stopped'); return finish('cancelled'); }
    if (timedOut || !status) { const code = notStarted ? 'SANDBOX_DID_NOT_START' : timedOut ? 'SANDBOX_TIMED_OUT' : 'NO_RESULT'; st('dependencyResolution').status = 'failed'; st('dependencyResolution').code = code; done('failed', 'dependencyResolution', code, notStarted ? 'Windows Sandbox did not start (is the Windows feature turned on?)' : timedOut ? 'no result within the time limit' : 'the Sandbox wrote no status'); return finish(notStarted ? 'did_not_start' : timedOut ? 'timeout' : 'no_result'); }
    const ex = {}; for (const s of (Array.isArray(status.stages) ? status.stages : [])) { if (s && typeof s.name === 'string') ex[s.name] = s; }
    const sec = (k) => (ex[k] && Number.isFinite(ex[k].seconds) ? ex[k].seconds * 1000 : null);
    const tail = (f) => { try { const b = readCapped(path.join(output, f), OUT_LIMITS.text); return b ? b.toString('utf8').slice(-1200).replace(/[A-Za-z]:\\[^\s]*/g, '[path]') : ''; } catch (_) { return ''; } };
    const net = (t) => /Could not (resolve|download|GET)|dl\.google\.com|repo\.maven|UnknownHost|Read timed out|Connect timed out/i.test(t);
    const notInCache = (t) => offline && /No cached version|offline mode|Could not resolve|Could not download|Cannot resolve|Could not GET|UnknownHost/i.test(t);   // offline: any resolution trouble means "not in the prepared cache"

    if (adv) { try { const b = readCapped(path.join(output, 'hostile-report.txt'), 64 * 1024); out.report.hostileReport = b ? b.toString('utf8') : null; } catch (_) { out.report.hostileReport = null; } }
    // dependency resolution
    { const s = st('dependencyResolution'); s.ms = sec('deps'); const e = ex.deps;
      if (!e || e.exit !== 0) { s.status = 'failed'; s.code = e && e.timedOut ? 'TIMED_OUT' : notInCache(tail('deps.err.txt') + tail('deps.out.txt')) ? 'DEPENDENCY_NOT_IN_OFFLINE_CACHE' : net(tail('deps.err.txt') + tail('deps.out.txt')) ? 'GRADLE_DEPENDENCIES_UNAVAILABLE' : 'DEPENDENCY_RESOLUTION_FAILED'; s.tail = tail('deps.err.txt'); done('failed', 'dependencyResolution', s.code); return finish('stage_failed'); }
      let text = ''; try { const b = readCapped(path.join(output, 'deps.out.txt'), OUT_LIMITS.text); text = b ? b.toString('utf8') : ''; } catch (_) { /* none */ }
      const res = policy.parseResolution(text); out.report.resolution = res;
      if (res.unresolved > 0 || res.count === 0) { s.status = 'failed'; s.code = res.count === 0 ? 'NO_DEPENDENCIES_REPORTED' : offline ? 'DEPENDENCY_NOT_IN_OFFLINE_CACHE' : 'DEPENDENCY_UNRESOLVED'; done('failed', 'dependencyResolution', s.code, offline && res.count > 0 ? res.unresolved + ' dependencies are not in the offline cache (or do not exist); nothing was downloaded because the VM has no network. Use the networked Sandbox build, or prepare a cache that covers them.' : null); return finish('stage_failed'); }
      s.status = 'passed'; s.dependencies = res.count; }
    { const s = st('build'); s.ms = sec('build'); const e = ex.build; if (!e || e.exit !== 0) { s.status = 'failed'; s.code = e && e.timedOut ? 'TIMED_OUT' : notInCache(tail('build.err.txt')) ? 'DEPENDENCY_NOT_IN_OFFLINE_CACHE' : 'ANDROID_BUILD_FAILED'; s.tail = tail('build.err.txt'); done('failed', 'build', s.code); return finish('stage_failed'); } s.status = 'passed'; }
    { const s = st('unitTests'); s.ms = sec('tests'); const e = ex.tests; const tc = isPlainDir(path.join(output, 'test-results')) ? testCountsFromDir(path.join(output, 'test-results')) : { suites: 0, tests: 0, failures: 0, errors: 0, skipped: 0 }; out.report.unitTests = tc;
      if (!e || e.exit !== 0) { s.status = 'failed'; s.code = e && e.timedOut ? 'TIMED_OUT' : 'UNIT_TESTS_FAILED'; s.tests = tc.tests; s.failures = tc.failures + tc.errors; done('failed', 'unitTests', s.code); return finish('stage_failed'); }
      if (tc.tests === 0) { s.status = 'failed'; s.code = 'NO_TESTS_RAN'; done('failed', 'unitTests', 'NO_TESTS_RAN'); return finish('stage_failed'); } s.status = 'passed'; s.tests = tc.tests; s.failures = 0; }
    { const s = st('apkInspection'); const apk = path.join(output, 'app-debug.apk'); let info = null;
      try { const buf0 = safeReadFile(apk, OUT_LIMITS.apk, o.readHooks); if (!buf0) info = { ok: false, code: 'APK_MISSING' }; else if (buf0.length < 1024) info = { ok: false, code: 'APK_SIZE_IMPLAUSIBLE' }; else { const buf = buf0; const stt = { size: buf.length }; const z = listZip(buf); if (!z.ok) info = { ok: false, code: 'APK_NOT_A_VALID_ZIP' }; else { const miss = ['AndroidManifest.xml', 'classes.dex'].filter((n) => z.names.indexOf(n) < 0); info = { ok: miss.length === 0, code: miss.length ? 'APK_INCOMPLETE' : null, bytes: stt.size, sha256: sha256(buf), buf }; } } } catch (_) { info = { ok: false, code: 'APK_MISSING' }; }
      if (!info.ok) { s.status = 'failed'; s.code = info.code; done('failed', 'apkInspection', info.code); return finish('stage_failed'); }
      const sig = signing.apkSigningInfo(info.buf); out.report.signing = sig.ok ? { certSha256: sig.certSha256 || null, signingBlockSha256: sig.block.sha256, contentDigest: sig.contentDigest || null, schemes: sig.schemes, fixtureId: repro ? fixture.id : null, matchesFixture: repro ? sig.certSha256 === fixture.certSha256 : null } : { ok: false, reason: sig.reason };
      if (repro && !(sig.ok && sig.certSha256 === fixture.certSha256)) { s.status = 'failed'; s.code = 'SIGNING_FIXTURE_MISMATCH'; done('failed', 'apkInspection', 'SIGNING_FIXTURE_MISMATCH', 'the APK was not signed with the reproducibility test key; the result is not used'); return finish('stage_failed', { signingCertSha256: sig.ok ? sig.certSha256 || null : null }); }
      fs.writeFileSync(path.join(result, 'app-debug.apk'), info.buf); out.report.apk = { bytes: info.bytes, sha256: info.sha256, output: 'sandbox-lab/jobs/' + runId + '/result/app-debug.apk' }; Object.defineProperty(out, 'apkPath', { enumerable: false, value: path.join(result, 'app-debug.apk') });
      s.status = 'passed'; s.bytes = info.bytes; s.sha256 = info.sha256; }
    if (!controls.pass) { done('failed', null, 'SANDBOX_CONTROLS_FAILED', 'the build ran, but a negative control inside the Sandbox failed: the boundary cannot be relied on for this run'); return finish('controls_failed', { apkSha256: out.report.apk.sha256 }); }
    done('passed', null, null, (adv ? 'ADVERSARIAL LAB RUN. ' : '') + 'built and unit-tested inside Windows Sandbox' + (offline ? ' with NO network (dependencies came from the prepared offline cache)' : '') + (repro ? ' [reproducibility experiment: signed with the PUBLIC debug test key, which proves nothing about who built it]' : '') + '; the APK was read back as untrusted data and hash-checked; this is NOT a test of the app\'s behaviour');
    return finish('ok', { apkSha256: out.report.apk.sha256, apkBytes: out.report.apk.bytes, dependencies: out.report.resolution.count, tests: out.report.unitTests.tests, signingCertSha256: out.report.signing.certSha256 || null, signingBlockSha256: out.report.signing.signingBlockSha256 || null, apkContentDigest: out.report.signing.contentDigest || null, signingFixtureId: repro ? fixture.id : null });
  }
  /* A14: prepare the offline cache. An APP-OWNED template project (not the user's) is built in a Sandbox that HAS network; the host then validates what came back (plain files, fixed layout,
   * SHA-1 folder names, caps) and keeps it. Same boundary rules as a build: controls, host-observed toolchain / canary / input, output hygiene, ledger entries before and after. */
  async function prepareCache(req) {
    const r = req || {}; const runId = 'sbx_' + crypto.randomBytes(6).toString('hex');
    const stages = ['toolchain', 'templateBuild', 'cacheValidation'].map((id) => ({ id, status: 'pending' })); const st = (id) => stages.find((s) => s.id === id);
    const out = { runId, kind: 'cache-prepare', status: 'running', label: LABEL_PREPARE, isolation: 'WINDOWS_SANDBOX', networking: 'on', stages, report: {} };
    const done = (status, stage, code, note) => { for (const s of stages) { if (s.status === 'pending') s.status = 'skipped'; } Object.assign(out, { status, failedStage: stage || null, reason: code || null, note: note || null }); return out; };
    const diag = (o.diagnose || doctor.diagnose)({ root: toolchainRoot, env: {}, projectDir: cache.TEMPLATE_DIR });
    if (!diag.ready) { st('toolchain').status = 'blocked'; st('toolchain').code = diag.blocker; return done('blocked', 'toolchain', diag.blocker, 'the pinned toolchain is not complete; no Sandbox was started'); }
    st('toolchain').status = 'passed';
    const pol = policy.checkProject(cache.TEMPLATE_DIR); if (!pol.ok) { st('templateBuild').status = 'blocked'; return done('blocked', 'templateBuild', 'TEMPLATE_POLICY', 'the app-owned template failed the dependency-source scan; no Sandbox was started'); }
    if (!fs.existsSync(driver)) return done('failed', 'toolchain', 'DRIVER_MISSING', 'the Sandbox driver script is missing');
    { const ta = auditToolchainMaps(toolchainRoot); if (!ta.ok) { st('toolchain').status = 'blocked'; st('toolchain').code = 'TOOLCHAIN_MAPPING_REFUSED'; return done('blocked', 'toolchain', 'TOOLCHAIN_MAPPING_REFUSED', 'a build-tool folder that would be shown to the Sandbox failed the host check (' + ta.reason + ': ' + ta.detail + '); no Sandbox was started'); } }
    const job = path.join(lab, 'jobs', runId); const input = path.join(job, 'in'); const output = path.join(job, 'out');
    fs.mkdirSync(output, { recursive: true });
    const snap = snapshot(cache.TEMPLATE_DIR, path.join(input, 'project')); if (!snap.ok) { st('templateBuild').status = 'blocked'; return done('blocked', 'templateBuild', snap.refused.code, 'the template could not be copied into a job'); }
    fs.copyFileSync(driver, path.join(input, 'run-build.ps1'));
    const targets = { hostCanary: r.hostCanary || ensureCanary(lab), hostProjectsFolder: r.hostProjectsFolder || path.dirname(lab), hostUserProfile: r.hostUserProfile || process.env.USERPROFILE || 'C:\\Users\\' + hostUser, hostToolchainPath: toolchainRoot, hostUserName: hostUser, mode: 'prepare' };
    fs.writeFileSync(path.join(input, 'targets.json'), JSON.stringify(targets));
    const before = { toolchain: fingerprint(toolchainRoot), canary: fileShaOrNull(targets.hostCanary), inputTree: treeShaOf(input) };
    const wsbFile = path.join(job, 'job.wsb'); const wsbAudit = writeAuditedWsb(wsbFile, { toolchainRoot, input, output, networking: 'Enable', cache: null });
    if (!wsbAudit.ok) return done('failed', 'toolchain', wsbAudit.reason, 'the Sandbox configuration the host wrote is not the approved one (' + wsbAudit.detail + '); nothing was started');
    const tplSha = cache.templateSha256();
    const started = ledgerAppend(ledgerFile, { event: 'cache_prepare_started', runId, sandbox: { wsbSha256: sha256File(wsbFile), networking: 'Enable', clipboard: 'Disable', printers: 'Disable', audioVideo: 'Disable', vGpu: 'Disable', mapped: mappingOf(false).map((m, i) => Object.assign({ host: hostDirsOf(toolchainRoot, input, output, null)[i] }, m)) }, command: 'powershell -File C:\\sbx\\in\\run-build.ps1 (mode=prepare)', driverSha256: sha256File(path.join(input, 'run-build.ps1')), provenance: getProvenance(), buildConfig: { networking: 'Enable', offline: false, reproducibilityMode: false, variant: 'debug', gradleCommands: ['template build (app-owned)'], gradleFlags: ['-q', '--console=plain', '--no-daemon'] }, templateSha256: tplSha, hostObservedBefore: { toolchainFingerprint: before.toolchain, canarySha256: before.canary, inputTreeSha256: before.inputTree }, toolchain: { matrix: diag.matrix } });
    out.ledger = { file: path.relative(lab, ledgerFile), startedSeq: started.seq };
    if (typeof r.onPhase === 'function') { try { r.onPhase('sandbox-started'); } catch (_) { /* a listener must not break the run */ } }
    const w = await launchAndWait(wsbFile, output, r);
    if (w.launchError) { ledgerAppend(ledgerFile, { event: 'cache_prepare_finished', runId, outcome: 'launch_failed', code: w.launchError && w.launchError.code || 'ERROR' }); st('templateBuild').status = 'failed'; return done('failed', 'templateBuild', 'SANDBOX_LAUNCH_FAILED', 'Windows Sandbox could not be started'); }
    if (!w.vmGone) { ledgerAppend(ledgerFile, { event: 'cache_prepare_finished', runId, outcome: 'vm_still_running' }); st('templateBuild').status = 'failed'; return done('failed', 'templateBuild', 'SANDBOX_STILL_RUNNING', 'a Windows Sandbox was still running after the preparation finished, so nothing it wrote was read or kept: close it and run again'); }
    const status = readJson(path.join(output, 'status.json'), OUT_LIMITS.json); const controlsRaw = readJson(path.join(output, 'controls.json'), OUT_LIMITS.json);
    const controls = evaluateControls(controlsRaw, targets, false); out.report.controls = controls;
    const hyg = cleanOutput(output, new Set(Array.from(OUT_ALLOWED).concat(['modules-2']))); out.report.junkBytes = hyg.junkBytes; out.report.unexpectedOutputs = hyg.removed.map((x) => x.name).slice(0, 20);
    const after = { toolchain: fingerprint(toolchainRoot), canary: fileShaOrNull(targets.hostCanary), inputTree: treeShaOf(input) };
    const hostObserved = { toolchainUnchanged: after.toolchain === before.toolchain, hostCanaryUnchanged: after.canary === before.canary, readOnlyInputUnchanged: after.inputTree === before.inputTree, outputFolderIsPlain: isPlainDir(output), linksRemovedFromOutput: hyg.removed.filter((x) => x.kind === 'link').length };
    hostObserved.ok = hostObserved.toolchainUnchanged && hostObserved.hostCanaryUnchanged && hostObserved.readOnlyInputUnchanged && hostObserved.outputFolderIsPlain; out.report.hostObserved = hostObserved;
    const finish = (outcome, extra) => { try { pruneJobs(lab, keepJobs); } catch (_) { /* housekeeping */ } const e = ledgerAppend(ledgerFile, Object.assign({ event: 'cache_prepare_finished', runId, outcome, status: out.status, reason: out.reason || null, seconds: w.seconds, controlsPass: controls.pass, hostObserved, junkBytes: hyg.junkBytes, unexpectedOutputs: hyg.removed.length, templateSha256: tplSha }, extra || {})); out.ledger.finishedSeq = e.seq; out.ledger.verified = ledgerVerify(ledgerFile).ok; return out; };
    if (!hostObserved.ok) { st('templateBuild').status = 'failed'; done('failed', null, 'BOUNDARY_VIOLATION', 'the HOST saw a change it did not expect: the result is not used and nothing was kept'); return finish('boundary_violation'); }
    if (w.cancelled) { st('templateBuild').status = 'failed'; done('failed', 'templateBuild', 'CANCELLED', 'cancelled; nothing was kept'); return finish('cancelled'); }
    if (w.timedOut || !status) { const code = w.notStarted ? 'SANDBOX_DID_NOT_START' : w.timedOut ? 'SANDBOX_TIMED_OUT' : 'NO_RESULT'; st('templateBuild').status = 'failed'; st('templateBuild').code = code; done('failed', 'templateBuild', code, w.notStarted ? 'Windows Sandbox did not start (is the Windows feature turned on?)' : 'no result; nothing was kept'); return finish(w.notStarted ? 'did_not_start' : 'no_result'); }
    const exits = (Array.isArray(status.stages) ? status.stages : []).filter((s) => s && typeof s.name === 'string');
    const ok3 = ['deps', 'build', 'tests'].every((n) => exits.some((s) => s.name === n && s.exit === 0));
    if (!ok3) { st('templateBuild').status = 'failed'; st('templateBuild').code = 'TEMPLATE_BUILD_FAILED'; done('failed', 'templateBuild', 'TEMPLATE_BUILD_FAILED', 'the template did not build in the Sandbox; nothing was kept'); return finish('stage_failed'); }
    st('templateBuild').status = 'passed';
    if (!controls.pass) { st('cacheValidation').status = 'failed'; st('cacheValidation').code = 'SANDBOX_CONTROLS_FAILED'; done('failed', 'cacheValidation', 'SANDBOX_CONTROLS_FAILED', 'a negative control inside the Sandbox failed: nothing was kept'); return finish('controls_failed'); }
    const mod = path.join(output, 'modules-2');
    if (!isPlainDir(mod)) { st('cacheValidation').status = 'failed'; st('cacheValidation').code = 'CACHE_MISSING'; done('failed', 'cacheValidation', 'CACHE_MISSING', 'the Sandbox returned no dependency cache'); return finish('no_cache'); }
    const cm = cache.commit(lab, mod, { matrix: diag.matrix, templateSha256: tplSha, runId });
    if (!cm.ok) { st('cacheValidation').status = 'failed'; st('cacheValidation').code = cm.reason; done('failed', 'cacheValidation', cm.reason, 'the returned cache failed the host check (' + (cm.detail || cm.reason) + '); nothing was kept'); return finish('cache_rejected', { cacheReason: cm.reason }); }
    st('cacheValidation').status = 'passed'; out.report.cache = { files: cm.files, bytes: cm.bytes, treeSha256: cm.treeSha256 };
    done('passed', null, null, 'the offline dependency cache was prepared from the app-owned template and checked by the host (plain files, fixed layout, SHA-1 folder names)');
    return finish('cache_prepared', { cacheTreeSha256: cm.treeSha256, cacheFiles: cm.files, cacheBytes: cm.bytes });
  }
  return { run, prepareCache, cacheSummary: () => cache.summary(lab), ledgerFile, internal: { snapshot } };
}

module.exports = { ensureCanary, pruneJobs, fingerprint, treeShaOf, cleanOutput, LABEL, LABEL_OFFLINE, LABEL_PREPARE, MAPPING, mappingOf, confirmSandboxRecord, safeReadFile, sandboxProcessNames, TOOLCHAIN_PARTS, toolchainMaps, auditToolchainMaps, auditWsb, parseWsbMappings, hostDirsOf, createSandboxBuilder, ledgerAppend, ledgerVerify, snapshot, wsbXml, evaluateControls, testCountsFromDir };

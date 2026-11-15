'use strict';
/* Approved provisioning of the Android toolchain (A2). Every step that downloads, installs, accepts or deletes needs its OWN native approval
 * (fail-closed: native-confirm.js) built here from the pinned manifest, never from the page:
 *   install(id)        one pinned archive (JDK, command-line tools, Gradle): exact URL, host, byte size and SHA-256 shown; downloaded, size+hash checked,
 *                      unpacked by CodeSovereign's own strict extractor into a staging folder, laid out, verified; nothing from it is run;
 *   licencePrepare()   reads the SDK licence text with sdkmanager WITHOUT accepting it (every prompt answered "n"), keeps its SHA-256 for the page to show;
 *   packagesInstall()  the three pinned SDK packages through sdkmanager (Google's repository verifies each package; CodeSovereign cannot pin those). It asks TWO
 *                      separate approvals: the download, then the licence (bound to the text hash); "y" goes to sdkmanager only for the licence blocks that were shown;
 *   remove()           one action deleting only the fixed folders listed in the manifest, after a native approval; refuses links/junctions;
 *   adopt()            registers a hand-installed toolchain already sitting in the owned folder, so remove() can manage it.
 * Everything lives under one CodeSovereign-owned folder. No PATH, registry, service, firewall or Windows setting is touched; no admin rights; no
 * automatic action: nothing here runs unless a person asks and approves. A one-line record of every decision goes to the audit trail. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const doctorDefault = require('../android-doctor');
const { download: downloadDefault, sha256File } = require('./download');
const { extractZip } = require('./unzip');
const { createSdkRunner } = require('./sdk-runner');

const PKG_ITEM = { 'platform-tools': 'platform-tools', 'platforms;android-36': 'platform', 'build-tools;35.0.0': 'build-tools', 'emulator': 'emulator', 'system-images;android-36;google_apis;x86_64': 'system-image' };
const LICENCE_TTL_MS = 30 * 60 * 1000;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const mb = (n) => (n / (1024 * 1024)).toFixed(1) + ' MB';
const res = (status, o) => Object.assign({ status }, o || {});

function createProvisioner(deps) {
  const d = deps || {};
  const root = path.resolve(String(d.root || ''));
  if (!d.root || !path.isAbsolute(root) || root === path.parse(root).root) throw new Error('a toolchain folder is required');
  const manifest = d.manifest === undefined ? require('./manifest').defaultManifest() : d.manifest;
  const doctor = d.doctor || doctorDefault;
  const dl = d.download || downloadDefault;
  const unzip = d.unzip || extractZip;
  const now = d.now || Date.now;
  const sleep = d.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const retries = d.retries == null ? 3 : d.retries;
  const sdk = d.sdk || (manifest ? createSdkRunner({ root, packages: manifest.packages.concat(manifest.emulatorPackages || []) }) : null);
  const P = (...x) => path.join(root, ...x);
  let busy = false; let prepared = null;

  const emit = (action, detail) => { if (typeof d.audit === 'function') { try { d.audit(action, detail || {}); } catch (_) { /* an audit failure never changes what happened */ } } };
  const diag = () => doctor.diagnose({ root, env: {} });
  const item = (r, id) => r.items.find((i) => i.id === id);
  const ledgerFile = P('provision-ledger.json');
  const ledgerRead = () => { try { return JSON.parse(fs.readFileSync(ledgerFile, 'utf8')); } catch (_) { return null; } };
  function ledgerWrite(l) { fs.mkdirSync(root, { recursive: true }); const t = ledgerFile + '.tmp'; fs.writeFileSync(t, JSON.stringify(l, null, 1)); fs.renameSync(t, ledgerFile); }
  const ledger = () => ledgerRead() || { version: 1, createdAt: new Date(now()).toISOString(), items: {}, licence: null, packages: null, adopted: false };

  // a native approval; ONLY { granted: true } counts, anything else (including a thrown error) is a denial
  async function ask(title, message, detail) {
    if (typeof d.confirm !== 'function') return { granted: false, evidence: { outcome: 'no_confirmation_available' } };
    let r; try { r = await d.confirm({ title, message, detail }); } catch (_) { r = { granted: false, evidence: { outcome: 'error' } }; }
    const granted = !!r && typeof r === 'object' && r.granted === true;
    return { granted, evidence: (r && r.evidence) || {} };
  }
  async function guarded(fn) {
    if (!manifest) return res('unsupported_host', { code: 'UNSUPPORTED_HOST', note: 'the pinned archives are Windows x64 builds' });
    if (busy) return res('blocked', { code: 'BUSY', note: 'another toolchain step is running' });
    busy = true; try { return await fn(); } finally { busy = false; }
  }
  const evid = (e) => ({ outcome: e.outcome || null, dialog: e.dialogId || null, elapsedMs: e.elapsedMs == null ? null : e.elapsedMs });
  const relTarget = (a) => path.join(root, ...a.target);

  function presence(r) {
    return { jdk: item(r, 'jdk').ok, 'cmdline-tools': item(r, 'cmdline-tools').ok, gradle: item(r, 'gradle').ok, licence: item(r, 'license').ok, packages: ['platform-tools', 'platform', 'build-tools'].every((k) => item(r, k).ok), emulator: item(r, 'emulator').ok && item(r, 'system-image').ok };
  }

  function plan() {
    if (!manifest) return res('unsupported_host', { code: 'UNSUPPORTED_HOST', root });
    const r = diag(); const have = presence(r); const l = ledgerRead();
    const items = manifest.order.map((id) => {
      const a = manifest.archives[id]; const cachedFile = P('_downloads', id, path.basename(new URL(a.url).pathname));
      let cached = false; try { cached = fs.statSync(cachedFile).size === a.bytes; } catch (_) { /* none */ }
      return { id, label: a.label, url: a.url, host: a.host, redirectHosts: a.redirectHosts.slice(), bytes: a.bytes, sha256: a.sha256, destination: path.relative(root, relTarget(a)), state: have[id] ? 'present' : 'missing', cachedDownload: cached };
    });
    return res('ok', { root, items, licence: { accepted: have.licence, termsUrl: manifest.termsUrl }, packages: { ids: manifest.packages.slice(), state: have.packages ? 'present' : 'missing', host: manifest.sdkHost, estimateMb: manifest.estimateMb },
      emulator: { ids: (manifest.emulatorPackages || []).slice(), state: have.emulator ? 'present' : 'missing', estimateMb: manifest.emulatorEstimateMb || 0 }, ready: r.ready, blockers: r.blockers, managed: !!l, adopted: !!(l && l.adopted) });
  }

  async function downloadWithRetry(a, dest, onProgress) {
    let last;
    for (let i = 0; i <= retries; i++) {
      try { return await dl({ url: a.url, host: a.host, redirectHosts: a.redirectHosts, bytes: a.bytes, sha256: a.sha256 }, { dest, onProgress, allowLocal: !!d.allowLocal, idleMs: d.idleMs }); }
      catch (e) { last = e; if (!e || !e.retryable || i === retries) break; emit('toolchain.retry', { attempt: i + 1, code: e.code }); await sleep(Math.min(30000, 2000 * (i + 1))); }
    }
    throw last;
  }

  async function install(id) {
    return guarded(async () => {
      const a = manifest.archives[String(id)];
      if (!a || !Object.prototype.hasOwnProperty.call(manifest.archives, String(id))) return res('blocked', { code: 'BAD_ITEM' });
      if (presence(diag())[a.id]) return res('present', { item: a.id });
      const finalDir = relTarget(a);
      if (fs.existsSync(finalDir)) return res('blocked', { code: 'TARGET_EXISTS', note: 'a folder is already there but is not a complete install; use "Remove toolchain" first (nothing is overwritten)' });
      const detail = [
        'What: ' + a.label, 'From: ' + a.url, 'Host: ' + a.host + (a.redirectHosts.length ? ' (it may redirect only to: ' + a.redirectHosts.filter((h) => h !== a.host).join(', ') + ')' : ' (no redirects allowed)'),
        'Size: ' + a.bytes + ' bytes (' + mb(a.bytes) + '), must match exactly', 'SHA-256, must match exactly:\n' + a.sha256,
        'Into: ' + finalDir, '',
        'CodeSovereign downloads it, checks the size and checksum (a file that differs is deleted and never used), unpacks it with its own strict extractor into a staging folder and moves it into place. Nothing from the download is run in this step.',
        'No PATH, registry, service or system setting is changed and no administrator rights are used. "Remove toolchain" deletes everything this installs.'
      ].join('\n');
      const ok = await ask('Download and install ' + a.label.split(' (')[0] + '?', 'Approve this download and install for ONE use with exactly these details?', detail);
      if (!ok.granted) { emit('toolchain.declined', Object.assign({ item: a.id }, evid(ok.evidence))); return res('declined', { item: a.id, outcome: ok.evidence.outcome || 'declined' }); }
      emit('toolchain.approved', Object.assign({ item: a.id, sha256: a.sha256.slice(0, 16), bytes: a.bytes }, evid(ok.evidence)));
      const stageRoot = P('_staging'); const stage = path.join(stageRoot, a.id + '-' + crypto.randomBytes(4).toString('hex'));
      try {
        const file = P('_downloads', a.id, path.basename(new URL(a.url).pathname));
        const got = await downloadWithRetry(a, file, d.onProgress ? (n) => d.onProgress({ item: a.id, received: n, total: a.bytes }) : null);
        emit('toolchain.downloaded', { item: a.id, bytes: got.bytes, sha256: got.sha256.slice(0, 16), reused: !!got.reused });
        await unzip(file, stage);
        const src = path.join(stage, a.top);
        if (!fs.existsSync(path.join(src, ...a.marker.split('/')))) throw Object.assign(new Error('the archive does not contain the expected files'), { code: 'INVALID_ARCHIVE_LAYOUT' });
        fs.mkdirSync(path.dirname(finalDir), { recursive: true });
        fs.renameSync(src, finalDir);
        const l = ledger(); l.items[a.id] = { installedAt: new Date(now()).toISOString(), url: a.url, bytes: a.bytes, sha256: a.sha256, destination: path.relative(root, finalDir) }; ledgerWrite(l);
        const verified = presence(diag())[a.id];
        emit(verified ? 'toolchain.installed' : 'toolchain.installed_unverified', { item: a.id });
        return res(verified ? 'installed' : 'installed_unverified', { item: a.id, bytes: got.bytes, sha256: got.sha256, reusedDownload: !!got.reused });
      } catch (e) {
        emit('toolchain.failed', { item: a.id, code: (e && e.code) || 'ERROR' });
        return res('failed', { item: a.id, code: (e && e.code) || 'ERROR', note: String((e && e.message) || e).slice(0, 200) });
      } finally { try { fs.rmSync(stage, { recursive: true, force: true }); } catch (_) { /* leftover staging is swept by remove() */ } }
    });
  }

  const sdkNeeds = (have) => (have.jdk && have['cmdline-tools'] ? null : res('blocked', { code: 'NEEDS_TOOLS', note: 'install the JDK and the command-line tools first' }));
  // two sets of SDK packages: the build set (A2) and the emulator set (A4); the page names one of the two words, never a package
  const setOf = (name) => (name === 'emulator' ? { name: 'emulator', ids: (manifest.emulatorPackages || []).slice(), est: manifest.emulatorEstimateMb || 0, key: 'emulatorPackages', what: 'the Android emulator and one system image' } : { name: 'build', ids: manifest.packages.slice(), est: manifest.estimateMb, key: 'packages', what: 'the Android SDK packages' });
  const missingPackages = (r, S) => (S || setOf('build')).ids.filter((p) => !item(r, PKG_ITEM[p]).ok);
  const setNeeds = (S, have) => (S.name === 'emulator' && !have.packages ? res('blocked', { code: 'NEEDS_SDK_PACKAGES', note: 'install the SDK packages for building first (the emulator needs adb)' }) : null);

  /* Reading the licence WITHOUT accepting it: sdkmanager is asked to install the missing packages and every "Accept? (y/N)" is answered "n". It then prints the
   * text of exactly the licence(s) those packages need and installs nothing. (`--licenses` is NOT used: with "n" it prints no text at all and covers eight licences.) */
  async function captureLicence(pkgs) {
    const r = await sdk.run(['--install'].concat(pkgs), { input: 'n\n'.repeat(12) });
    const out = String(r.stdout || '').replace(/\r/g, '');            // progress bars use bare carriage returns
    const blocks = []; const re = /License ([A-Za-z0-9_.-]{3,60}):\n-{5,}\n([\s\S]*?)\n-{5,}\nAccept\? \(y\/N\):/g; let m;
    while ((m = re.exec(out)) !== null && blocks.length < 8) blocks.push({ id: m[1], body: m[2].trim() });
    if (!blocks.length || blocks.some((b) => b.body.length < 200)) return { error: 'NO_LICENCE_TEXT' };
    const text = blocks.map((b) => 'License ' + b.id + ':\n' + b.body).join('\n\n').slice(0, 120000);
    return { text, sha256: sha(text), ids: blocks.map((b) => b.id), count: blocks.length };
  }

  async function licencePrepare(setName) {
    return guarded(async () => {
      const S = setOf(setName); const r0 = diag(); const have = presence(r0); const need = sdkNeeds(have) || setNeeds(S, have); if (need) return need;
      if (have.licence) return res('accepted', { termsUrl: manifest.termsUrl });
      const miss = missingPackages(r0, S); if (!miss.length) return res('accepted', { termsUrl: manifest.termsUrl });
      let c; try { c = await captureLicence(miss); } catch (e) { return res('failed', { code: (e && e.code) || 'ERROR' }); }
      if (c.error) return res('failed', { code: c.error });
      prepared = { sha256: c.sha256, text: c.text, ids: c.ids, count: c.count, at: now() };
      emit('toolchain.licence.prepared', { sha256: c.sha256.slice(0, 16), licences: c.ids });
      return res('prepared', { text: c.text, sha256: c.sha256, licences: c.ids, termsUrl: manifest.termsUrl });
    });
  }

  /* The SDK packages. If the licence is not accepted yet this asks TWO separate approvals, in this order: the download (exact packages, host, size), then the
   * licence (bound to the SHA-256 of the text the person was shown). sdkmanager is told "y" only once per licence block that was shown, and only if the text
   * is still byte-identical; any prompt it was not shown meets an end of input, which it treats as "not accepted". */
  async function packagesInstall(setName) {
    return guarded(async () => {
      const S = setOf(setName); const r0 = diag(); const have = presence(r0); const need = sdkNeeds(have) || setNeeds(S, have); if (need) return need;
      const missing = missingPackages(r0, S);
      if (!missing.length) return res('present');
      const needLicence = !have.licence;
      if (needLicence && (!prepared || now() - prepared.at > LICENCE_TTL_MS)) { prepared = null; return res('blocked', { code: 'PREPARE_FIRST', note: 'read the licence text in CodeSovereign first' }); }
      const detail = ['What: ' + missing.join(', '), 'From: ' + manifest.sdkHost + ' (Google\'s Android repository), fetched by sdkmanager', 'Size: about ' + S.est + ' MB in all (est.)' + (S.name === 'emulator' ? ' - this is a large download (the system image is 1 GB or more); sdkmanager shows the exact size as it runs' : ''),
        'Checks: sdkmanager verifies each package against the checksum in Google\'s repository file. CodeSovereign cannot pin these in advance, so unlike the archives they are not pinned here.',
        'Into: ' + P('sdk'), '', needLicence ? 'The SDK licence is asked separately, next. Nothing is accepted by approving this download.' : 'The SDK licence is already accepted.', 'Only the packages named above are requested. No PATH, registry or system setting is changed.'].join('\n');
      const ok = await ask('Download Android SDK packages?', 'Approve this download for ONE use with exactly these details?', detail);
      if (!ok.granted) { emit('toolchain.declined', Object.assign({ item: 'sdk-packages' }, evid(ok.evidence))); return res('declined', { outcome: ok.evidence.outcome || 'declined' }); }
      emit('toolchain.approved', Object.assign({ item: 'sdk-packages', packages: missing }, evid(ok.evidence)));
      let yes = ''; let acceptedSha = null;
      if (needLicence) {
        const ld = ['Accept the Android Software Development Kit License Agreement.', 'Licence(s): ' + prepared.ids.join(', '), 'Official terms: ' + manifest.termsUrl, 'Text read in CodeSovereign, SHA-256:\n' + prepared.sha256, '',
          'This is YOUR acceptance of those terms for the SDK packages you install. CodeSovereign only passes it on to Google\'s sdkmanager, and only if the licence text is still byte-for-byte the one shown to you. It is recorded in the audit trail.'].join('\n');
        const lk = await ask('Accept the Android SDK licence?', 'Do you accept the Android SDK License Agreement, exactly as shown in CodeSovereign?', ld);
        if (!lk.granted) { emit('toolchain.licence.declined', evid(lk.evidence)); return res('declined', { stage: 'licence', outcome: lk.evidence.outcome || 'declined' }); }
        const want = prepared; prepared = null;
        let again; try { again = await captureLicence(missing); } catch (e) { return res('failed', { code: (e && e.code) || 'ERROR' }); }
        if (!again.sha256 || again.sha256 !== want.sha256) { emit('toolchain.licence.changed', {}); return res('blocked', { code: 'LICENCE_CHANGED', note: 'the licence text is no longer the one you were shown; nothing was accepted' }); }
        yes = 'y\n'.repeat(want.count); acceptedSha = want.sha256;
        emit('toolchain.licence.approved', Object.assign({ sha256: want.sha256.slice(0, 16) }, evid(lk.evidence)));
      }
      let last = null;
      for (let i = 0; i <= retries; i++) {
        try { last = await sdk.run(['--install'].concat(missing), { input: item(diag(), 'license').ok ? '' : yes, timeoutMs: d.installTimeoutMs }); } catch (e) { emit('toolchain.failed', { item: 'sdk-packages', code: (e && e.code) || 'ERROR' }); return res('failed', { code: (e && e.code) || 'ERROR' }); }
        const r1 = diag(); if (!missingPackages(r1, S).length) break;
        if (i < retries) { emit('toolchain.retry', { attempt: i + 1, code: 'SDK_INSTALL_INCOMPLETE' }); await sleep(Math.min(30000, 2000 * (i + 1))); }
      }
      const r2 = diag(); const stillMissing = missingPackages(r2, S);
      const l = ledger(); if (needLicence && item(r2, 'license').ok) { l.licence = { acceptedAt: new Date(now()).toISOString(), textSha256: acceptedSha }; }
      if (needLicence && item(r2, 'license').ok) emit('toolchain.licence.accepted', {});
      if (stillMissing.length) { ledgerWrite(l); emit('toolchain.failed', { item: 'sdk-packages', code: 'SDK_INSTALL_INCOMPLETE', missing: stillMissing }); return res('failed', { code: 'SDK_INSTALL_INCOMPLETE', missing: stillMissing, note: last ? 'sdkmanager exited ' + last.code : '' }); }
      l[S.key] = { installedAt: new Date(now()).toISOString(), ids: S.ids.slice() }; ledgerWrite(l);
      emit('toolchain.packages.installed', { packages: S.ids, set: S.name });
      return res('installed', { packages: S.ids.slice(), set: S.name });
    });
  }


  const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch (_) { return false; } };

  async function remove() {
    return guarded(async () => {
      if (!fs.existsSync(root)) return res('nothing_to_remove');
      if (isLink(root)) return res('blocked', { code: 'LINK_REFUSED', note: 'the toolchain folder is a link' });
      if (!ledgerRead()) return res('blocked', { code: 'NOT_OURS', note: 'this folder was not set up by CodeSovereign (no ledger); register it with "adopt" first if it is yours' });
      const present = manifest.owned.filter((n) => fs.existsSync(P(n)));
      const links = present.filter((n) => isLink(P(n)));
      if (links.length) return res('blocked', { code: 'LINK_REFUSED', note: 'refusing to delete through a link: ' + links.join(', ') });
      const detail = ['This deletes, inside ' + root + ' ONLY:', present.length ? present.map((n) => '  • ' + n).join('\n') : '  (nothing but the install ledger)', '  • provision-ledger.json', '',
        'Nothing outside that folder is touched. Your projects, your own JDK/SDK elsewhere and all Windows settings stay as they are. The downloads are deleted too; installing again means downloading again.'].join('\n');
      const ok = await ask('Remove the Android toolchain?', 'Delete exactly these folders?', detail);
      if (!ok.granted) { emit('toolchain.declined', Object.assign({ item: 'remove' }, evid(ok.evidence))); return res('declined', { outcome: ok.evidence.outcome || 'declined' }); }
      const removed = [];
      try {
        for (const n of present) { fs.rmSync(P(n), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); removed.push(n); }
        fs.rmSync(ledgerFile, { force: true });
        for (const n of ['provision-ledger.json.tmp']) fs.rmSync(P(n), { force: true });
      } catch (e) { emit('toolchain.failed', { item: 'remove', code: (e && e.code) || 'ERROR', removed }); return res('failed', { code: (e && e.code) || 'ERROR', removed }); }
      try { fs.rmdirSync(root); } catch (_) { /* other files of the user stay; the folder is only removed when empty */ }
      emit('toolchain.removed', Object.assign({ removed }, evid(ok.evidence)));
      return res('removed', { removed });
    });
  }

  async function adopt() {
    return guarded(async () => {
      if (ledgerRead()) return res('present', { note: 'already managed' });
      const present = manifest.owned.filter((n) => fs.existsSync(P(n)));
      if (!present.length) return res('blocked', { code: 'NOTHING_TO_ADOPT' });
      if (isLink(root) || present.some((n) => isLink(P(n)))) return res('blocked', { code: 'LINK_REFUSED' });
      const detail = ['Register what is already in ' + root + ' as set up by CodeSovereign, so "Remove toolchain" can manage it:', present.map((n) => '  • ' + n).join('\n'), '',
        'Nothing is downloaded, changed or deleted by this. Its contents are NOT checked against the pinned checksums (it was installed by hand).'].join('\n');
      const ok = await ask('Manage the existing Android toolchain?', 'Register these folders?', detail);
      if (!ok.granted) { emit('toolchain.declined', Object.assign({ item: 'adopt' }, evid(ok.evidence))); return res('declined', { outcome: ok.evidence.outcome || 'declined' }); }
      const l = ledger(); l.adopted = true; l.adoptedAt = new Date(now()).toISOString(); l.adoptedFolders = present; ledgerWrite(l);
      emit('toolchain.adopted', { folders: present });
      return res('adopted', { folders: present });
    });
  }

  return { plan, install, licencePrepare, packagesInstall, remove, adopt, root, internal: { sha256File } };
}

module.exports = { createProvisioner, create: createProvisioner, get ipc() { return require('./ipc'); } };

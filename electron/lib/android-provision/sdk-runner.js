'use strict';
/* Runs Google's sdkmanager the one way the provisioner needs it: java.exe started DIRECTLY (no cmd.exe, no .bat, no shell), a fixed class path inside
 * the CodeSovereign-owned folder, a fixed argument vocabulary, a minimal environment, its own "user home" inside the owned folder (so nothing is
 * written to the real profile), a timeout and a cap on captured output. Arguments outside the vocabulary are refused before anything starts:
 *   --version | --install <package ids from the manifest>   (--sdk_root=<owned folder>/sdk is added here, never by the caller)
 * The caller supplies package ids only from the pinned manifest; a free-form id cannot get through. */
const path = require('path');
const fs = require('fs');
const cp = require('child_process');

const MAX_OUT = 256 * 1024;

function createSdkRunner({ root, packages, spawn, timeoutMs }) {
  const sp = spawn || cp.spawn;
  const allowedPackages = new Set(packages || []);
  const sdk = path.join(root, 'sdk');
  const toolsDir = path.join(sdk, 'cmdline-tools', 'latest');
  const javaHome = path.join(root, 'jdk-17');
  const userHome = path.join(root, 'android-user');

  function check(args) {
    if (!Array.isArray(args) || !args.length) throw Object.assign(new Error('no arguments'), { code: 'BAD_ARG' });
    const a = args.slice();
    if (a.length === 1 && a[0] === '--version') return a;
    if (a[0] === '--install' && a.length >= 2 && a.slice(1).every((x) => allowedPackages.has(x))) return a;
    throw Object.assign(new Error('argument not allowed'), { code: 'BAD_ARG' });
  }

  function javaExe() { for (const n of ['java.exe', 'java']) { const f = path.join(javaHome, 'bin', n); if (fs.existsSync(f)) return f; } return null; }

  function run(args, o) {
    o = o || {};
    return new Promise((resolve, reject) => {
      let checked; try { checked = check(args); } catch (e) { return reject(e); }
      const java = javaExe(); const jar = path.join(toolsDir, 'lib', 'sdkmanager-classpath.jar');
      if (!java || !fs.existsSync(jar)) return reject(Object.assign(new Error('JDK or command-line tools are not installed'), { code: 'NEEDS_TOOLS' }));
      fs.mkdirSync(userHome, { recursive: true });
      const env = { JAVA_HOME: javaHome, SystemRoot: process.env.SystemRoot || '', TEMP: process.env.TEMP || '', TMP: process.env.TMP || '', USERPROFILE: userHome, HOME: userHome, ANDROID_USER_HOME: userHome, ANDROID_SDK_HOME: userHome };
      const argv = ['-Dcom.android.sdklib.toolsdir=' + toolsDir, '-Duser.home=' + userHome, '-classpath', jar, 'com.android.sdklib.tool.sdkmanager.SdkManagerCli', '--sdk_root=' + sdk].concat(checked);
      let child;
      try { child = sp(java, argv, { env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return reject(e); }
      let out = '', err = '', timedOut = false;
      const cap = (s, c) => (s.length >= MAX_OUT ? s : s + String(c).slice(0, MAX_OUT - s.length));
      child.stdout.on('data', (c) => { out = cap(out, c); });
      child.stderr.on('data', (c) => { err = cap(err, c); });
      const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch (_) { /* gone */ } }, o.timeoutMs || timeoutMs || 20 * 60 * 1000);
      if (o.signal) o.signal.addEventListener('abort', () => { try { child.kill(); } catch (_) { /* gone */ } });
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout: out, stderr: err, timedOut }); });
      child.stdin.on('error', () => { /* the tool may exit before reading everything */ });
      try { child.stdin.end(o.input == null ? '' : String(o.input)); } catch (_) { /* */ }
    });
  }
  return { run, check };
}

module.exports = { createSdkRunner };

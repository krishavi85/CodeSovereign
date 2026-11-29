'use strict';
/*
 * Minimal test runner — no dependencies.
 *   node test/run.js            run every *.test.js in test/
 *   node test/run.js proc       run only test/proc.test.js
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

// CI's Windows temp folder is a short alias (C:\Users\RUNNER~1\...) and the product refuses such names on purpose, so tests (and the
// processes they start) work in the folder's real, long name.
try { const real = fs.realpathSync.native(os.tmpdir()); for (const k of ['TEMP', 'TMP', 'TMPDIR']) process.env[k] = real; } catch (_) { /* keep what the system gave */ }

let pass = 0, fail = 0;
const failures = [];

function record(ok, name, extra) {
  if (ok) { pass++; process.stdout.write('  ✓ ' + name + '\n'); }
  else { fail++; failures.push(name); process.stdout.write('  ✗ ' + name + (extra ? '  ' + extra : '') + '\n'); }
}

const t = {
  ok(name, cond) { record(!!cond, name); },
  equal(name, actual, expected) {
    record(actual === expected, name, actual === expected ? '' : `(got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
  },
  notEqual(name, actual, expected) {
    record(actual !== expected, name, actual !== expected ? '' : `(got ${JSON.stringify(actual)}, did not want it)`);
  },
  deepEqual(name, actual, expected) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected);
    record(a === e, name, a === e ? '' : `(got ${a}, want ${e})`);
  },
  async throwsAsync(name, fn) {
    try { await fn(); record(false, name, '(did not throw)'); }
    catch { record(true, name); }
  },
  match(name, str, re) {
    const ok = re.test(String(str));
    record(ok, name, ok ? '' : `(no match for ${re} in ${JSON.stringify(String(str).slice(0, 120))})`);
  },
  doesNotMatch(name, str, re) {
    const ok = !re.test(String(str));
    record(ok, name, ok ? '' : `(unexpected match for ${re})`);
  }
};

// A test file whose promise never settles leaves nothing on the event loop, so
// Node would exit 0 and silently skip the rest. Treat that as a failure.
let finished = false, currentFile = null;
process.on('exit', (code) => {
  if (!finished && code === 0) {
    console.error('\n[run] test run ended before it finished — a promise in ' + currentFile + ' never settled (a hung await?)');
    process.exitCode = 1;
  }
});

(async () => {
  const only = process.argv[2];
  const dir = __dirname;
  const files = fs.readdirSync(dir)
    .filter((f) => f.endsWith('.test.js'))
    .filter((f) => !only || f.includes(only))
    .sort();

  if (!files.length) { console.error('no test files matched'); process.exit(1); }

  for (const f of files) {
    console.log('\n' + f);
    currentFile = f;
    try {
      await require(path.join(dir, f))(t);
    } catch (e) {
      fail++; failures.push(f + ' (threw)');
      console.error('  ! ' + (e && e.stack || e));
    }
  }

  finished = true;
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('failed: ' + failures.join(', ')); process.exit(1); }
})();

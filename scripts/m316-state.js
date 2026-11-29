'use strict';
/* M3.16 state snapshot and comparison for the DISPOSABLE-VM rehearsal. READ-ONLY: it changes nothing on the machine it runs on.
 *
 *   node scripts/m316-state.js --plan                     print the commands it would run (spawns nothing; safe anywhere)
 *   node scripts/m316-state.js --capture <outdir> <label> capture state into <outdir>/<label>.json   (refused unless the VM guard passes)
 *   node scripts/m316-state.js --diff <a.json> <b.json> [--expect-account Name]   compare two captures; exit 1 on any unexpected difference
 *
 * VM guard (every capture): the machine must report a hypervisor guest model AND carry the marker file C:\M316-DISPOSABLE-VM.marker that the person
 * who built the VM created by hand, AND the host name must not be listed in M316_FORBIDDEN_HOSTS. A primary laptop has none of these, so the capture
 * refuses there. The guard is a safety net against running the rehearsal on the wrong machine; it is not a security boundary.
 *
 * Commands: fixed list of read-only verbs, each matched against an allow-list before it runs (no net user /add, icacls /grant, schtasks /create, ...). */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const crypto = require('crypto');

const MARKER = 'C:\\M316-DISPOSABLE-VM.marker';
const VM_MODEL = /virtual machine|vmware|virtualbox|kvm|qemu|hvm domu|parallels/i;
const ACL_PATHS = ['C:\\', 'C:\\Program Files', 'C:\\Program Files\\CodeSovereign', 'C:\\ProgramData', 'C:\\ProgramData\\CodeSovereign', 'C:\\Users', 'C:\\Windows\\Tasks', 'C:\\Windows\\System32\\config', 'C:\\CodeSovereignBroker', 'C:\\CodeSovereignSentinel-default'];

// [section, exe, args]. Every entry is read-only; the allow-list below is checked again at run time.
const COMMANDS = [
  ['os', 'cmd', ['/c', 'ver']],
  ['users', 'net', ['user']],
  ['groups', 'net', ['localgroup']],
  ['group-administrators', 'net', ['localgroup', 'Administrators']],
  ['group-users', 'net', ['localgroup', 'Users']],
  ['rights', 'secedit', ['/export', '/cfg', '{OUT}.rights.inf', '/areas', 'USER_RIGHTS']],
  ['tasks', 'schtasks', ['/query', '/fo', 'csv', '/v']],
  ['firewall-rules', 'netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=all', 'verbose']],
  ['firewall-profiles', 'netsh', ['advfirewall', 'show', 'allprofiles']],
  ['listening', 'netstat', ['-ano', '-p', 'TCP']],
  ['services', 'sc', ['query', 'type=', 'service', 'state=', 'all']],
  ...ACL_PATHS.map((p) => ['acl:' + p, 'icacls', [p]])
];
const BAD_ICACLS = /\/(?:grant|deny|remove|setowner|reset|save|restore|inheritance|setintegritylevel|substitute)/i;
const ALLOW = {
  cmd: (a) => a.join(' ') === '/c ver',
  net: (a) => (a[0] === 'user' && a.length <= 2) || (a[0] === 'localgroup' && a.length <= 2),
  secedit: (a) => a[0] === '/export' && a.includes('USER_RIGHTS') && !a.includes('/configure'),
  schtasks: (a) => a[0] === '/query' && !a.some((x) => /^\/(?:create|delete|change|run|end)/i.test(x)),
  netsh: (a) => /^advfirewall (?:firewall show rule|show allprofiles)/i.test(a.join(' ')),
  netstat: (a) => a.join(' ') === '-ano -p TCP',
  sc: (a) => a[0] === 'query',
  icacls: (a) => a.length === 1 && !BAD_ICACLS.test(a[0])
};

function guard(env) {
  env = env || {};
  const why = [];
  if (env.platform !== 'win32') why.push('not Windows');
  if (!VM_MODEL.test(String(env.model || ''))) why.push('the machine model "' + (env.model || 'unknown') + '" is not a hypervisor guest');
  if (!env.markerPresent) why.push('marker file ' + MARKER + ' is missing (create it by hand inside the disposable VM)');
  const forbidden = String(env.forbiddenHosts || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (forbidden.includes(String(env.hostname || '').toLowerCase())) why.push('host name is on the M316_FORBIDDEN_HOSTS list');
  return { ok: why.length === 0, why };
}

function allowed(exe, args) { return Object.prototype.hasOwnProperty.call(ALLOW, exe) && ALLOW[exe](args); }

function hostEnv() {
  let model = '';
  if (process.platform === 'win32') {
    const r = cp.spawnSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_ComputerSystem).Model'], { encoding: 'utf8', timeout: 15000 });
    model = String(r.stdout || '').trim();
  }
  return { platform: process.platform, model, markerPresent: fs.existsSync(MARKER), hostname: os.hostname(), forbiddenHosts: process.env.M316_FORBIDDEN_HOSTS };
}

function capture(outDir, label, o) {
  o = o || {};
  const env = o.env || hostEnv();
  const g = guard(env);
  if (!g.ok) { const e = new Error('Refusing to capture: ' + g.why.join('; ')); e.code = 'M316_GUARD'; throw e; }
  const run = o.run || ((exe, args) => { const r = cp.spawnSync(exe, args, { encoding: 'utf8', timeout: 60000, windowsHide: true }); return { status: r.status, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') }; });
  fs.mkdirSync(outDir, { recursive: true });
  const base = path.join(outDir, label);
  const sections = {};
  for (const [name, exe, rawArgs] of COMMANDS) {
    const args = rawArgs.map((a) => a.replace('{OUT}', base));
    if (!allowed(exe, args)) throw new Error('command not on the read-only allow-list: ' + exe + ' ' + args.join(' '));
    const r = run(exe, args);
    let text = r.stdout;
    if (name === 'rights') { try { text = fs.readFileSync(base + '.rights.inf', 'utf16le'); } catch { text = r.stderr || 'secedit export unavailable (needs an elevated prompt inside the VM)'; } }
    sections[name] = { status: r.status, lines: normalize(text), sha256: crypto.createHash('sha256').update(text).digest('hex') };
  }
  const doc = { label, capturedAt: new Date().toISOString(), host: env.hostname, model: env.model, sections };
  fs.writeFileSync(base + '.json', JSON.stringify(doc, null, 2));
  return doc;
}

// drop volatile noise (timestamps, PIDs and ports of ephemeral connections are kept: a changed listener IS a difference) and blank lines
function normalize(text) {
  return String(text).split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() && !/^\s*(?:Next Run Time|Last Run Time|Last Result)\b/i.test(l) && !/^\s*"[^"]*","\d{1,2}\/\d{1,2}\/\d{2,4}/.test(l));
}

// Compare two captures. expect = { account: 'CodeSovereignBroker', tasks: [...], rules: [...] } names that MAY appear (added) or disappear (removed).
// Returns { expected: [...], unexpected: [...] }. A line is "expected" only if it mentions an expected name; everything else is unexpected.
function diff(a, b, expect) {
  expect = expect || {};
  const names = [expect.account, ...(expect.tasks || []), ...(expect.rules || []), ...(expect.paths || [])].filter(Boolean).map((s) => s.toLowerCase());
  const out = { expected: [], unexpected: [] };
  const secs = new Set([...Object.keys(a.sections || {}), ...Object.keys(b.sections || {})]);
  const FOUR = ['SeBatchLogonRight', 'SeDenyInteractiveLogonRight', 'SeDenyRemoteInteractiveLogonRight', 'SeDenyNetworkLogonRight'];
  // the broker account must NEVER be an expected member of Administrators (or Remote Desktop Users): any change there is always reported as unexpected
  const NEVER = new Set(['group-administrators']);
  // rights lines hold SIDs, not names: with expect.sid, a line that differs only by this SID, in one of the four rights, is expected
  const stripSid = (l) => (expect.sid ? l.replace(new RegExp('\\*?' + expect.sid.replace(/[-]/g, '\\-') + ',?', 'g'), '').replace(/,\s*$/, '').replace(/=\s*,/, '= ') : l);
  for (const s of secs) {
    let A = ((a.sections || {})[s] || { lines: [] }).lines, B = ((b.sections || {})[s] || { lines: [] }).lines;
    const isRights = s === 'rights' && expect.sid;
    const sidOnly = (l, other) => isRights && FOUR.some((r) => l.startsWith(r)) && other.some((o) => stripSid(o).trim() === stripSid(l).trim());
    const SA = new Set(A), SB = new Set(B);
    const mark = (l, other, ch) => {
      const exp = !NEVER.has(s) && (names.some((n) => l.toLowerCase().includes(n)) || sidOnly(l, other));
      (exp ? out.expected : out.unexpected).push({ section: s, change: ch, line: l });
    };
    for (const l of B) if (!SA.has(l)) mark(l, A, '+');
    for (const l of A) if (!SB.has(l)) mark(l, B, '-');
  }
  return out;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === '--plan') { for (const [n, exe, args] of COMMANDS) console.log(n.padEnd(40) + exe + ' ' + args.join(' ')); console.log('\nguard: ' + JSON.stringify(guard(hostEnv()))); return 0; }
  if (cmd === '--capture') {
    try { const d = capture(rest[0] || 'm316-evidence', rest[1] || 'snapshot'); console.log('captured ' + Object.keys(d.sections).length + ' sections'); return 0; }
    catch (e) { console.error(e.message); return e.code === 'M316_GUARD' ? 2 : 1; }
  }
  if (cmd === '--diff') {
    const i = rest.indexOf('--expect-account');
    const expect = i >= 0 ? { account: rest[i + 1], tasks: [rest[i + 1], rest[i + 1] + 'Probe'], rules: ['CodeSovereignBroker-block-outbound'], paths: ['CodeSovereign'] } : {};
    const d = diff(JSON.parse(fs.readFileSync(rest[0], 'utf8')), JSON.parse(fs.readFileSync(rest[1], 'utf8')), expect);
    console.log(JSON.stringify(d, null, 2));
    return d.unexpected.length ? 1 : 0;
  }
  console.error('usage: --plan | --capture <outdir> <label> | --diff <a.json> <b.json> [--expect-account Name]');
  return 64;
}

module.exports = { guard, allowed, capture, diff, normalize, COMMANDS, MARKER, ACL_PATHS };
if (require.main === module) process.exitCode = main(process.argv.slice(2));

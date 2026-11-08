'use strict';
/* M3.16 rehearsal preparation: the snapshot/diff tool is read-only, refuses to run outside a marked disposable VM, and its diff does not hide unexpected
 * changes. These checks prove the TOOL is safe to carry into a VM. They do not prove any Windows isolation; nothing was provisioned. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const st = require('../scripts/m316-state.js');

module.exports = async function (t) {
  const vm = { platform: 'win32', model: 'Virtual Machine', markerPresent: true, hostname: 'M316-VM', forbiddenHosts: 'KRISH-LAPTOP' };
  t.ok('m316 guard: a marked Hyper-V guest passes', st.guard(vm).ok === true);
  t.ok('m316 guard: a physical machine is refused even with the marker', !st.guard({ ...vm, model: 'HP Laptop 15s' }).ok);
  t.ok('m316 guard: a VM without the hand-made marker file is refused', !st.guard({ ...vm, markerPresent: false }).ok);
  t.ok('m316 guard: a forbidden host name is refused (case-insensitive)', !st.guard({ ...vm, hostname: 'krish-laptop' }).ok);
  t.ok('m316 guard: a non-Windows platform is refused', !st.guard({ ...vm, platform: 'linux' }).ok);

  const bad = [['icacls', ['C:\\x', '/grant', 'a:F']], ['icacls', ['C:\\x', '/inheritance:r']], ['net', ['user', 'x', '/add']], ['schtasks', ['/create', '/tn', 'x']], ['schtasks', ['/query', '/run']],
    ['secedit', ['/configure', '/cfg', 'x']], ['netsh', ['advfirewall', 'firewall', 'add', 'rule']], ['sc', ['create', 'x']], ['reg', ['add', 'x']], ['powershell', ['-Command', 'x']]];
  t.ok('m316 allow-list: every mutating verb is refused (' + bad.length + ' cases)', bad.every(([e, a]) => !st.allowed(e, a)));
  t.ok('m316 allow-list: every command the tool would run is on it', st.COMMANDS.every(([, e, a]) => st.allowed(e, a.map((x) => x.replace('{OUT}', 'x')))));
  t.ok('m316 tool: no command it runs carries a creating or changing verb', st.COMMANDS.every(([, e, a]) => !/\/(?:add|grant|deny|create|delete|change|configure|run|end)\b|\b(?:New|Set|Remove|Register|Add)-/i.test([e].concat(a).join(' '))));

  // refusal on THIS machine: nothing is captured, no command runs
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'm316-'));
  let ran = 0, err = null;
  try { st.capture(out, 'x', { env: { ...vm, markerPresent: false }, run: () => { ran++; return { status: 0, stdout: '', stderr: '' }; } }); } catch (e) { err = e; }
  t.ok('m316 capture: refused outside a VM before any command runs and before any file is written', err && err.code === 'M316_GUARD' && ran === 0 && fs.readdirSync(out).length === 0);
  const cli = cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'm316-state.js'), '--capture', out, 'host'], { encoding: 'utf8', timeout: 60000, env: { ...process.env } });
  const onVm = process.platform === 'win32' && fs.existsSync(st.MARKER);
  t.ok('m316 capture: the real command line refuses on a machine without the marker (exit 2) and writes nothing', onVm || (cli.status === 2 && fs.readdirSync(out).length === 0));
  const plan = cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'm316-state.js'), '--plan'], { encoding: 'utf8', timeout: 60000 });
  t.ok('m316 --plan: lists the commands without running them', plan.status === 0 && /icacls/.test(plan.stdout) && /schtasks/.test(plan.stdout) && /guard:/.test(plan.stdout));

  // capture with a fake runner, then diff
  const seen = [];
  const mk = (extra) => (exe, args) => { seen.push(exe); const key = exe + ' ' + args.join(' '); let stdout = 'base line\nanother'; if (extra && extra(key)) stdout += '\n' + extra(key); return { status: 0, stdout, stderr: '' }; };
  const a = st.capture(out, 'before', { env: vm, run: mk() });
  const b = st.capture(out, 'after', { env: vm, run: mk((k) => (/^net user$/.test(k) ? 'CodeSovereignBroker' : /^schtasks/.test(k) ? '"\\CodeSovereignBroker","N/A","Ready"' : '')) });
  t.ok('m316 capture: runs only allow-listed programs and writes a JSON snapshot', seen.length > 0 && seen.every((e) => st.allowed(e, e === 'secedit' ? ['/export', 'USER_RIGHTS'] : e === 'icacls' ? ['x'] : e === 'cmd' ? ['/c', 'ver'] : e === 'netstat' ? ['-ano', '-p', 'TCP'] : e === 'net' ? ['user'] : e === 'sc' ? ['query'] : e === 'schtasks' ? ['/query'] : ['advfirewall', 'show', 'allprofiles'])) && fs.existsSync(path.join(out, 'before.json')));
  const same = st.diff(a, a, {});
  t.ok('m316 diff: identical captures give no difference', same.expected.length === 0 && same.unexpected.length === 0);
  const d1 = st.diff(a, b, { account: 'CodeSovereignBroker', tasks: ['CodeSovereignBroker'] });
  t.ok('m316 diff: the provisioned account and task are classified as expected additions', d1.expected.length >= 2 && d1.unexpected.length === 0);
  const d2 = st.diff(a, b, {});
  t.ok('m316 diff: with no expectation the same additions are UNEXPECTED (nothing is hidden by default)', d2.unexpected.length >= 2);
  const c = { ...b, sections: { ...b.sections, groups: { ...b.sections.groups, lines: b.sections.groups.lines.concat('Remote Desktop Users added: CodeSovereignBroker-x\nEvil') } } };
  const d3 = st.diff(a, { ...c, sections: { ...c.sections, 'group-administrators': { lines: ['base line', 'another', 'CodeSovereignBroker'] } } }, { account: 'CodeSovereignBroker' });
  t.ok('m316 diff: the broker account in Administrators is ALWAYS unexpected, even when the account is the expected one', d3.unexpected.some((x) => x.section === 'group-administrators') && !d3.expected.some((x) => x.section === 'group-administrators'));
  const r1 = { sections: { rights: { lines: ['SeBatchLogonRight = *S-1-5-32-544,*S-1-5-32-559', 'SeDebugPrivilege = *S-1-5-32-544'] } } };
  const r2 = { sections: { rights: { lines: ['SeBatchLogonRight = *S-1-5-32-544,*S-1-5-32-559,*S-1-5-21-1-2-3-1001', 'SeDebugPrivilege = *S-1-5-32-544'] } } };
  const r3 = { sections: { rights: { lines: ['SeBatchLogonRight = *S-1-5-32-544,*S-1-5-32-559', 'SeDebugPrivilege = *S-1-5-32-544,*S-1-5-21-1-2-3-1001'] } } };
  t.ok('m316 diff: the broker SID added to one of the four logon rights is expected', st.diff(r1, r2, { sid: 'S-1-5-21-1-2-3-1001' }).unexpected.length === 0);
  t.ok('m316 diff: the same SID added to any OTHER right (here SeDebugPrivilege) is unexpected', st.diff(r1, r3, { sid: 'S-1-5-21-1-2-3-1001' }).unexpected.length > 0);
  const gone = st.diff(b, a, { account: 'CodeSovereignBroker', tasks: ['CodeSovereignBroker'] });
  t.ok('m316 diff: removal is compared the same way (removed lines are listed)', gone.expected.every((x) => x.change === '-') && gone.expected.length >= 2);
  fs.rmSync(out, { recursive: true, force: true });
};

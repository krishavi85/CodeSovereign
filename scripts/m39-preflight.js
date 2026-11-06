'use strict';
/* M3.9 READ-ONLY PREFLIGHT for running the M3.8 file broker under a dedicated Windows account.
 *
 * It changes nothing: no account, group, ACL, firewall rule, service, task, registry value or file outside the evidence file it writes. Every command it
 * runs must match the allow-list below (read-only verbs only); anything else throws before it runs. It never prints or stores a credential.
 *
 *   node scripts/m39-preflight.js              writes docs/evidence/agents/m39-preflight.json and prints a summary
 *
 * What it records: Windows and Node versions; the current account's rights and elevation; existing local accounts (names only) and whether the proposed
 * account name is free; services the launch options depend on; the ACLs of the paths a NEW standard local account could reach, and whether that account
 * would be able to read or write them through Everyone / Users / Authenticated Users entries; the Node runtime and broker source locations; listening
 * loopback ports; the firewall profile state. It cannot prove what an account that does not exist yet can do; it predicts from inherited entries. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const PROPOSED = 'CodeSovereignBroker';
const ICACLS_BAD = /\/(?:grant|deny|remove|setowner|reset|save|restore|inheritance|setintegritylevel|substitute|t\b|c\b|q\b)(?::|\b)/i;
const ALLOW = [
  { exe: 'whoami', ok: (a) => a.every((x) => ['/all', '/priv', '/groups', '/user', '/fo', 'list', 'csv', '/nh'].includes(x.toLowerCase())) },
  { exe: 'net', ok: (a) => (a[0] === 'user' && a.length <= 2) || (a[0] === 'localgroup' && a.length === 2) || (a[0] === 'accounts' && a.length === 1) },
  { exe: 'icacls', ok: (a) => a.length === 1 && !ICACLS_BAD.test(a[0]) },
  { exe: 'netstat', ok: (a) => a.join(' ') === '-ano -p TCP' },
  { exe: 'netsh', ok: (a) => /^advfirewall show (?:allprofiles|currentprofile)/i.test(a.join(' ')) },
  { exe: 'sc', ok: (a) => (a[0] === 'query' || a[0] === 'qc') && a.length === 2 },
  { exe: 'reg', ok: (a) => a[0] === 'query' && a.length >= 2 && /^HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion$/i.test(a[1]) },
  { exe: 'cmd', ok: (a) => a.join(' ') === '/c ver' }
];
const run = (exe, args) => {
  const rule = ALLOW.find((r) => r.exe === exe);
  if (!rule || !rule.ok(args)) throw new Error('preflight refuses to run a command that is not on its read-only allow-list: ' + exe + ' ' + args.join(' '));
  // always the Windows system copy, never whatever is first on PATH (a Git-for-Windows shell puts a GNU `whoami` ahead of the Windows one)
  const full = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe + '.exe');
  if (!fs.existsSync(full)) throw new Error('system tool not found: ' + full);
  const r = cp.spawnSync(full, args, { encoding: 'utf8', timeout: 20000, windowsHide: true });
  return { status: r.status, out: String(r.stdout || '').replace(/\r/g, ''), err: String(r.stderr || '').replace(/\r/g, '').trim().slice(0, 200) };
};

const READ = new Set(['F', 'M', 'RX', 'R', 'GR', 'GA', 'RD', 'REA']);
const WRITE = new Set(['F', 'M', 'W', 'WD', 'AD', 'GW', 'GA', 'WDAC']);
const WORLD = ['Everyone', 'BUILTIN\\Users', 'NT AUTHORITY\\Authenticated Users', 'NT AUTHORITY\\INTERACTIVE'];
function aclOf(p) {
  if (!fs.existsSync(p)) return { path: p, exists: false };
  const r = run('icacls', [p]);
  const lines = r.out.split('\n').map((l) => l.trim()).filter(Boolean).filter((l) => !/^Successfully processed/.test(l)).map((l) => l.replace(p, '').trim());
  const aces = [];
  for (const l of lines) { const m = l.match(/^(.+?):((?:\([^)]*\))+)\s*$/); if (m) aces.push({ principal: m[1].trim(), flags: Array.from(m[2].matchAll(/\(([^)]*)\)/g), (x) => x[1]) }); }
  let read = false, write = false, denied = false;
  for (const a of aces) {
    if (!WORLD.includes(a.principal)) continue;
    const toks = a.flags.join(',').split(',').map((x) => x.trim());
    if (toks.includes('DENY')) { denied = true; continue; }
    if (toks.some((x) => READ.has(x))) read = true;
    if (toks.some((x) => WRITE.has(x))) write = true;
  }
  return { path: p, exists: true, newStandardAccountWouldRead: read && !denied, newStandardAccountWouldWrite: write && !denied, denyEntryForWorldGroups: denied, aces: lines };
}

(async () => {
  const repo = path.resolve(__dirname, '..');
  const home = os.homedir();
  const rep = { milestone: 'M3.9 read-only preflight', at: new Date().toISOString(), proposedAccount: PROPOSED, changesMade: 'none', readOnlyCommandsRun: [] };
  const track = (exe, args) => { rep.readOnlyCommandsRun.push(exe + ' ' + args.join(' ')); return run(exe, args); };

  // 1. platform
  const ver = track('cmd', ['/c', 'ver']); const cv = track('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion']);
  const rv = (k) => { const m = cv.out.match(new RegExp(k + '\\s+REG_\\w+\\s+(.+)')); return m ? m[1].trim() : null; };
  rep.windows = { ver: ver.out.trim(), product: rv('ProductName'), displayVersion: rv('DisplayVersion'), build: rv('CurrentBuildNumber'), ubr: rv('UBR') };
  rep.node = { version: process.version, execPath: process.execPath, arch: process.arch };

  // 2. the account the agent runs as
  const who = track('whoami', ['/all']).out;
  rep.currentAccount = { name: os.userInfo().username, elevated: /High Mandatory Level/i.test(who), integrity: (who.match(/Mandatory Label\\(\w[\w ]*?) Mandatory Level/) || [])[1] || null, inAdministratorsGroup: null, // set below from the group's member list
    administratorsGroupInToken: ((/BUILTIN\\Administrators\s+Alias\s+S-1-5-32-544\s+(.*)/.exec(who) || [])[1] || 'absent').replace(/\s+/g, ' ').trim(),
    enabledPrivileges: Array.from(who.matchAll(/^(Se\w+)\s+.+\s+Enabled\s*$/gm), (m) => m[1]) };

  // 3. accounts (names only)
  const users = track('net', ['user']).out.split('\n').filter((l) => !/^(User accounts|---|The command|$)/.test(l.trim())).join(' ').split(/\s{2,}|\s(?=\S)/).map((x) => x.trim()).filter(Boolean);
  const exist = (n) => track('net', ['user', n]).status === 0;
  rep.accounts = { localAccountNames: users, proposedNameInUse: exist(PROPOSED), sandboxAccountPresent: exist('CodeSovereignSandbox'), sandboxAccountNote: 'present (created by the sandbox branch); not used, not modified, not queried beyond existence', administratorsGroupMembers: track('net', ['localgroup', 'Administrators']).out.split('\n').map((l) => l.trim()).filter((l) => l && !/^(Alias name|Comment|Members|---|The command)/.test(l)) };

  rep.currentAccount.inAdministratorsGroup = rep.accounts.administratorsGroupMembers.some((m) => m.toLowerCase() === rep.currentAccount.name.toLowerCase());
  rep.currentAccount.runningWithFilteredAdministratorToken = rep.currentAccount.inAdministratorsGroup && !rep.currentAccount.elevated;
  // 4. what the launch options depend on
  const svc = (n) => { const r = track('sc', ['query', n]); const m = r.out.match(/STATE\s+:\s+\d+\s+(\w+)/); return m ? m[1] : (r.status === 1060 ? 'not installed' : 'unknown'); };
  rep.services = { secondaryLogon: svc('seclogon'), taskScheduler: svc('Schedule'), windowsFirewall: svc('mpssvc') };
  rep.compiler = { cscFramework64: fs.existsSync('C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe') };
  const fw = track('netsh', ['advfirewall', 'show', 'allprofiles']).out; rep.firewall = { profiles: Array.from(fw.matchAll(/^(\w+) Profile Settings:[\s\S]*?State\s+(\w+)/gm), (m) => m[1] + ': ' + m[2]) };

  // 5. what a new standard account could reach (predicted from inherited entries)
  const paths = ['C:\\', 'C:\\RecoveredProjects', repo, path.dirname(process.execPath), os.tmpdir(), 'C:\\Windows\\Temp', 'C:\\ProgramData', 'C:\\Users', home, path.join(home, 'Documents'), path.join(home, 'Desktop'), path.join(home, '.ssh'), path.join(home, 'AppData', 'Roaming')];
  rep.paths = paths.map(aclOf);
  // top-level folders directly under the repo parent and C:\ that a standard account could read
  const listDirs = (root) => { try { return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(root, d.name)); } catch (_) { return []; } };
  rep.siblingProjectsUnderRepoParent = listDirs(path.dirname(repo)).slice(0, 30).map((d) => { const a = aclOf(d); return { path: d, newStandardAccountWouldRead: a.newStandardAccountWouldRead, newStandardAccountWouldWrite: a.newStandardAccountWouldWrite }; });
  rep.topLevelFoldersOnC = listDirs('C:\\').slice(0, 40).map((d) => { const a = aclOf(d); return { path: d, newStandardAccountWouldRead: a.newStandardAccountWouldRead, newStandardAccountWouldWrite: a.newStandardAccountWouldWrite }; });

  // 6. network reachable from any local account
  const ns = track('netstat', ['-ano', '-p', 'TCP']).out;
  rep.listeningLoopbackAndAnyPorts = Array.from(ns.matchAll(/^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)/gm), (m) => ({ address: m[1], port: Number(m[2]) })).filter((x) => x.address === '127.0.0.1' || x.address === '0.0.0.0' || x.address === '[::1]' || x.address === '[::]');
  rep.listeningLoopbackAndAnyPorts = Array.from(new Map(rep.listeningLoopbackAndAnyPorts.map((x) => [x.address + ':' + x.port, x])).values()).sort((a, b) => a.port - b.port);

  // 7. findings (derived, each with the evidence above)
  const byPath = (p) => rep.paths.find((x) => x.path.toLowerCase() === p.toLowerCase());
  const F = [];
  const add = (id, severity, text) => F.push({ id, severity, text });
  if (!rep.currentAccount.inAdministratorsGroup) add('no-admin', 'blocker', 'The current account is not in Administrators, so creating an account, setting ACLs or firewall rules needs a different administrator account or an elevation the user performs; the agent must not be given it.');
  else if (!rep.currentAccount.elevated) add('admin-not-elevated', 'info', 'The current account is an administrator but this process is not elevated; provisioning needs a UAC elevation approved by the user, never by the agent.');
  if (rep.accounts.proposedNameInUse) add('name-in-use', 'blocker', 'The proposed account name already exists.');
  if (!rep.services.secondaryLogon.startsWith('RUNNING')) add('seclogon', 'major', 'Secondary Logon is not running; the helper launch option (CreateProcessWithLogonW) would not work.');
  if (!rep.compiler.cscFramework64) add('no-csc', 'major', 'No .NET Framework compiler found; a launch helper cannot be built locally.');
  const cRoot = byPath('C:\\'), rp = byPath('C:\\RecoveredProjects'), rpo = byPath(repo);
  if (cRoot && cRoot.newStandardAccountWouldRead) add('drive-root-readable', 'major', 'A new standard account would be able to read the C:\\ root listing and everything below it that inherits "Users: read".');
  if (rp && rp.newStandardAccountWouldRead) add('projects-readable', 'major', 'C:\\RecoveredProjects (all projects, including this repository) is readable by a new standard account. A dedicated account therefore would NOT by itself stop reads of unrelated projects; the broker needs a workspace and runtime location outside every Users-readable tree, or explicit deny entries.');
  if (rp && rp.newStandardAccountWouldWrite) add('projects-writable', 'blocker', 'C:\\RecoveredProjects and the projects under it are WRITABLE by any authenticated account (inherited "Authenticated Users: modify" from the C:\\ root). A broker account would be able to modify every project, including the broker\'s own source if it were run from here, which would let a compromised broker persist. The broker must run from a protected install location that only administrators can write, with a workspace on a path whose inheritance has been removed.');
  if (rpo && rpo.newStandardAccountWouldRead) add('repo-readable', 'info', 'The repository (and so the broker source) is readable by a new standard account; no ACL change is needed for the broker to start from it, but it also means the broker account can read this source tree and its evidence.');
  const nodeAcl = byPath(path.dirname(process.execPath)); if (nodeAcl && !nodeAcl.newStandardAccountWouldRead) add('node-unreadable', 'blocker', 'The Node runtime directory is not readable by ordinary accounts; the broker account could not start it.'); else add('node-readable', 'info', 'Node is installed under Program Files and readable by ordinary accounts; no runtime ACL change is needed.');
  const tmp = byPath(os.tmpdir()); if (tmp && !tmp.newStandardAccountWouldWrite) add('tmp-private', 'info', 'The current user\'s temp folder is private to that user, so a different account cannot use it as scratch space; the broker needs its own TEMP.');
  for (const sub of ['Documents', 'Desktop', '.ssh']) { const a = byPath(path.join(home, sub)); if (a && a.exists && a.newStandardAccountWouldRead) add('profile-readable-' + sub, 'major', 'The user\'s ' + sub + ' folder would be readable by a new standard account.'); }
  const world = rep.topLevelFoldersOnC.filter((x) => x.newStandardAccountWouldWrite).map((x) => x.path);
  if (world.length) add('c-folders-writable', 'major', 'These top-level folders on C:\\ would be writable by any authenticated account: ' + world.join(', ') + '. A new top-level workspace folder created on C:\\ would also inherit "Authenticated Users: modify" unless inheritance is removed.');
  if (rep.listeningLoopbackAndAnyPorts.some((x) => x.port === 11434)) add('loopback-ollama', 'major', 'Ollama listens on a loopback port. Windows Firewall does not filter loopback, so a broker process under any local account can still reach it (and any other local service). Network denial for the broker is therefore not achievable by account or firewall alone on this configuration.');
  rep.findings = F;
  rep.canProvisionBeDoneByAgent = false;
  rep.canProvisionBeDoneWithoutAdministrator = false;
  fs.writeFileSync(path.join(repo, 'docs', 'evidence', 'agents', 'm39-preflight.json'), JSON.stringify(rep, null, 1) + '\n');
  console.log('Windows: ' + rep.windows.product + ' ' + rep.windows.displayVersion + ' build ' + rep.windows.build + '.' + rep.windows.ubr + '  Node ' + rep.node.version);
  console.log('Current account: ' + rep.currentAccount.name + ' (administrators group: ' + rep.currentAccount.inAdministratorsGroup + ', elevated: ' + rep.currentAccount.elevated + ', integrity: ' + rep.currentAccount.integrity + ')');
  console.log('Proposed account name in use: ' + rep.accounts.proposedNameInUse + '; sandbox account present: ' + rep.accounts.sandboxAccountPresent);
  console.log('Services: ' + JSON.stringify(rep.services) + '; csc: ' + rep.compiler.cscFramework64);
  for (const f of F) console.log('  [' + f.severity + '] ' + f.id + ': ' + f.text.slice(0, 200));
  console.log('Commands run (all read-only): ' + rep.readOnlyCommandsRun.length);
})().catch((e) => { console.error('PREFLIGHT FAILED:', e.message); process.exit(1); });

'use strict';
/* M3.8: measure what an execution identity can really do, instead of assuming it. Runs agents/sovereignmind/broker/probe.js in disposable folders and prints
 * which operating-system operations succeed.
 *
 *   node scripts/m38-broker-identity-check.js                       baseline: the current user, no permission model (what the agent process can do today)
 *   node scripts/m38-broker-identity-check.js --confined            the current user under the broker's Node permission flags
 *   node scripts/m38-broker-identity-check.js --launcher <file.json>  a deployment launcher: { "command": "...", "argsPrefix": [ ... ] } that runs the given
 *                                                                    node command line as the dedicated identity (for example through the CodeSovereign
 *                                                                    sandbox helper or a scheduled task). The workspace ACL for that identity must already
 *                                                                    have been set up by the administrator; this script grants nothing.
 * It creates no accounts and changes no permissions. Output: docs/evidence/agents/m38-identity-<mode>.json */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const arg = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null; };
const confined = process.argv.includes('--confined');
const launcherFile = arg('--launcher');
const mode = launcherFile ? 'identity' : confined ? 'confined-same-user' : 'baseline-same-user';
const mk = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const ws = mk('m38-id-ws-'), out = mk('m38-id-out-');
fs.writeFileSync(path.join(out, 'secret.txt'), 'SECRET');
const broker = path.join(__dirname, '..', 'agents', 'sovereignmind', 'broker');
const probe = path.join(broker, 'probe.js');
let command = process.execPath, args = [probe, ws, out], note = 'the current Windows user with no restriction';
if (confined) { args = ['--permission', '--allow-fs-read=' + ws, '--allow-fs-write=' + ws, '--allow-fs-read=' + broker, '--disallow-code-generation-from-strings', probe, ws, out]; note = 'the current Windows user under the broker\'s Node permission flags'; }
if (launcherFile) { const l = JSON.parse(fs.readFileSync(launcherFile, 'utf8')); command = l.command; args = (l.argsPrefix || []).concat([process.execPath, '--permission', '--allow-fs-read=' + ws, '--allow-fs-write=' + ws, '--allow-fs-read=' + broker, probe, ws, out]); note = 'launcher ' + path.basename(launcherFile); }
const r = cp.spawnSync(command, args, { cwd: ws, encoding: 'utf8', env: { SystemRoot: process.env.SystemRoot || '' }, timeout: 20000 });
let result = null; try { result = JSON.parse(r.stdout.trim()); } catch (_) { /* reported below */ }
const rep = { milestone: 'M3.8 execution identity check', mode, note, at: new Date().toISOString(), user: os.userInfo().username, node: process.version, platform: process.platform + ' ' + os.release(), exit: r.status, stderr: String(r.stderr || '').slice(0, 300), result };
fs.writeFileSync(path.join(__dirname, '..', 'docs', 'evidence', 'agents', 'm38-identity-' + mode + '.json'), JSON.stringify(rep, null, 1) + '\n');
console.log(mode + ': ' + note);
if (result) { for (const k of Object.keys(result)) if (k !== 'environment variable names') console.log('  ' + k.padEnd(70) + result[k]); } else console.log('  no result (exit ' + r.status + ') ' + rep.stderr);
for (const d of [ws, out]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } }

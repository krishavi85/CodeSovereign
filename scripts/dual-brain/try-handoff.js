#!/usr/bin/env node
'use strict';
/* A hands-on trial of the hand-off for a PERSON (no script drives it): a throwaway profile and a small demo project, with Dual-Brain and the hand-off switched on
 * ONLY inside that throwaway profile (what you would do in Settings), the demo project registered as a recent project, and the packaged app started normally,
 * so every dialog is real and every click is yours. Your own profile and projects are not touched.
 *   node scripts/dual-brain/try-handoff.js [path to CodeSovereign.exe]
 * Afterwards:  node scripts/dual-brain/try-handoff.js --report <profile folder>   (read-only: what the registry and the disk say) */
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const root = path.join(__dirname, '..', '..');

if (process.argv[2] === '--report') {
  const prof = process.argv[3]; const { DatabaseSync } = require('node:sqlite');
  const d = new DatabaseSync(path.join(prof, 'modelstudio', 'registry.sqlite'), { readOnly: true });
  const hs = d.prepare('SELECT handoff_id, status, take_count, approved_at, expires_at, last_assessment_json FROM dual_handoffs ORDER BY created_at').all();
  console.log('hand-offs:', hs.map((h) => ({ id: h.handoff_id, status: h.status, takes: h.take_count, approvedAt: h.approved_at, lastResult: h.last_assessment_json ? JSON.parse(h.last_assessment_json).label : null })));
  console.log('audit:', d.prepare("SELECT ts, action, detail_json FROM audit_events WHERE action LIKE 'dual.handoff.%' OR action LIKE 'approval.%' ORDER BY seq").all().map((r) => r.ts.slice(11, 19) + ' ' + r.action + ' ' + r.detail_json.slice(0, 140)));
  const proj = fs.readFileSync(path.join(prof, 'desktop-state.json'), 'utf8'); const p = JSON.parse(proj).recents[0].path;
  const walk = (dir, o) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f, o); else o.push(path.relative(p, f).replace(/\\/g, '/') + ' (' + fs.statSync(f).size + ' B)'); } return o; };
  console.log('demo project files now:', walk(p, []));
  process.exit(0);
}

const exe = process.argv[2] || path.join(root, 'release', 'win-unpacked', 'CodeSovereign.exe');
if (!fs.existsSync(exe)) { console.error('no app at ' + exe + ' (build it with: npx electron-builder --dir --publish never)'); process.exit(1); }
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'try-handoff-profile-')); const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'try-handoff-project-'));
fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
fs.writeFileSync(path.join(proj, 'README.md'), '# Demo project for the hand-off trial\n\nA throwaway folder. Nothing here matters.\n');
fs.writeFileSync(path.join(proj, 'src', 'hello.js'), "module.exports = function hello() { return 'hello'; };\n");
fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0', scripts: { test: 'node --test' } }, null, 2) + '\n');
fs.writeFileSync(path.join(prof, 'desktop-state.json'), JSON.stringify({ recents: [{ path: proj, name: path.basename(proj), at: Date.now() }], lastWorkspace: null, windowBounds: null, dualBrainEnabled: true, dualBrainHandoffEnabled: true }));
const child = spawn(exe, ['--user-data-dir=' + prof], { detached: true, stdio: 'ignore' }); child.unref();
console.log('\nThe app is starting with a THROWAWAY profile and a demo project (both in your temp folder).');
console.log('  profile: ' + prof + '\n  project: ' + proj);
console.log('\nWhat to do (all clicks are yours; every dialog is real):');
console.log(' 1. Open the demo project: menu File > Open Recent (or "Open Folder" and pick the project folder above).');
console.log(' 2. Left rail: click the two-circles icon (Dual-Brain). In "New run": Title "Trial", Goal "Create a note", keep the two mock brains, Create run.');
console.log(' 3. In "Runs", click the run, then "Review and approve..." -> a native dialog: TICK the checkbox, wait a second, press Approve. Then "Start".');
console.log(' 4. When it says "structural check passed", click View next to patch_proposal, then "Prepare a hand-off...".');
console.log('    You should see the exact file (notes/<something>.md), the command "npm test", and "Tests cannot run" (no verified isolation in this build).');
console.log(' 5. "Approve these exact changes..." -> a native dialog listing the exact file and command: TICK the checkbox, wait, Approve.');
console.log(' 6. "Send to the native agent for review" -> the native agent should open its review of the new file. Accept (or reject, or edit) it as you like.');
console.log(' 7. Back on the Dual-Brain screen: "Check what was applied". Read the sentence it gives.');
console.log('    Accepted exactly -> "Changes applied. Tests did NOT run: execution blocked."   Rejected -> "Not applied yet."   Edited -> "The files differ from what was approved."');
console.log('\nWhen you are done, tell me, and I will read (read-only) what the registry and the disk say:');
console.log('  node scripts/dual-brain/try-handoff.js --report "' + prof + '"');
console.log('Clean up afterwards by deleting those two folders (the app must be closed first).');

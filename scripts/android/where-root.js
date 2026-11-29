'use strict';
/* prints where the doctor looks for the toolchain on THIS shell (no secrets, no changes) */
const fs = require('fs'), path = require('path');
const d = require('../../electron/lib/android-doctor');
const root = d.fixedRoot();
console.log('LOCALAPPDATA =', process.env.LOCALAPPDATA);
console.log('toolchain root =', root, '| exists:', fs.existsSync(root));
try { console.log('contents:', fs.readdirSync(root).join(', ')); } catch (e) { console.log('cannot list:', e.code); }
console.log('doctor blockers:', d.diagnose({ root, env: {} }).blockers.join(',') || 'none');

'use strict';
/* The verification commands a hand-off may propose (DB-5.9). They are DATA, never a shell line: an array of plain words (argv), chosen from a short list of
 * test-runner forms, with nothing a shell could interpret. The model never proposes them (a patch proposal has no field for a command); they come from the
 * project's own test setting or from the person, and the person approves the exact words in a native dialog. The main process's hard floor (cmdpolicy) is applied
 * on top, and the native agent applies its own classifier and trust rules again when it (not Dual-Brain) runs anything. */
const { hardRefusal } = require('../cmdpolicy');

const WORD = /^[A-Za-z0-9_@.\/=+-]{1,120}$/;             // no space, quote, backslash, colon, $ ` ; & | < > * ? ( ) ~ newline, no non-ASCII
const REL = /^[A-Za-z0-9_@][A-Za-z0-9_@.\/-]{0,118}$/;     // a relative file or folder for a runner: no leading dot, slash or dash
const FORMS = [
  { id: 'npm test', match: (a) => a.length === 2 && a[0] === 'npm' && a[1] === 'test' },
  { id: 'npm run test', match: (a) => a.length === 3 && a[0] === 'npm' && a[1] === 'run' && a[2] === 'test' },
  { id: 'node --test', match: (a) => a[0] === 'node' && a[1] === '--test' && a.slice(2).every((x) => REL.test(x)) && a.length <= 8 },
  { id: 'python -m pytest', match: (a) => a[0] === 'python' && a[1] === '-m' && a[2] === 'pytest' && a.slice(3).every((x) => REL.test(x)) && a.length <= 9 },
  { id: 'python -m unittest', match: (a) => a[0] === 'python' && a[1] === '-m' && a[2] === 'unittest' && a.slice(3).every((x) => REL.test(x)) && a.length <= 9 }
];
// files that decide WHAT a test command executes: a proposal that changes one of them could turn "npm test" into anything
const EXEC_CONFIG = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|pnpm-workspace\.yaml|yarn\.lock|jest\.config\.[a-z]+|vitest\.config\.[a-z]+|babel\.config\.[a-z]+|\.babelrc[^\/]*|\.mocharc[^\/]*|pytest\.ini|conftest\.py|setup\.cfg|setup\.py|tox\.ini|pyproject\.toml|Makefile|makefile|\.env[^\/]*|\.github\/.*|\.gitlab-ci\.yml|\.husky\/.*|\.githooks\/.*)$/i;

function validateCommand(argv) {
  if (!Array.isArray(argv) || argv.length < 2 || argv.length > 9) return { ok: false, code: 'BAD_COMMAND', reason: 'a command is a list of 2 to 9 plain words' };
  if (!argv.every((w) => typeof w === 'string' && WORD.test(w) && !w.split('/').includes('..'))) return { ok: false, code: 'BAD_COMMAND', reason: 'a command word contains something other than letters, digits and . / _ @ = + - (no spaces, quotes, shell characters or ..)' };
  const form = FORMS.find((f) => f.match(argv));
  if (!form) return { ok: false, code: 'NOT_A_TEST_COMMAND', reason: 'only these test forms are allowed: ' + FORMS.map((f) => f.id).join(', ') };
  const refusal = hardRefusal(argv[0], argv.slice(1));
  if (refusal) return { ok: false, code: 'REFUSED', reason: String(refusal).slice(0, 160) };
  return { ok: true, form: form.id, argv: argv.slice() };
}
function validateCommands(list) {
  if (!Array.isArray(list) || list.length > 4) return { ok: false, code: 'BAD_COMMAND', reason: 'at most 4 commands' };
  const out = []; for (const c of list) { const v = validateCommand(c); if (!v.ok) return v; out.push(v.argv); }
  return { ok: true, commands: out };
}
const touchesExecConfig = (targets) => (targets || []).filter((t) => EXEC_CONFIG.test(String(t)));
const sameCommand = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);

module.exports = { validateCommand, validateCommands, touchesExecConfig, sameCommand, FORMS: FORMS.map((f) => f.id), EXEC_CONFIG };

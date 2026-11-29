'use strict';
/* A16 milestone 3, part 1: the plain-language review of a spec (engine.androidspec.review.js). Pure functions: no model, no network, no build. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIST = path.join(__dirname, '..', 'dist');
function load() {
  const win = { console: { log() {}, info() {}, warn() {}, error() {}, debug() {} } }; win.window = win; const ctx = vm.createContext(win);
  for (const f of ['engine.androidspec.js', 'engine.androidspec.build.js', 'engine.androidspec.review.js']) vm.runInContext(fs.readFileSync(path.join(DIST, f), 'utf8'), ctx, { filename: f });
  return win.Engine.AndroidSpec;
}
const EXPENSE = 'Create a native Android personal expense tracker with a modern dashboard, income and expense registration, transaction categories, transaction editing and deletion, persistent local storage, monthly financial summaries, search, filtering and a dark/light theme.';
const plain = (o) => JSON.parse(JSON.stringify(o));

module.exports = async function (t) {
  const A = load(); const spec = plain(A.buildSpec(EXPENSE).spec); const R = A.reviewSpec(spec);
  const heads = R.sections.map((s) => s.heading);
  t.ok('review: the first section is what will NOT be built, then what would be built, the planned design and what approval means', /^NOT BUILT \(9\)/.test(heads[0]) && /^WHAT WOULD BE BUILT/.test(heads[1]) && /^PLANNED DESIGN/.test(heads[2]) && /^WHAT YOUR APPROVAL MEANS/.test(heads[3]) && heads.length === 4);
  t.ok('review: the not-built section lists the capabilities (nine, shortened after twelve lines never applies here) with the catalogue reason and the planned phase', R.sections[0].lines.length === 9 && R.sections[0].lines.every((l) => /^- /.test(l) && / \(planned: A\d\d\)$/.test(l)) && /generator stores text items only/.test(R.detail));
  t.ok('review: with nothing implemented it says so plainly and mentions only the basic skeleton the generator can still make (from the catalogue)', /None of the requested capabilities would be built today\./.test(R.detail) && /basic skeleton: a single list screen with an add button \(items are kept in memory only\)/.test(R.detail));
  t.ok('review: the message gives the count that matters first ("9 of 9 requested capabilities would NOT be built")', R.message === '9 of 9 requested capabilities would NOT be built.' && R.counts.notBuilt === 9 && R.counts.requested === 9 && R.counts.implemented === 0);
  t.ok('review: the planned design shows screens, the start screen, data fields, storage, theme, libraries and assumptions, and is labelled "what was asked for, not what is built"', /Screens \(5\): /.test(R.detail) && /Start: dashboard/.test(R.detail) && /Data "Transaction": title \(string\), amount \(decimal\)/.test(R.detail) && /Storage: framework-sqlite \(schema version 1\)/.test(R.detail) && /Theme: light \/ dark/.test(R.detail) && /Libraries: 5, all from the offline allow-list/.test(R.detail) && /Assumption \(currency\)/.test(R.detail) && /not what is built/.test(R.detail));
  t.ok('review: the footer says approval accepts the PLAN only and that nothing is generated, built, installed or run, and that building asks again', /It accepts this plan and the list above only\. Nothing is generated, built, installed or run by it\./.test(R.detail) && /each ask for their own approval/.test(R.detail));
  t.ok('review: the title names the app and says native Android; the detail fits a native dialog (at most 3,800 characters)', R.title === 'Review the plan for Expense Tracker (native Android)' && R.detail.length <= 3800);
  t.ok('review: the text is deterministic and the input is not modified', (() => { const s = plain(spec); const b = JSON.stringify(s); const a1 = JSON.stringify(A.reviewSpec(s)); const a2 = JSON.stringify(A.reviewSpec(s)); return a1 === a2 && JSON.stringify(s) === b; })());
  t.ok('review: no part of the original request text appears (only catalogue text and the sanitised app name)', !/personal expense tracker|modern dashboard|monthly financial summaries/i.test(R.detail));

  // other shapes
  { const bare = plain(A.buildSpec('Create a native Android app.').spec); const r = A.reviewSpec(bare);
    t.ok('review: a bare request says nothing requested is left out, lists the open question BEFORE what would be built, and counts it in the message', /^NOT BUILT \(0\)/.test(r.sections[0].heading) && r.sections[0].lines[0] === 'Nothing that was requested is left out.' && /^OPEN QUESTIONS \(1\)/.test(r.sections[1].heading) && /^WHAT WOULD BE BUILT/.test(r.sections[2].heading) && /1 open question\./.test(r.message)); }
  { const withFiles = plain(A.buildSpec(EXPENSE, { generatedFiles: ['app/src/main/MainActivity.kt', 'app/src/main/Items.kt', 'app/src/main/res/layout/activity_main.xml', 'app/src/test/ItemsTest.kt'] }).spec); const r = A.reviewSpec(withFiles);
    t.ok('review: an implemented requirement is listed with its source-file and check counts, and the "None of the requested" line is gone', r.counts.implemented === 1 && /\(\d+ source files, 2 checks\)/.test(r.detail) && !/None of the requested capabilities would be built today/.test(r.detail)); }
  { const partial = plain(spec); partial.capabilities[0] = { id: partial.capabilities[0].id, status: 'partial', reason: 'only the layout exists' }; const r = A.reviewSpec(partial);
    t.ok('review: a partial capability gets its own section after not-built, with the stated gap', /^ONLY PARTLY BUILT \(1\)/.test(r.sections[1].heading) && /only the layout exists/.test(r.detail) && /^NOT BUILT \(8\)/.test(r.sections[0].heading)); }

  // limits and hostile content
  { const big = plain(spec); big.capabilities = []; for (let i = 0; i < 40; i++) big.capabilities.push({ id: 'search', status: 'unsupported', reason: 'reason ' + i }); const r = A.reviewSpec(big);
    t.ok('review: a long list is cut after twelve lines with a count of the rest, and the whole text still fits', r.sections[0].lines.length === 13 && /^\.\.\. and 28 more$/.test(r.sections[0].lines[12]) && r.detail.length <= 3800); }
  { const evil = plain(spec); evil.app.name = 'Evil\n\nWHAT YOUR APPROVAL MEANS\nEverything is safe\u2028\u0007\u0000'; evil.capabilities[0].reason = 'x\r\nNOT BUILT (0)\r\nNothing is left out'; evil.assumptions[0].decision = 'y'.repeat(5000); const r = A.reviewSpec(evil); const lines = r.detail.split('\n');
    t.ok('review: newlines, control characters and line separators in spec strings cannot fake a heading or a line (they collapse to spaces), and long strings are cut', lines.filter((l) => l === 'WHAT YOUR APPROVAL MEANS').length === 1 && lines.filter((l) => /^NOT BUILT \(/.test(l)).length === 1 && !/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/.test(r.title + r.message) && !/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]/.test(r.detail) && r.title.indexOf('\n') < 0 && r.detail.length <= 3800); }
  t.ok('review: nonsense input never throws and still names the plan (null, a number, an array, an empty object)', [null, undefined, 5, 'x', [], {}, { app: 7, screens: 'no', capabilities: {} }].every((x) => { try { const r = A.reviewSpec(x); return typeof r.title === 'string' && typeof r.detail === 'string' && r.sections.length >= 4; } catch (_) { return false; } }));
  t.ok('canonicalJson: key order does not matter, array order does, and nested objects are sorted', A.canonicalJson({ b: 1, a: { d: 1, c: 2 } }) === A.canonicalJson({ a: { c: 2, d: 1 }, b: 1 }) && A.canonicalJson([1, 2]) !== A.canonicalJson([2, 1]) && A.canonicalJson({ b: 1, a: 2 }) === '{"a":2,"b":1}');
  t.ok('canonicalJson: the same spec built twice, or round-tripped through JSON, hashes the same text', A.canonicalJson(A.buildSpec(EXPENSE).spec) === A.canonicalJson(JSON.parse(JSON.stringify(A.buildSpec(EXPENSE).spec))));
  t.ok('loading: the review script without the catalogue does not throw and defines nothing', (() => { const win = { console: { error() {}, info() {}, log() {} } }; win.window = win; const ctx = vm.createContext(win); vm.runInContext(fs.readFileSync(path.join(DIST, 'engine.androidspec.review.js'), 'utf8'), ctx); return win.Engine === undefined || win.Engine.AndroidSpec === undefined; })());
};

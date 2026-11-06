'use strict';
const { resolveTarget } = require('./broker/fileops');

/* Application-controlled write targets (M3.10). In `targetMode: 'ids'` the model does not supply a destination path. The application extracts the files the
 * USER named in their own messages in the session (role "user" only: never tool output, stored notes, files, skills or specialist reports), checks each against
 * the workspace rules, and gives each one an identifier T1, T2, ... The write tools take that identifier. The model therefore cannot invent, shorten, extend or
 * redirect a destination, before or after the approval: what the user is asked to approve is the path behind the identifier, and the same identifier always
 * means the same path.
 *
 * extractTargets(text, { workspace, extensions }) -> { targets: [{ rel, abs }], rejected: [{ token, reason }] }  (deterministic, no model) */

const TRAIL = /[.,;:!?)\]}>'"`]+$/;
const LEAD = /^[(\[{<'"`]+/;

// candidates in the order they appear in the text. Double-quoted and backticked spans may contain spaces (a path with spaces); a single quote is an apostrophe
// as often as a quote, so single-quoted names are only found when they contain no space.
function candidates(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/"([^"\n]{1,240})"|`([^`\n]{1,240})`|(\S+)/g)) out.push(m[1] || m[2] || m[3]);
  return out;
}

function extractTargets(text, o) {
  const ws = o.workspace, exts = (o.extensions || ['.txt', '.md', '.json', '.csv']).map((x) => x.toLowerCase());
  const targets = [], rejected = [], seen = new Set(), seenRej = new Set();
  for (let tok of candidates(text)) {
    tok = tok.trim().replace(LEAD, '').replace(TRAIL, '');
    if (!tok || tok.length > 240 || /:\/\//.test(tok) || /^--?\w/.test(tok)) continue;
    const m = tok.match(/\.([A-Za-z0-9]{1,6})$/);
    if (!m) continue;                                  // no file extension: not a file name
    if (/^\d+(\.\d+)+$/.test(tok) || /^[\w-]+@[\w-]+\./.test(tok)) continue; // version numbers, e-mail addresses
    const ext = '.' + m[1].toLowerCase();
    const r = resolveTarget(ws, tok);
    if (!r.ok) { if (!seenRej.has(tok)) { seenRej.add(tok); rejected.push({ token: tok, reason: r.reason }); } continue; }
    if (exts.indexOf(ext) < 0) { if (!seenRej.has(tok)) { seenRej.add(tok); rejected.push({ token: tok, reason: 'file type "' + ext + '" is not allowed here (allowed: ' + exts.join(', ') + ')' }); } continue; }
    const key = r.abs.toLowerCase();
    if (seen.has(key)) continue; seen.add(key);
    targets.push({ rel: r.parts.join('/'), abs: r.abs });
  }
  return { targets, rejected };
}

/* Per-session target table, rebuilt from the session's USER messages (cached by message count). userTexts(sessionId) -> string[] of user-role message contents. */
function createTargetBook(o) {
  const cache = new Map(); // sessionId -> { n, ids: Map(id -> target), rejected }
  function book(sessionId) {
    const texts = (o.userTexts && o.userTexts(sessionId)) || [];
    const c = cache.get(sessionId);
    if (c && c.n === texts.length) return c;
    const ids = new Map(), rejected = []; const byAbs = new Map(); let n = 0;
    for (const t of texts) {
      const r = extractTargets(t, { workspace: o.workspace, extensions: o.extensions });
      for (const x of r.targets) { const k = x.abs.toLowerCase(); if (!byAbs.has(k)) { n++; const id = 'T' + n; byAbs.set(k, id); ids.set(id, x); } }
      for (const x of r.rejected) if (!rejected.some((y) => y.token === x.token)) rejected.push(x);
    }
    const nb = { n: texts.length, ids, rejected }; cache.set(sessionId, nb); if (cache.size > 200) cache.delete(cache.keys().next().value);
    return nb;
  }
  return {
    book,
    resolve(sessionId, id) { const t = book(sessionId).ids.get(String(id)); return t || null; },
    ids(sessionId) { return Array.from(book(sessionId).ids.keys()); }
  };
}

module.exports = { extractTargets, createTargetBook };

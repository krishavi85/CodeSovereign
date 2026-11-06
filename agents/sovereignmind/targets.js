'use strict';
const fs = require('fs');
const { resolveTarget } = require('./broker/fileops');

/* Application-controlled write targets (M3.10, bound in M3.11). In `targetMode: 'ids'` the model does not supply a destination path. The application extracts
 * the files the USER named in their own messages in the session (role "user" only: never tool output, stored notes, files, skills, runtime notes or specialist
 * reports), checks each against the workspace rules, and gives each one an identifier T1, T2, ... The write tools take that identifier.
 *
 * M3.11 binding. An identifier is NOT an authorization token (the policy and the user's approval are still required for every write) and is only an alias for one
 * exact destination, valid only where it was issued:
 *   - it is bound to the user, the agent, the session, the workspace, the authorization policy in force (a digest) and the exact canonical destination (links
 *     resolved) at issue time, and it expires after `ttlMs`;
 *   - it stops resolving if any of those change, including when the destination now resolves somewhere else (for example a junction was put in its place);
 *   - the table is append-only per session: an identifier is never reassigned to another path, and nothing the model does can add, change or remove an entry
 *     (entries come only from the user's own messages in the session store). */

const TRAIL = /[.,;:!?)\]}>'"`]+$/;
const LEAD = /^[(\[{<'"`]+/;

// candidates in the order they appear in the text. Double-quoted and backticked spans may contain spaces (a path with spaces); a single quote is an apostrophe
// as often as a quote, so single-quoted names are only found when they contain no space.
function candidates(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/"([^"\n]{1,240})"|`([^`\n]{1,240})`|(\S+)/g)) out.push(m[1] || m[2] || m[3]);
  return out;
}

/* extractTargets(text, { workspace, extensions }) -> { targets: [{ rel, abs }], rejected: [{ token, reason }] }  (deterministic, no model) */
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

/* createTargetBook(o):
 *   workspace, extensions
 *   userTexts(sessionId) -> string[]   the contents of the session's user-role messages (runtime notes excluded)
 *   identity() -> { user, agent }      the identity the entries are issued to (evaluated when an entry is issued and when it is used)
 *   policyDigest() -> string           digest of the authorization policy in force (an entry issued under another policy no longer resolves)
 *   canon(path) -> string|null         canonical form with links resolved (default: the path as given)
 *   ttlMs, clock                       lifetime of an entry (default 6 hours) */
function createTargetBook(o) {
  const clock = o.clock || Date.now, ttl = o.ttlMs || 6 * 3600 * 1000;
  const canon = o.canon || ((p) => p);
  const idn = o.identity || (() => ({ user: o.user || null, agent: o.agent || null }));
  const digest = o.policyDigest || (() => 'none');
  const sessions = new Map(); // sessionId -> { ids: Map(id -> entry), byAbs: Map, seen: number, rejected: [] }

  function refresh(sessionId) {
    let s = sessions.get(sessionId);
    if (!s) { s = { ids: new Map(), byAbs: new Map(), seen: 0, rejected: [] }; sessions.set(sessionId, s); if (sessions.size > 300) sessions.delete(sessions.keys().next().value); }
    const texts = (o.userTexts && o.userTexts(sessionId)) || [];
    if (texts.length > s.seen) {
      for (let i = s.seen; i < texts.length; i++) {
        const r = extractTargets(texts[i], { workspace: o.workspace, extensions: o.extensions });
        for (const x of r.targets) {
          const k = x.abs.toLowerCase();
          if (s.byAbs.has(k)) continue;
          const id = 'T' + (s.ids.size + 1), now = clock();
          s.byAbs.set(k, id);
          s.ids.set(id, { id, rel: x.rel, abs: x.abs, canonical: canon(x.abs), user: idn().user || null, agent: idn().agent || null, sessionId, workspace: o.workspace, policyDigest: digest(), issuedAt: now, expiresAt: now + ttl });
        }
        for (const x of r.rejected) if (!s.rejected.some((y) => y.token === x.token)) s.rejected.push(x);
      }
      s.seen = texts.length;
    }
    return s;
  }
  // why an entry may not be used by THIS call (null = usable)
  function problem(e, ctx) {
    if (!ctx || ctx.sessionId !== e.sessionId) return 'it belongs to another conversation';
    if (e.agent && String(ctx.agent || '') !== e.agent) return 'it was issued to another agent';
    if (e.user && (ctx.user || idn().user || null) !== e.user) return 'it was issued to another user';
    if (e.policyDigest !== digest()) return 'the authorization policy changed since it was issued';
    if (clock() > e.expiresAt) return 'it expired';
    if (canon(e.abs) !== e.canonical) return 'the destination now resolves somewhere else than when it was issued';
    return null;
  }
  return {
    refresh,
    // the usable and the expired entries of a session, with the reason an entry is not usable
    book(sessionId, ctx) {
      const s = refresh(sessionId);
      return { ids: s.ids, rejected: s.rejected, usable: (id) => { const e = s.ids.get(id); return e ? problem(e, ctx || { sessionId, agent: idn().agent, user: idn().user }) : 'no such target'; } };
    },
    // -> { ok: true, entry } | { ok: false, reason }
    resolve(ctx, id) {
      const s = refresh(ctx && ctx.sessionId);
      const e = s.ids.get(String(id));
      if (!e) return { ok: false, reason: 'no such target' };
      const p = problem(e, ctx);
      return p ? { ok: false, reason: 'target ' + e.id + ' is no longer valid: ' + p } : { ok: true, entry: e };
    },
    invalidate(sessionId) { sessions.delete(sessionId); },
    // the application's own note to the model for a run: which identifiers exist (including the file names in the message about to be stored). Built only from the
    // user's text; never from model output. null when the user has named nothing.
    announcement(sessionId, extraTexts) {
      const s = refresh(sessionId);
      const extra = { ids: new Map(), rejected: [] }, byAbs = new Map(Array.from(s.byAbs.entries()));
      let n = s.ids.size;
      for (const t of extraTexts || []) {
        const r = extractTargets(t, { workspace: o.workspace, extensions: o.extensions });
        for (const x of r.targets) { const k = x.abs.toLowerCase(); if (!byAbs.has(k)) { n++; byAbs.set(k, 'T' + n); extra.ids.set('T' + n, x); } }
        for (const x of r.rejected) if (!s.rejected.some((y) => y.token === x.token) && !extra.rejected.some((y) => y.token === x.token)) extra.rejected.push(x);
      }
      const all = Array.from(s.ids.values()).map((e) => ({ id: e.id, rel: e.rel, abs: e.abs })).concat(Array.from(extra.ids.entries()).map(([id, t]) => ({ id, rel: t.rel, abs: t.abs })));
      const rejected = s.rejected.concat(extra.rejected);
      if (!all.length && !rejected.length) return null;
      const lines = all.map((t) => t.id + ': ' + t.rel + (fs.existsSync(t.abs) ? ' (exists)' : ' (new)'));
      return 'Application note (generated by the program from what the user typed, not written by the user): ' + (all.length ? 'the files you may write in this conversation, by identifier: ' + lines.join('; ') + '. Call write_workspace_file with the identifier (target), not a path.' : 'the user has not named a file you can write.') + (rejected.length ? ' Named but not allowed: ' + rejected.slice(0, 3).map((x) => x.token + ' (' + x.reason + ')').join('; ') + '.' : '') + (all.length ? '' : ' Ask the user which file inside the workspace they want.');
    }
  };
}

module.exports = { extractTargets, createTargetBook };

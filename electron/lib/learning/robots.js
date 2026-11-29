'use strict';
/* Robots Exclusion Protocol (RFC 9309), as the collector needs it:
 *   - groups of user-agent lines followed by allow/disallow rules; the group naming our product token wins over "*";
 *   - the most specific (longest) matching rule decides, and Allow wins a tie; "*" matches any run of characters, "$" anchors the end;
 *   - an empty Disallow allows everything;
 *   - fetch outcome: 2xx = parse; 4xx = no robots file, everything allowed; 5xx / unreachable = everything DISALLOWED (the RFC's
 *     "unreachable" rule, so an outage never turns into permission); only the first 500 KiB are parsed.
 * Respecting robots is a courtesy/legal signal, not a security boundary. */
const MAX_BYTES = 500 * 1024;
const PRODUCT = 'sovereignlearning';

function parse(text) {
  const lines = String(text || '').slice(0, MAX_BYTES).split(/\r?\n/);
  const groups = []; let cur = null, lastWasAgent = false;
  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').trim(); if (!line) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase(), val = line.slice(i + 1).trim();
    if (key === 'user-agent') { if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(val.toLowerCase()); lastWasAgent = true; }
    else if (key === 'allow' || key === 'disallow') { if (cur) cur.rules.push({ allow: key === 'allow', path: val }); lastWasAgent = false; }
    else lastWasAgent = false;
  }
  return groups;
}
function pathToRegex(p) {
  const anchored = p.endsWith('$'); const body = anchored ? p.slice(0, -1) : p;
  return new RegExp('^' + body.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + (anchored ? '$' : ''));
}
function rulesFor(groups) {
  const mine = groups.filter((g) => g.agents.some((a) => a === PRODUCT || (a !== '*' && PRODUCT.startsWith(a))));
  const pick = mine.length ? mine : groups.filter((g) => g.agents.includes('*'));
  return [].concat(...pick.map((g) => g.rules));
}
/* -> true when `pathAndQuery` may be fetched */
function allowed(parsed, pathAndQuery) {
  if (parsed === 'ALLOW_ALL') return true;
  if (parsed === 'DISALLOW_ALL') return false;
  const rules = rulesFor(parsed); let best = null;
  for (const r of rules) {
    if (r.path === '') continue;                                   // empty Disallow: no restriction; empty Allow: no effect
    let re; try { re = pathToRegex(r.path); } catch (_) { continue; }
    if (re.test(pathAndQuery)) { const len = r.path.replace(/[*$]/g, '').length; if (!best || len > best.len || (len === best.len && r.allow && !best.allow)) best = { len, allow: r.allow }; }
  }
  return best ? best.allow : true;
}
// from an HTTP outcome to the parsed form
function fromResponse(status, body) {
  if (status >= 200 && status < 300) return parse(body);
  if (status >= 400 && status < 500) return 'ALLOW_ALL';
  return 'DISALLOW_ALL';
}

module.exports = { parse, allowed, fromResponse, PRODUCT, MAX_BYTES };

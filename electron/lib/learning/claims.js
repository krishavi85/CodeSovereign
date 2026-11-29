'use strict';
/* SALE-2 claims: deterministic extraction of narrow technical assertions, and the rules that decide whether two claims contradict.
 * No model is involved, so no model-produced score exists to be trusted. Four claim kinds, each a (subject, qualifier) -> value fact:
 *   release            "<Name> <version> was released on <date>"          subject=name qualifier=version value=YYYY-MM-DD
 *   requirement        "<Name> <version> requires <Dep> <op> <version>"   subject=name@version qualifier=dep value=<op><version>
 *   deprecation        "<Name> <x> is deprecated ... removed in <y>"      subject=name@x qualifier=removed_in value=<y>
 *   vulnerability_fix  "CVE-YYYY-N ... fixed in <Name> <version>"         subject=cve qualifier=name value=<version>
 * Anything else is not a claim (it is still text in an accepted document, but it carries no structured assertion). */
const crypto = require('crypto');

const NAME = '([A-Za-z][A-Za-z0-9.+_-]{1,40}(?: [A-Z][A-Za-z0-9.+_-]{1,20})?)';
const VER = 'v?(\\d+(?:\\.\\d+){1,3}(?:[-+][0-9A-Za-z.]+)?)';
const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DATE = '(\\d{4}-\\d{2}-\\d{2}|' + MONTH + '\\.? \\d{1,2},? \\d{4}|\\d{1,2} ' + MONTH + '\\.? \\d{4})';
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function isoDate(s) {
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) { m = /^([A-Za-z]+)\.? (\d{1,2}),? (\d{4})$/.exec(s); if (m) m = [null, m[3], MON[m[1].slice(0, 3).toLowerCase()], m[2]]; }
  if (!m) { m = /^(\d{1,2}) ([A-Za-z]+)\.? (\d{4})$/.exec(s); if (m) m = [null, m[3], MON[m[2].slice(0, 3).toLowerCase()], m[1]]; }
  if (!m || !m[2]) return null;
  const y = +m[1], mo = +m[2], d = +m[3]; const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d || y < 1990 || y > 2100) return null;
  return dt.toISOString().slice(0, 10);
}
const nm = (s) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const ver = (s) => s.replace(/^v/i, '');

const RULES = [
  { kind: 'release', re: new RegExp(NAME + ' ' + VER + ' (?:was |is )?(?:released|published|shipped|made available|became generally available|went GA)(?: on| in)? ' + DATE, 'g'), make: (m) => { const d = isoDate(m[3]); return d && { subject: nm(m[1]), qualifier: ver(m[2]), value: d }; } },
  { kind: 'requirement', re: new RegExp(NAME + ' ' + VER + ' requires ' + NAME + ' (>=|>|<=|<|=|~|\\^)?\\s?' + VER, 'g'), make: (m) => ({ subject: nm(m[1]) + '@' + ver(m[2]), qualifier: nm(m[3]), value: (m[4] || '>=') + ver(m[5]) }) },
  { kind: 'deprecation', re: new RegExp(NAME + ' ' + VER + ' is deprecated(?:[^.\\n]{0,60}?)(?:and )?(?:will be |is )?removed in (?:version )?' + VER, 'g'), make: (m) => ({ subject: nm(m[1]) + '@' + ver(m[2]), qualifier: 'removed_in', value: ver(m[3]) }) },
  { kind: 'vulnerability_fix', re: new RegExp('(CVE-\\d{4}-\\d{4,7})[^.\\n]{0,120}?(?:is |was |has been )?fixed in ' + NAME + ' ' + VER, 'g'), make: (m) => ({ subject: m[1].toUpperCase(), qualifier: nm(m[2]), value: ver(m[3]) }) }
];

/* extract(text) -> [{ kind, subject, qualifier, value, excerpt, offset }] ; the excerpt is the sentence (≤ 240 chars) the claim came from. */
function extract(text) {
  const out = []; const seen = new Set(); const s = String(text || '').slice(0, 400000);
  for (const rule of RULES) {
    rule.re.lastIndex = 0; let m;
    while ((m = rule.re.exec(s)) && out.length < 200) {
      const c = rule.make(m); if (!c) continue;
      const key = rule.kind + '|' + c.subject + '|' + c.qualifier + '|' + c.value; if (seen.has(key)) continue; seen.add(key);
      const from = Math.max(0, s.lastIndexOf('\n', m.index), s.lastIndexOf('. ', m.index) + 1); const toDot = s.indexOf('. ', m.index + m[0].length - 1); const to = Math.min(toDot < 0 ? s.length : toDot + 1, from + 240 + m[0].length);
      out.push(Object.assign({ kind: rule.kind, excerpt: s.slice(from, to).replace(/\s+/g, ' ').trim().slice(0, 240), offset: m.index }, c));
    }
  }
  return out;
}

const claimId = (scope, c) => 'clm_' + crypto.createHash('sha256').update([scope, c.kind, c.subject, c.qualifier, c.value].join('\u0001')).digest('hex').slice(0, 24);

/* Two claims about the same (scope, kind, subject, qualifier) with different values contradict each other, except where a kind allows several
 * values: a vulnerability may be fixed in several branches, so for vulnerability_fix a different value on a different MAJOR.MINOR line is not a conflict. */
function contradicts(a, b) {
  if (a.scope !== b.scope || a.kind !== b.kind || a.subject !== b.subject || a.qualifier !== b.qualifier || a.value === b.value) return false;
  if (a.kind === 'vulnerability_fix') { const line = (v) => v.split('.').slice(0, 2).join('.'); return line(a.value) === line(b.value); }
  return true;
}

/* Resolution is deterministic and conservative:
 *   - the same source and URL stating a newer value supersedes its own older statement (a corrected page);
 *   - otherwise exactly one side backed by PRIMARY evidence (and the other only by secondary) wins;
 *   - everything else stays unresolved: BOTH claims are disputed and neither is presented as settled fact. */
function resolve(a, b, evA, evB) {
  const cls = (ev) => (ev.some((e) => e.evidence_class === 'primary') ? 'primary' : 'secondary');
  const sameDoc = evA.some((x) => evB.some((y) => x.source_id === y.source_id));
  if (sameDoc && a.as_of !== b.as_of) return a.as_of > b.as_of ? { resolution: 'a_wins', rule: 'newer_statement_from_same_source' } : { resolution: 'b_wins', rule: 'newer_statement_from_same_source' };
  const ca = cls(evA), cb = cls(evB);
  if (ca === 'primary' && cb !== 'primary') return { resolution: 'a_wins', rule: 'primary_over_secondary' };
  if (cb === 'primary' && ca !== 'primary') return { resolution: 'b_wins', rule: 'primary_over_secondary' };
  return { resolution: 'unresolved', rule: ca === 'primary' ? 'two_primary_sources_disagree' : 'no_primary_evidence' };
}

module.exports = { extract, contradicts, resolve, claimId, isoDate };

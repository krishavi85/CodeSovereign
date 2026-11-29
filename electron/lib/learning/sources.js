'use strict';
/* Source policies. A source is an explicit, reviewable grant: ONE host, exact start URLs, a URL prefix that links found in its feeds must
 * stay under, the license the USER attests for it (with the terms URL), and per-source permissions. Defaults are closed:
 *   discover/fetch/index/summarize/cite: only what the user ticks; train: ALWAYS false in this build (a database trigger enforces it);
 *   execute: not a permission at all.
 * A source is approved for its EXACT parameters through the same fail-closed native dialog as Model Studio jobs; changing any
 * parameter means proposing a new source (a trigger forbids editing an approved one). */
const crypto = require('crypto');
const ssrf = require('./ssrf');
const { canonicalJson } = require('../modelstudio/dataset/normalize');

const TOPICS = ['web_mobile_frameworks', 'backend_databases', 'security_updates', 'ai_models_coding_agents', 'software_engineering', 'ai_research'];
const KINDS = ['feed', 'page'];
const PERMS = ['discover', 'fetch', 'index', 'summarize', 'cite'];
const LIMIT_DEFAULTS = { maxBytesPerDoc: 1024 * 1024, maxDocsPerRun: 30, minIntervalMs: 2000 };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function bad(msg) { const e = new Error(msg); e.code = 'BAD_REQUEST'; return e; }

/* -> normalised, hash-bound parameters, or throws BAD_REQUEST */
function normalize(req, ctx) {
  const c = ctx || {};
  const name = String(req.name || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._()/-]{1,79}$/.test(name)) throw bad('the source name must be 2 to 80 plain characters');
  if (!TOPICS.includes(req.topic)) throw bad('unknown topic');
  if (!KINDS.includes(req.kind)) throw bad('kind must be feed or page');
  if (!Array.isArray(req.urls) || req.urls.length < 1 || req.urls.length > 20) throw bad('give 1 to 20 exact URLs');
  const vet = (u) => { const v = ssrf.vetUrl(u, { testMode: c.testMode }); if (!v.ok) throw bad('URL refused: ' + v.reason); return v; };
  const first = vet(req.urls[0]); const host = first.host;
  const urls = [...new Set(req.urls.map((u) => { const v = ssrf.vetUrl(u, { allowedHost: host, testMode: c.testMode }); if (!v.ok) throw bad('URL refused: ' + v.reason); return v.url.toString(); }))].sort();
  const prefixRaw = req.urlPrefix || first.url.origin + '/';
  const pv = ssrf.vetUrl(prefixRaw, { allowedHost: host, testMode: c.testMode }); if (!pv.ok) throw bad('URL prefix refused: ' + pv.reason);
  const urlPrefix = pv.url.toString();
  const lic = req.license || {};
  if (!/^[A-Za-z0-9.+() -]{1,60}$/.test(String(lic.id || ''))) throw bad('state the license that applies (for example "CC-BY-4.0" or "MIT"); "unknown" is not accepted as an attestation');
  if (/^(unknown|none|n\/a|unlicensed)$/i.test(String(lic.id))) throw bad('an unknown license cannot be attested; do not approve this source');
  const tv = ssrf.vetUrl(lic.termsUrl, { testMode: c.testMode }); if (!tv.ok) throw bad('terms URL refused: ' + tv.reason);
  const p = req.permissions || {};
  if (p.train === true) throw bad('training use of internet content is not available in this build');
  if (Object.prototype.hasOwnProperty.call(p, 'execute')) throw bad('execute is never a source permission');
  const permissions = {}; for (const k of PERMS) permissions[k] = p[k] === true;
  permissions.train = false;
  if (!permissions.fetch) throw bad('fetch must be allowed, or the source does nothing');
  const l = Object.assign({}, LIMIT_DEFAULTS, req.limits || {});
  const int = (v, lo, hi, w) => { if (!Number.isInteger(v) || v < lo || v > hi) throw bad(w + ' must be between ' + lo + ' and ' + hi); return v; };
  const limits = { maxBytesPerDoc: int(l.maxBytesPerDoc, 1024, 2 * 1024 * 1024, 'maxBytesPerDoc'), maxDocsPerRun: int(l.maxDocsPerRun, 1, 120, 'maxDocsPerRun'), minIntervalMs: int(l.minIntervalMs, c.testMode ? 0 : 500, 60000, 'minIntervalMs') };
  return { name, topic: req.topic, kind: req.kind, host, urls, urlPrefix, license: { id: String(lic.id), termsUrl: tv.url.toString() }, permissions, limits };
}
const hashOf = (norm) => sha(canonicalJson(norm));

function summary(n) {
  const allowed = PERMS.filter((k) => n.permissions[k]).join(', ');
  return 'Allow CodeSovereign to download from ' + n.host + ' (' + n.urls.length + ' exact URL' + (n.urls.length > 1 ? 's' : '') + (n.kind === 'feed' ? ', and links found in that feed under ' + n.urlPrefix : '') + '). You attest its license is "' + n.license.id + '" (terms: ' + n.license.termsUrl + '). Allowed uses: ' + allowed + '. Training: NOT allowed. Nothing downloaded is ever executed. Limits: ' + n.limits.maxDocsPerRun + ' documents per run, ' + Math.round(n.limits.maxBytesPerDoc / 1024) + ' KiB each.';
}

module.exports = { normalize, hashOf, summary, TOPICS, KINDS, PERMS, LIMIT_DEFAULTS };

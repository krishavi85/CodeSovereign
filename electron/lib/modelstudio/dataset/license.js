'use strict';
/* License assessment for a dataset source. Two rules matter more than the detector:
 *   1. An unknown, ambiguous or incompatible license BLOCKS the source. "Publicly accessible" is not permission.
 *   2. The only way past a missing/unusable license is the user's explicit attestation that they OWN the code (or hold the
 *      right to use it for training) - recorded, audited, and shown in the manifest as LicenseRef-user-owned.
 * Detection is by distinctive phrases in the license text; it is a heuristic and not legal advice. Copyleft licenses
 * (GPL/AGPL/LGPL/MPL/EPL...) are treated as incompatible for model training by default: whether a trained model is a derivative
 * work is unsettled, so this build refuses them rather than guess. */
const fs = require('fs');
const path = require('path');

const ALLOWED = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'Unlicense', 'CC0-1.0', '0BSD', 'Zlib'];
const KNOWN_BLOCKED = ['GPL-2.0', 'GPL-3.0', 'AGPL-3.0', 'LGPL-2.1', 'LGPL-3.0', 'MPL-2.0', 'EPL-2.0', 'CC-BY-NC', 'SSPL-1.0', 'BUSL-1.1', 'Proprietary'];
const LICENSE_FILES = /^(licen[sc]e|copying|unlicense|licen[sc]e[-_.].*)(\.(md|txt|rst))?$/i;

const SIGNATURES = [
  ['AGPL-3.0', (t) => /gnu affero general public license/.test(t)],
  ['LGPL-3.0', (t) => /gnu lesser general public license/.test(t) && /version 3/.test(t)],
  ['LGPL-2.1', (t) => /gnu (lesser|library) general public license/.test(t) && /version 2/.test(t)],
  ['GPL-3.0', (t) => /gnu general public license/.test(t) && /version 3/.test(t)],
  ['GPL-2.0', (t) => /gnu general public license/.test(t) && /version 2/.test(t)],
  ['MPL-2.0', (t) => /mozilla public license/.test(t) && /2\.0/.test(t)],
  ['EPL-2.0', (t) => /eclipse public license/.test(t)],
  ['SSPL-1.0', (t) => /server side public license/.test(t)],
  ['BUSL-1.1', (t) => /business source license/.test(t)],
  ['CC-BY-NC', (t) => /creative commons/.test(t) && /(non-?commercial)/.test(t)],
  ['Apache-2.0', (t) => /apache license/.test(t) && /version 2\.0/.test(t)],
  ['CC0-1.0', (t) => /cc0 1\.0 universal|creative commons zero/.test(t)],
  ['Unlicense', (t) => /this is free and unencumbered software released into the public domain/.test(t)],
  ['BSD-3-Clause', (t) => /redistribution and use in source and binary forms/.test(t) && /neither the name of/.test(t)],
  ['BSD-2-Clause', (t) => /redistribution and use in source and binary forms/.test(t) && !/neither the name of/.test(t)],
  ['MIT', (t) => /permission is hereby granted, free of charge/.test(t) && /the above copyright notice and this permission notice/.test(t)],
  ['ISC', (t) => /permission to use, copy, modify, and\/or distribute this software for any purpose with or without fee/.test(t) && /provided that the above copyright notice/.test(t)],
  ['0BSD', (t) => /permission to use, copy, modify, and\/or distribute this software for any purpose with or without fee is hereby granted/.test(t) && !/provided that the above copyright notice/.test(t)],
  ['Zlib', (t) => /altered source versions must be plainly marked/.test(t)],
  ['Proprietary', (t) => /all rights reserved/.test(t) && !/permission is hereby granted|redistribution and use|apache license|free software/.test(t)]
];

function detectFromText(raw) {
  const t = String(raw || '').toLowerCase().replace(/\s+/g, ' ');
  const found = SIGNATURES.filter(([, f]) => f(t)).map(([id]) => id);
  // a copyleft text quotes weaker phrases rarely, but "GPL + exception" files exist: keep every match so the caller can see ambiguity
  return found;
}

// SPDX expression from a manifest field: "MIT", "MIT OR Apache-2.0", "(MIT AND Zlib)". OR: one allowed option is enough. AND: all must be allowed.
function evalSpdx(expr) {
  const s = String(expr || '').trim().replace(/^\(|\)$/g, '');
  if (!s || s.length > 120 || /\bWITH\b/i.test(s)) return null;
  const norm = (x) => { const k = x.trim(); const hit = [...ALLOWED, ...KNOWN_BLOCKED].find((a) => a.toLowerCase() === k.toLowerCase()); return hit || k; };
  if (/\bOR\b/i.test(s)) { const ids = s.split(/\s+OR\s+/i).map(norm); return { id: ids.join(' OR '), allowed: ids.some((i) => ALLOWED.includes(i)) }; }
  if (/\bAND\b/i.test(s)) { const ids = s.split(/\s+AND\s+/i).map(norm); return { id: ids.join(' AND '), allowed: ids.every((i) => ALLOWED.includes(i)) }; }
  const id = norm(s); return { id, allowed: ALLOWED.includes(id) };
}

function manifestHint(dir) {
  try {
    const pj = path.join(dir, 'package.json');
    if (fs.existsSync(pj) && fs.statSync(pj).size < 1 << 20) { const j = JSON.parse(fs.readFileSync(pj, 'utf8')); if (typeof j.license === 'string') return { file: 'package.json', expr: j.license }; }
  } catch (_) { /* */ }
  for (const f of ['Cargo.toml', 'pyproject.toml']) {
    try {
      const p = path.join(dir, f);
      if (fs.existsSync(p) && fs.statSync(p).size < 1 << 20) { const m = /^\s*license\s*=\s*["']([^"']{1,100})["']/m.exec(fs.readFileSync(p, 'utf8')); if (m) return { file: f, expr: m[1] }; }
    } catch (_) { /* */ }
  }
  return null;
}

// Look at a repository root: LICENSE-style files first, a manifest field second.
function detectForDirectory(dir) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => LICENSE_FILES.test(n)); } catch (_) { /* */ }
  const ids = new Set(); const files = [];
  for (const n of names.sort()) {
    try {
      const p = path.join(dir, n);
      const st = fs.lstatSync(p);
      if (!st.isFile() || st.size > 1 << 20) continue;
      const found = detectFromText(fs.readFileSync(p, 'utf8'));
      files.push({ file: n, ids: found });
      found.forEach((i) => ids.add(i));
    } catch (_) { /* */ }
  }
  const hint = manifestHint(dir);
  return { files, ids: [...ids], hint };
}

/* Decide. input: { detected:{ids,files,hint}, declared, ownership, attested, scope } -> { verdict, license_id, reason, detected }
 * `declared` is what the user typed; it can NARROW trust (a mismatch with the detected license blocks) but never widens it. */
function assess(input) {
  const d = input.detected || { ids: [], files: [], hint: null };
  const detectedId = d.ids.length ? d.ids.join(' AND ') : null;
  const base = { detected: detectedId || (d.hint ? d.hint.expr : null) };
  const declared = input.declared ? String(input.declared).trim() : '';

  if (input.ownership === 'owned') {
    if (input.attested !== true) return Object.assign(base, { verdict: 'blocked', license_id: 'LicenseRef-user-owned', reason: 'ownership was claimed without the explicit attestation' });
    return Object.assign(base, { verdict: 'allowed', license_id: 'LicenseRef-user-owned', reason: 'the user attested that they own this code or hold the right to use it for training' });
  }
  // third-party code: a recognised permissive license must be detected in the source itself
  if (d.ids.length > 1) {
    const allOk = d.ids.every((i) => ALLOWED.includes(i));
    if (!allOk) return Object.assign(base, { verdict: 'blocked', license_id: detectedId, reason: 'more than one license was detected and at least one is not permitted (' + detectedId + '); ambiguous, so blocked' });
  }
  let id = null, allowed = false, from = null;
  if (d.ids.length) { id = d.ids.length > 1 ? d.ids.join(' AND ') : d.ids[0]; allowed = d.ids.every((i) => ALLOWED.includes(i)); from = 'license file'; }
  else if (d.hint) { const e = evalSpdx(d.hint.expr); if (e) { id = e.id; allowed = e.allowed; from = d.hint.file; } }
  if (!id) return Object.assign(base, { verdict: 'blocked', license_id: 'UNKNOWN', reason: 'no recognisable license was found. Unknown means blocked: being publicly readable is not permission to train on it' });
  if (!allowed) return Object.assign(base, { verdict: 'blocked', license_id: id, reason: id + ' (' + from + ') is not on the permitted list for training data (' + ALLOWED.join(', ') + ')' });
  if (declared && declared.toLowerCase() !== id.toLowerCase() && !(id.includes(' ') && id.toLowerCase().includes(declared.toLowerCase()))) {
    return Object.assign(base, { verdict: 'blocked', license_id: id, reason: 'the declared license (' + declared + ') does not match the detected license (' + id + '); resolve the mismatch first' });
  }
  return Object.assign(base, { verdict: 'allowed', license_id: id, reason: 'detected ' + id + ' in the ' + from });
}

module.exports = { ALLOWED, KNOWN_BLOCKED, detectFromText, detectForDirectory, evalSpdx, assess, LICENSE_FILES };

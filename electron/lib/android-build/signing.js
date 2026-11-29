'use strict';
/* A15: the reproducibility signing fixture and a reader for the APK Signing Block.
 *
 * The fixture is a PUBLIC, debug-only test key (see signing-fixture/README.md). It is used only when a Sandbox run is started with the explicit
 * reproducibility option; it is refused for projects that define their own signing; the fixed Gradle commands only build the debug variant.
 * Nothing here reads or copies a real developer key. The host observes what really signed the APK by reading the APK Signing Block it gets back
 * (untrusted data), instead of trusting what the VM says. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FIXTURE_DIR = path.join(__dirname, 'signing-fixture');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

/* the fixture, checked: manifest says debug-only / not secret, and the keystore bytes match the recorded hash */
function loadFixture(dir) {
  const d = dir || FIXTURE_DIR;
  let m; try { m = JSON.parse(fs.readFileSync(path.join(d, 'fixture.json'), 'utf8')); } catch (_) { return { ok: false, reason: 'SIGNING_FIXTURE_MISSING' }; }
  if (!m || m.debugOnly !== true || m.secret !== false || m.neverForRelease !== true || typeof m.id !== 'string' || !/^[0-9a-f]{64}$/.test(String(m.keystoreSha256)) || !/^[0-9a-f]{64}$/.test(String(m.certSha256))) return { ok: false, reason: 'SIGNING_FIXTURE_INVALID' };
  if (m.keystoreFile !== path.basename(String(m.keystoreFile)) || /[\\/]/.test(String(m.keystoreFile))) return { ok: false, reason: 'SIGNING_FIXTURE_INVALID' };
  const ks = path.join(d, m.keystoreFile); let st; try { st = fs.lstatSync(ks); } catch (_) { return { ok: false, reason: 'SIGNING_FIXTURE_MISSING' }; }
  if (!st.isFile() || st.size > 64 * 1024) return { ok: false, reason: 'SIGNING_FIXTURE_INVALID' };
  const bytes = fs.readFileSync(ks);
  if (sha256(bytes) !== m.keystoreSha256) return { ok: false, reason: 'SIGNING_FIXTURE_CHANGED' };
  // the public certificate is pinned too: it must match the recorded hash and be valid today
  let cer; try { cer = fs.readFileSync(path.join(d, String(m.certFile || ''))); } catch (_) { return { ok: false, reason: 'SIGNING_FIXTURE_MISSING' }; }
  if (sha256(cer) !== m.certSha256) return { ok: false, reason: 'SIGNING_FIXTURE_CHANGED' };
  try { const x = new crypto.X509Certificate(cer); const now = Date.now(); if (now < Date.parse(x.validFrom) || now > Date.parse(x.validTo)) return { ok: false, reason: 'SIGNING_FIXTURE_EXPIRED' }; } catch (_) { return { ok: false, reason: 'SIGNING_FIXTURE_INVALID' }; }
  return { ok: true, id: m.id, keystorePath: ks, keystoreFile: m.keystoreFile, keystoreSha256: m.keystoreSha256, certSha256: m.certSha256, alias: m.alias };
}

/* the fixture must never meet a project that does its own signing or release configuration: any mention in a Gradle script refuses the option */
const SIGNING_WORDS = /\b(signingConfigs?|storeFile|storePassword|keyAlias|keyPassword|keystore\.properties|\.jks|\.keystore)\b/i;
function checkProjectForSigning(projectDir) {
  const hits = [];
  (function walk(d, depth) {
    if (depth > 4) return;
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of es) {
      if (e.name === 'build' || e.name === '.gradle' || e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p, depth + 1); continue; }
      if (!/\.(gradle|kts|properties)$/i.test(e.name)) continue;
      try { const s = fs.statSync(p); if (s.size > 512 * 1024) { hits.push(path.relative(projectDir, p) + ' (too large to check)'); continue; } if (SIGNING_WORDS.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(projectDir, p)); } catch (_) { hits.push(path.relative(projectDir, p) + ' (unreadable)'); }
    }
  })(projectDir, 0);
  return { ok: hits.length === 0, files: hits.slice(0, 10) };
}

/* ---- the APK Signing Block (v2/v3), read from the bytes ---- */
const SIG_MAGIC = Buffer.from('APK Sig Block 42');
const u32 = (b, o) => b.readUInt32LE(o);
function u64(b, o) { const v = b.readBigUInt64LE(o); return v > BigInt(Number.MAX_SAFE_INTEGER) ? -1 : Number(v); }
function lp(b, o, end) { if (o + 4 > end) return null; const n = u32(b, o); if (o + 4 + n > end) return null; return { data: b.subarray(o + 4, o + 4 + n), next: o + 4 + n }; }

/* returns { ok, centralDirOffset, block: {offset,size,sha256}, schemes: [..], certSha256, contentDigest } or { ok:false, reason } */
function apkSigningInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return { ok: false, reason: 'APK_TOO_SMALL' };
  let eocd = -1; for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) { if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) return { ok: false, reason: 'APK_NO_EOCD' };
  const cd = u32(buf, eocd + 16);
  if (cd < 32 || cd > buf.length) return { ok: false, reason: 'APK_BAD_CENTRAL_DIRECTORY' };
  if (!buf.subarray(cd - 16, cd).equals(SIG_MAGIC)) return { ok: false, reason: 'APK_NOT_SIGNED_WITH_BLOCK' };
  const size = u64(buf, cd - 24); if (size < 24 || size > cd) return { ok: false, reason: 'APK_BAD_SIGNING_BLOCK' };
  const start = cd - size - 8; if (start < 0 || u64(buf, start) !== size) return { ok: false, reason: 'APK_BAD_SIGNING_BLOCK' };
  const schemes = []; let v2 = null;
  for (let p = start + 8; p < cd - 24;) {
    const l = u64(buf, p); if (l < 4 || p + 8 + l > cd - 24) return { ok: false, reason: 'APK_BAD_SIGNING_BLOCK' };
    const id = u32(buf, p + 8); if (id === 0x7109871a) { v2 = buf.subarray(p + 12, p + 8 + l); schemes.push('v2'); } else if (id === 0xf05368c0) schemes.push('v3'); else if (id === 0x42726577) schemes.push('padding'); else schemes.push('0x' + id.toString(16));
    p += 8 + l;
  }
  const out = { ok: true, centralDirOffset: cd, block: { offset: start, size: size + 8, sha256: sha256(buf.subarray(start, cd)) }, schemes };
  if (v2) {
    try {
      const signers = lp(v2, 0, v2.length); const signer = lp(signers.data, 0, signers.data.length); const signed = lp(signer.data, 0, signer.data.length);
      const digests = lp(signed.data, 0, signed.data.length); const certs = lp(signed.data, digests.next, signed.data.length); const cert = lp(certs.data, 0, certs.data.length);
      const dg = lp(digests.data, 0, digests.data.length); const dig = lp(dg.data, 4, dg.data.length);
      out.certSha256 = sha256(cert.data); out.contentDigest = dig.data.toString('hex');
    } catch (_) { return { ok: false, reason: 'APK_BAD_V2_BLOCK' }; }
  }
  return out;
}

module.exports = { FIXTURE_DIR, loadFixture, checkProjectForSigning, apkSigningInfo };

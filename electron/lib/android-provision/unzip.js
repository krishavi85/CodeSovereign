'use strict';
/* A small, strict ZIP extractor (the application has no unzip library). It exists so that an archive is never handed to a shell or to another
 * program, and so that every entry is checked BEFORE a byte is written:
 *   - names: no absolute paths, drive letters, ":" (alternate streams), backslashes, "..", empty or dot segments, trailing dot/space segments,
 *     Windows reserved device names, control characters, or two entries that differ only by case;
 *   - kinds: regular files and directories only (symbolic links and anything else are refused), no encryption, STORE or DEFLATE only;
 *   - sizes: per-entry and total caps, the inflated size must equal the declared size and the CRC-32 must match (a zip bomb stops at the cap);
 *   - destination: must not exist yet or be empty, every file is created exclusively (never overwritten) and must resolve inside it.
 * ZIP64 archives are refused (the pinned archives are far below 4 GB). */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; } return t; })();
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

class ZipError extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }

function checkName(name) {
  if (!name || /[\u0000-\u001f]/.test(name) || /\\/.test(name) || /^\//.test(name) || /^[A-Za-z]:/.test(name) || /:/.test(name)) throw new ZipError('ZIP_BAD_NAME', 'unsafe entry name');
  const parts = name.replace(/\/$/, '').split('/');
  for (const p of parts) {
    if (p === '' || p === '.' || p === '..' || /[. ]$/.test(p) || RESERVED.test(p)) throw new ZipError('ZIP_BAD_NAME', 'unsafe entry name');
  }
  return parts;
}

function readCentral(fd, size) {
  const tailLen = Math.min(size, 65557); const tail = Buffer.alloc(tailLen); fs.readSync(fd, tail, 0, tailLen, size - tailLen);
  let e = -1; for (let i = tailLen - 22; i >= 0; i--) { if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; } }
  if (e < 0) throw new ZipError('ZIP_NOT_A_ZIP', 'no end-of-central-directory record');
  const total = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
  if (total === 0xFFFF || cdSize === 0xFFFFFFFF || cdOff === 0xFFFFFFFF) throw new ZipError('ZIP_ZIP64', 'ZIP64 archives are not supported');
  if (cdOff + cdSize > size) throw new ZipError('ZIP_CORRUPT', 'central directory outside the file');
  const cd = Buffer.alloc(cdSize); fs.readSync(fd, cd, 0, cdSize, cdOff);
  const entries = []; let p = 0;
  for (let i = 0; i < total; i++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new ZipError('ZIP_CORRUPT', 'bad central directory entry');
    const madeBy = cd.readUInt16LE(p + 4), flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16), csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
    const nl = cd.readUInt16LE(p + 28), xl = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32), attr = cd.readUInt32LE(p + 38), off = cd.readUInt32LE(p + 42);
    if (p + 46 + nl + xl + cl > cd.length) throw new ZipError('ZIP_CORRUPT', 'entry runs past the directory');
    const name = cd.toString((flags & 0x800) ? 'utf8' : 'latin1', p + 46, p + 46 + nl);
    entries.push({ name, flags, method, crc, csize, usize, off, unixMode: (madeBy >> 8) === 3 ? (attr >>> 16) : 0, dosDir: !!(attr & 0x10) });
    p += 46 + nl + xl + cl;
  }
  return entries;
}

function crcTransform(expect) {
  let c = 0xFFFFFFFF, n = 0;
  const t = new Transform({
    transform(chunk, _enc, cb) {
      n += chunk.length; if (n > expect.usize) return cb(new ZipError('ZIP_TOO_LARGE', 'entry inflated past its declared size'));
      for (let i = 0; i < chunk.length; i++) c = CRC[(c ^ chunk[i]) & 0xFF] ^ (c >>> 8);
      cb(null, chunk);
    },
    flush(cb) { if (n !== expect.usize) return cb(new ZipError('ZIP_SIZE', 'entry size differs from its header')); if (((c ^ 0xFFFFFFFF) >>> 0) !== expect.crc) return cb(new ZipError('ZIP_CRC', 'entry CRC-32 mismatch')); cb(); }
  });
  return t;
}

async function extractZip(zipPath, destDir, opts) {
  const o = Object.assign({ maxEntries: 20000, maxEntryBytes: 1024 * 1024 * 1024, maxTotalBytes: 3 * 1024 * 1024 * 1024 }, opts || {});
  if (fs.existsSync(destDir) && fs.readdirSync(destDir).length) throw new ZipError('ZIP_DEST_NOT_EMPTY', 'destination is not empty');
  fs.mkdirSync(destDir, { recursive: true });
  const root = path.resolve(destDir) + path.sep;
  const fd = fs.openSync(zipPath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const entries = readCentral(fd, size);
    if (!entries.length || entries.length > o.maxEntries) throw new ZipError('ZIP_ENTRY_COUNT', 'unexpected number of entries');
    // validate everything first, write afterwards
    const seen = new Set(); let total = 0;
    for (const e of entries) {
      const parts = checkName(e.name); const key = parts.join('/').toLowerCase();
      if (seen.has(key)) throw new ZipError('ZIP_DUPLICATE', 'two entries with the same (case-insensitive) name');
      seen.add(key);
      const isDir = e.name.endsWith('/');
      if (e.flags & 1) throw new ZipError('ZIP_ENCRYPTED', 'encrypted entry');
      const type = e.unixMode & 0o170000;
      if (type && type !== 0o100000 && type !== 0o040000) throw new ZipError('ZIP_SPECIAL_ENTRY', 'symbolic link or special file refused');
      if (isDir) continue;
      if (e.dosDir) throw new ZipError('ZIP_BAD_NAME', 'directory flag on a file name');
      if (e.method !== 0 && e.method !== 8) throw new ZipError('ZIP_METHOD', 'unsupported compression method');
      if (e.csize === 0xFFFFFFFF || e.usize === 0xFFFFFFFF) throw new ZipError('ZIP_ZIP64', 'ZIP64 entry');
      if (e.usize > o.maxEntryBytes) throw new ZipError('ZIP_TOO_LARGE', 'entry too large');
      total += e.usize; if (total > o.maxTotalBytes) throw new ZipError('ZIP_TOO_LARGE', 'archive too large');
      if (e.off + 30 + e.csize > size) throw new ZipError('ZIP_CORRUPT', 'entry runs past the file');
    }
    let files = 0, bytes = 0;
    for (const e of entries) {
      const rel = e.name.replace(/\/$/, '');
      const abs = path.resolve(destDir, ...rel.split('/'));
      if (!(abs + path.sep).startsWith(root) || abs + path.sep === root) throw new ZipError('ZIP_BAD_NAME', 'entry resolves outside the destination');
      if (e.name.endsWith('/')) { fs.mkdirSync(abs, { recursive: true }); continue; }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const lh = Buffer.alloc(30); fs.readSync(fd, lh, 0, 30, e.off);
      if (lh.readUInt32LE(0) !== 0x04034b50) throw new ZipError('ZIP_CORRUPT', 'bad local header');
      const start = e.off + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
      if (start + e.csize > size) throw new ZipError('ZIP_CORRUPT', 'entry data runs past the file');
      const out = fs.createWriteStream(abs, { flags: 'wx', mode: 0o644 });          // exclusive: an existing file is an error, never overwritten
      const src = e.csize === 0 ? require('stream').Readable.from([]) : fs.createReadStream(zipPath, { start, end: start + e.csize - 1 });
      try { await pipeline(...[src].concat(e.method === 8 ? [zlib.createInflateRaw()] : [], [crcTransform(e), out])); }
      catch (err) { if (err && err.code && /^ZIP_/.test(err.code)) throw err; if (err && /incorrect|invalid|unexpected end|data error|header/i.test(String(err.message))) throw new ZipError('ZIP_CORRUPT', 'corrupt compressed data'); throw err; }
      files++; bytes += e.usize;
    }
    return { entries: entries.length, files, bytes };
  } finally { fs.closeSync(fd); }
}

module.exports = { extractZip, ZipError, checkName };

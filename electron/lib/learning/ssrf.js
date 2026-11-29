'use strict';
/* Network-destination vetting for the learning collector. Stricter than electron/lib/net.js (which is part of the PR #17 surface and is
 * left untouched): SALE-0 measured six special-purpose address classes that helper treats as public. Here an address is usable only if it
 * is GLOBAL unicast; every special-purpose block of the IANA registries is refused, and addresses that EMBED an IPv4 address (IPv4-mapped,
 * NAT64, 6to4) are judged by the embedded address or refused outright.
 *
 * What this protects: a source's hostname resolving (now, or after a DNS change) to a private, loopback, link-local, multicast,
 * documentation, benchmarking or otherwise non-global address. What it does not: a hostile *public* server, and anything an OS firewall
 * would enforce (there is no OS sandbox in this build). */
const net = require('net');

function parseV4(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  if (b.some((x, i) => x > 255 || (String(m[i + 1]).length > 1 && String(m[i + 1])[0] === '0'))) return null;   // leading zeros are ambiguous (octal): refuse
  return b;
}
function parseV6(s) {
  if (s.includes('%') || !s.includes(':')) return null;                  // zone ids and non-IPv6 text
  let tail = null;
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) { tail = parseV4(v4[1]); if (!tail) return null; s = s.slice(0, v4.index) + ((tail[0] << 8) | tail[1]).toString(16) + ':' + ((tail[2] << 8) | tail[3]).toString(16); }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parse = (x) => (x === '' ? [] : x.split(':'));
  const head = parse(halves[0]), rest = halves.length === 2 ? parse(halves[1]) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (halves.length === 2 && head.length + rest.length > 7) return null;
  const groups = halves.length === 1 ? head : head.concat(new Array(8 - head.length - rest.length).fill('0'), rest);
  const bytes = [];
  for (const g of groups) { if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null; const n = parseInt(g, 16); bytes.push(n >> 8, n & 255); }
  return bytes.length === 16 ? bytes : null;
}

const V4_BLOCKS = [
  ['0.0.0.0', 8, 'this-network'], ['10.0.0.0', 8, 'private'], ['100.64.0.0', 10, 'shared-address-space (CGNAT)'], ['127.0.0.0', 8, 'loopback'], ['169.254.0.0', 16, 'link-local'],
  ['172.16.0.0', 12, 'private'], ['192.0.0.0', 24, 'IETF protocol assignments'], ['192.0.2.0', 24, 'documentation'], ['192.88.99.0', 24, '6to4 relay (deprecated)'], ['192.168.0.0', 16, 'private'],
  ['198.18.0.0', 15, 'benchmarking'], ['198.51.100.0', 24, 'documentation'], ['203.0.113.0', 24, 'documentation'], ['224.0.0.0', 4, 'multicast'], ['240.0.0.0', 4, 'reserved / broadcast']
].map(([a, bits, why]) => ({ base: parseV4(a), bits, why }));

const inV4 = (b, base, bits) => { for (let i = 0; i < bits; i++) { if (((b[i >> 3] >> (7 - (i & 7))) & 1) !== ((base[i >> 3] >> (7 - (i & 7))) & 1)) return false; } return true; };
const hex = (a) => a.map((x) => x.toString(16).padStart(2, '0')).join('');
const prefixHex = (b, bits) => { let s = ''; for (let i = 0; i < bits; i++) s += (b[i >> 3] >> (7 - (i & 7))) & 1; return s; };

function classifyV4(b) { for (const r of V4_BLOCKS) if (inV4(b, r.base, r.bits)) return r.why; return null; }

function classifyV6(b) {
  const bits = prefixHex(b, 128);
  const starts = (p) => bits.startsWith(prefixHex(parseV6(p.addr), p.len));
  const h = hex(b);
  // addresses that embed an IPv4 address: judge the embedded one
  if (h.startsWith('00000000000000000000ffff')) return classifyV4(b.slice(12)) ? 'IPv4-mapped ' + classifyV4(b.slice(12)) : null;     // ::ffff:a.b.c.d
  if (h.startsWith('0064ff9b0000000000000000')) { const why = classifyV4(b.slice(12)); return why ? 'NAT64 embedding a ' + why + ' address' : null; }      // 64:ff9b::/96
  const blocks = [
    ['::', 8, 'unspecified / loopback / IPv4-compatible'], ['64:ff9b:1::', 48, 'local-use NAT64'], ['100::', 64, 'discard-only'], ['2001::', 23, 'IETF protocol assignments / Teredo'],
    ['2001:db8::', 32, 'documentation'], ['2002::', 16, '6to4'], ['3fff::', 20, 'documentation'], ['fc00::', 7, 'unique local'], ['fe80::', 10, 'link-local'], ['fec0::', 10, 'site-local (deprecated)'], ['ff00::', 8, 'multicast']
  ];
  for (const [a, len, why] of blocks) if (bits.startsWith(prefixHex(parseV6(a), len))) return why;
  if (!bits.startsWith('001')) return 'not in the global unicast range 2000::/3';
  return null;
}

/* -> null when the address is usable, otherwise a short reason. Never throws. */
function classifyAddress(addr) {
  const s = String(addr == null ? '' : addr).trim().toLowerCase();
  const v4 = parseV4(s); if (v4) return classifyV4(v4);
  const v6 = parseV6(s); if (v6) return classifyV6(v6);
  return 'not a valid IP address';
}

const isLoopback = (a) => { const s = String(a).toLowerCase(); const v4 = parseV4(s); if (v4) return v4[0] === 127; const v6 = parseV6(s); return !!v6 && v6.slice(0, 15).every((x) => x === 0) && v6[15] === 1; };

const BAD_NAME = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|test|invalid|example|onion)$/i;

/* Vet a URL against the source it belongs to. testMode (code-only, never reachable from the page) permits http and a loopback address so
 * the collector can be exercised against a local test server; production accepts https on port 443 and a DNS name only. */
function vetUrl(raw, ctx) {
  const c = ctx || {};
  let u; try { u = new URL(String(raw)); } catch (_) { return { ok: false, code: 'BLOCKED_URL', reason: 'not a valid URL' }; }
  if (String(raw).length > 2048) return { ok: false, code: 'BLOCKED_URL', reason: 'URL too long' };
  const okScheme = u.protocol === 'https:' || (c.testMode && u.protocol === 'http:');
  if (!okScheme) return { ok: false, code: 'BLOCKED_SCHEME', reason: 'only https is allowed' };
  if (u.username || u.password) return { ok: false, code: 'BLOCKED_URL', reason: 'credentials in a URL are not allowed' };
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const literal = net.isIP(host.replace(/^\[|\]$/g, '')) !== 0;
  if (literal && !c.testMode) return { ok: false, code: 'BLOCKED_HOST', reason: 'IP-address hosts are not allowed; use the site\'s DNS name' };
  if (!literal && (BAD_NAME.test(host) || !host.includes('.'))) { if (!(c.testMode && host === 'localhost')) return { ok: false, code: 'BLOCKED_HOST', reason: 'local or single-label host names are not allowed' }; }
  if (!c.testMode && u.port && u.port !== '443') return { ok: false, code: 'BLOCKED_PORT', reason: 'only port 443 is allowed' };
  if (c.allowedHost && host !== String(c.allowedHost).toLowerCase()) return { ok: false, code: 'BLOCKED_HOST', reason: 'the host is not the one this source was approved for' };
  u.hash = '';
  return { ok: true, url: u, host };
}

/* Resolve ONCE, vet EVERY address, return the address to connect to. The connection is made to that address (see fetcher.js), so a second
 * DNS answer (DNS rebinding) cannot change the destination. */
async function resolveVetted(host, resolver, ctx) {
  const c = ctx || {};
  let list; try { list = await resolver(host); } catch (e) { return { ok: false, code: 'DNS_FAILED', reason: 'could not resolve the host' }; }
  if (!Array.isArray(list) || !list.length) return { ok: false, code: 'DNS_FAILED', reason: 'the host did not resolve' };
  for (const a of list) {
    const why = classifyAddress(a.address);
    if (why && !(c.testMode && c.allowLoopback && isLoopback(a.address))) return { ok: false, code: 'BLOCKED_ADDRESS', reason: 'the host resolves to a non-public address (' + why + ')', address: a.address };
  }
  return { ok: true, address: list[0].address, family: list[0].family || (net.isIP(list[0].address) || 4), all: list.map((a) => a.address) };
}

module.exports = { classifyAddress, vetUrl, resolveVetted, parseV4, parseV6 };

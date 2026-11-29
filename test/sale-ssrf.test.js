'use strict';
/* SALE-1: destination vetting, robots.txt (RFC 9309) and the feed reader: pure functions, no network. */
const ssrf = require('../electron/lib/learning/ssrf');
const robots = require('../electron/lib/learning/robots');
const { parseFeed } = require('../electron/lib/learning/feed');
const probe = require('../docs/sale/evidence/sale0-probe.json');

module.exports = async function (t) {
  const blocked = (a) => ssrf.classifyAddress(a) !== null;
  const PUBLIC = ['8.8.8.8', '93.184.216.34', '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4001::1', '2001:4860:4860::8888', '::ffff:8.8.8.8', '64:ff9b::808:808'];
  const PRIVATE = [
    '127.0.0.1', '127.255.255.254', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '100.127.255.255', '192.0.0.1', '192.0.2.1', '192.88.99.1', '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.9',
    '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'febf::1', 'fc00::1', 'fd12:3456::1', 'fec0::1', 'ff02::1', '::ffff:10.0.0.1', '::ffff:7f00:1', '::ffff:c0a8:1', '64:ff9b::a00:1', '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1',
    '2001:db8::1', '2001::1', '2002:0a00:0001::1', '3fff::1', '100::1', '::10.0.0.1', '5f00::1', '4000::1'
  ];
  for (const a of PRIVATE) t.ok('refused: ' + a, blocked(a));
  for (const a of PUBLIC) t.ok('allowed (global unicast): ' + a, !blocked(a));
  t.ok('every address the SALE-0 probe measured is judged correctly (the six gaps of the old helper are all closed)', probe.ssrfHelper.every((e) => ['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111'].includes(e.address) ? !blocked(e.address) : blocked(e.address)) && probe.ssrfHelperGaps.length === 6 && probe.ssrfHelperGaps.every(blocked));
  for (const bad of ['', 'abc', '1.2.3', '1.2.3.4.5', '256.1.1.1', '010.0.0.1', '1.2.3.04', 'fe80::1%eth0', '1::2::3', ':::', 'gggg::1', '12345::1', '1.2.3.4:80']) t.ok('not an address, so not usable: ' + JSON.stringify(bad), blocked(bad));
  t.equal('null and undefined never throw', [blocked(null), blocked(undefined)].join(), 'true,true');

  const vet = (u, c) => ssrf.vetUrl(u, c || {});
  t.ok('production accepts https on a DNS name', vet('https://docs.example-site.org/a/b?c=1#frag').ok && vet('https://docs.example-site.org/a').url.hash === '');
  for (const [u, why] of [
    ['http://docs.example-site.org/', 'plain http'], ['ftp://docs.example-site.org/', 'ftp'], ['file:///etc/passwd', 'file'], ['javascript:alert(1)', 'javascript'], ['data:text/html,x', 'data'], ['https://user:pw@docs.example-site.org/', 'credentials'],
    ['https://127.0.0.1/', 'IPv4 literal'], ['https://[::1]/', 'IPv6 literal'], ['https://2130706433/', 'decimal IPv4 (parsed to a literal)'], ['https://0x7f.1/', 'hex IPv4'], ['https://localhost/', 'localhost'], ['https://printer.local/', '.local'], ['https://db.internal/', '.internal'],
    ['https://intranet/', 'single-label'], ['https://docs.example-site.org:8443/', 'port 8443'], ['https://docs.example-site.org:80/', 'port 80'], ['https://' + 'a'.repeat(3000) + '.org/', 'too long'], ['not a url', 'garbage'], ['https://metadata.google.internal/', 'metadata name']
  ]) t.ok('production refuses ' + why + ': ' + u.slice(0, 50), !vet(u).ok);
  t.ok('the host must equal the one the source was approved for (case and trailing dot normalised)', vet('https://Docs.Example-Site.org./x', { allowedHost: 'docs.example-site.org' }).ok && !vet('https://evil.org/x', { allowedHost: 'docs.example-site.org' }).ok && !vet('https://docs.example-site.org.evil.org/', { allowedHost: 'docs.example-site.org' }).ok && !vet('https://sub.docs.example-site.org/', { allowedHost: 'docs.example-site.org' }).ok);
  t.ok('test mode (code only) allows http and loopback, nothing else changes', vet('http://127.0.0.1:8080/x', { testMode: true }).ok && vet('http://localhost:8080/x', { testMode: true }).ok && !vet('http://10.0.0.1/x', { testMode: false }).ok && !vet('ftp://127.0.0.1/', { testMode: true }).ok);

  const resolver = (list) => async () => list;
  const rv = (list, c) => ssrf.resolveVetted('docs.example-site.org', resolver(list), c);
  t.ok('a public answer is accepted and pinned', (await rv([{ address: '93.184.216.34', family: 4 }])).address === '93.184.216.34');
  t.equal('a private answer is refused', (await rv([{ address: '10.0.0.5', family: 4 }])).code, 'BLOCKED_ADDRESS');
  t.equal('a MIXED answer (one public, one private) is refused as a whole', (await rv([{ address: '93.184.216.34', family: 4 }, { address: '192.168.0.9', family: 4 }])).code, 'BLOCKED_ADDRESS');
  t.equal('the NAT64 form of a private address is refused', (await rv([{ address: '64:ff9b::a00:1', family: 6 }])).code, 'BLOCKED_ADDRESS');
  t.equal('an empty answer is a DNS failure', (await rv([])).code, 'DNS_FAILED');
  t.equal('a failing resolver is a DNS failure', (await ssrf.resolveVetted('x.example', async () => { throw new Error('x'); })).code, 'DNS_FAILED');
  t.ok('loopback is only accepted with BOTH testMode and allowLoopback', (await rv([{ address: '127.0.0.1', family: 4 }], { testMode: true, allowLoopback: true })).ok && !(await rv([{ address: '127.0.0.1', family: 4 }], { testMode: true })).ok && !(await rv([{ address: '127.0.0.1', family: 4 }], { allowLoopback: true })).ok && !(await rv([{ address: '10.0.0.1', family: 4 }], { testMode: true, allowLoopback: true })).ok);

  /* ---------------- robots.txt (RFC 9309) ---------------- */
  const R = (txt) => robots.parse(txt); const ok = (txt, p) => robots.allowed(R(txt), p);
  t.ok('no rules: everything allowed', ok('', '/anything') && ok('User-agent: *\nDisallow:\n', '/x'));
  t.ok('Disallow: / blocks everything for * ', !ok('User-agent: *\nDisallow: /\n', '/x') && !ok('User-agent: *\nDisallow: /\n', '/'));
  t.ok('prefix rules', !ok('User-agent: *\nDisallow: /private\n', '/private/page') && ok('User-agent: *\nDisallow: /private\n', '/public/page') && !ok('User-agent: *\nDisallow: /private\n', '/privateer'));
  t.ok('the longest matching rule wins; Allow beats Disallow on a tie', ok('User-agent: *\nDisallow: /docs\nAllow: /docs/public\n', '/docs/public/x') && !ok('User-agent: *\nDisallow: /docs\nAllow: /docs/public\n', '/docs/secret') && ok('User-agent: *\nDisallow: /a\nAllow: /a\n', '/a'));
  t.ok('wildcards and the end anchor', !ok('User-agent: *\nDisallow: /*.pdf$\n', '/files/x.pdf') && ok('User-agent: *\nDisallow: /*.pdf$\n', '/files/x.pdf?download=1') && !ok('User-agent: *\nDisallow: /*/draft/\n', '/a/b/draft/c') && ok('User-agent: *\nDisallow: /*/draft/\n', '/a/final/c'));
  t.ok('our product token has priority over *', ok('User-agent: *\nDisallow: /\n\nUser-agent: SovereignLearning\nAllow: /\n', '/x') && !ok('User-agent: sovereignlearning\nDisallow: /\n\nUser-agent: *\nAllow: /\n', '/x'));
  t.ok('other bots\' groups do not apply to us', ok('User-agent: googlebot\nDisallow: /\n', '/x'));
  t.ok('consecutive User-agent lines share one group; comments and blank lines are ignored', !ok('User-agent: googlebot\nUser-agent: *\n# comment\n\nDisallow: /x # trailing\n', '/x/y'));
  t.ok('case-insensitive field names, CRLF line ends', !ok('USER-AGENT: *\r\nDISALLOW: /x\r\n', '/x'));
  t.ok('regex metacharacters in a rule are literal', !ok('User-agent: *\nDisallow: /a.b\n', '/a.b') && ok('User-agent: *\nDisallow: /a.b\n', '/aXb') && ok('User-agent: *\nDisallow: /(x)\n', '/y'));
  t.ok('HTTP outcome: 200 parses, 404/410 = no file = allow all, 5xx or unreachable = DISALLOW ALL', robots.allowed(robots.fromResponse(404, ''), '/x') && robots.allowed(robots.fromResponse(410, ''), '/x') && !robots.allowed(robots.fromResponse(500, ''), '/x') && !robots.allowed(robots.fromResponse(503, ''), '/x') && !robots.allowed(robots.fromResponse(200, 'User-agent: *\nDisallow: /'), '/x'));
  t.equal('only the first 500 KiB are parsed (a rule after the cap is ignored)', ok('User-agent: *\n' + '#'.repeat(robots.MAX_BYTES) + '\nDisallow: /late\n', '/late'), true);

  /* ---------------- feed reader ---------------- */
  const rss = '<?xml version="1.0"?><rss version="2.0"><channel><item><title><![CDATA[Hello &amp; <b>world</b>]]></title><link>https://a.example/docs/1</link><pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate></item><item><title>No link</title></item><item><link>/docs/2</link></item></channel></rss>';
  const f1 = parseFeed(rss);
  t.ok('RSS: items with links only, CDATA unwrapped, dates ISO', f1.format === 'rss' && f1.items.length === 2 && f1.items[0].link === 'https://a.example/docs/1' && f1.items[0].publishedAt === '2026-11-02T10:00:00.000Z' && f1.items[1].link === '/docs/2');
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>E1</title><link rel="self" href="https://a.example/self"/><link rel="alternate" href="https://a.example/docs/e1"/><updated>2026-11-01T00:00:00Z</updated></entry></feed>';
  t.ok('Atom: the alternate link is chosen', parseFeed(atom).items[0].link === 'https://a.example/docs/e1' && parseFeed(atom).format === 'atom');
  t.equal('a billion-laughs style DOCTYPE with entities is refused', parseFeed('<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]><rss><channel><item><link>https://a/1</link></item></channel></rss>').format, 'refused');
  t.equal('an ENTITY declaration without DOCTYPE brackets is refused too', parseFeed('<!ENTITY x "y"><rss><channel><item><link>https://a/1</link></item></channel></rss>').format, 'refused');
  t.equal('HTML is not a feed', parseFeed('<html><body>hello</body></html>').format, 'bad');
  t.equal('a broken feed with no items is "bad", not a crash', parseFeed('<rss><channel><title>x').format, 'bad');
  t.equal('garbage and empty input never throw', [parseFeed('').format, parseFeed(null).format, parseFeed('\u0000\u0001').format].join(), 'bad,bad,bad');
  t.equal('at most 200 items are read', parseFeed('<rss><channel>' + Array.from({ length: 500 }, (_, i) => '<item><link>https://a.example/docs/' + i + '</link></item>').join('') + '</channel></rss>').items.length, 200);
  t.ok('control characters and long titles are cleaned', (() => { const f = parseFeed('<rss><channel><item><title>' + 'x'.repeat(500) + '\u0000\u0007y</title><link>https://a.example/d</link></item></channel></rss>'); return f.items[0].title.length <= 200 && !/[\u0000-\u001f]/.test(f.items[0].title); })());
  t.equal('markup in a title stays plain text (nothing is rendered or executed here)', parseFeed('<rss><channel><item><title>&lt;script&gt;alert(1)&lt;/script&gt;</title><link>https://a.example/d</link></item></channel></rss>').items[0].title, '<script>alert(1)</script>');
};

'use strict';
/* A deliberately tiny RSS 2.0 / Atom reader that only extracts item links, titles and dates. No XML library, no DTD processing, no entity
 * expansion (a feed with a DOCTYPE internal subset or any ENTITY declaration is refused: the "billion laughs" class), no script or markup
 * is interpreted, and the output is plain strings. Everything in a feed is untrusted data: this module's output is only ever used as
 * candidate URLs, which the collector then re-vets against the approved source. */
const MAX_ITEMS = 200;

const decode = (s) => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
const clean = (s, n) => decode(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const iso = (s) => { const t = Date.parse(String(s || '')); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

function parseFeed(text) {
  const src = String(text || '');
  if (/<!DOCTYPE[^>]*\[/i.test(src) || /<!ENTITY/i.test(src)) return { format: 'refused', reason: 'DOCTYPE/ENTITY declarations are not accepted', items: [] };
  const rss = /<rss[\s>]/i.test(src) || /<channel[\s>]/i.test(src), atom = /<feed[\s>]/i.test(src);
  if (!rss && !atom) return { format: 'bad', reason: 'not an RSS or Atom document', items: [] };
  const items = [];
  const re = rss ? /<item[\s>][\s\S]*?<\/item>/gi : /<entry[\s>][\s\S]*?<\/entry>/gi;
  let m;
  while ((m = re.exec(src)) && items.length < MAX_ITEMS) {
    const block = m[0];
    let link = null;
    if (rss) { const l = /<link[^>]*>([\s\S]*?)<\/link>/i.exec(block); link = l ? clean(l[1], 2048) : null; }
    else {
      const all = [...block.matchAll(/<link\b([^>]*)\/?>/gi)].map((x) => x[1]);
      const alt = all.find((a) => /rel\s*=\s*["']alternate["']/i.test(a)) || all.find((a) => !/rel\s*=/i.test(a)) || all[0];
      const h = alt && /href\s*=\s*["']([^"']+)["']/i.exec(alt); link = h ? clean(h[1], 2048) : null;
    }
    if (!link) continue;
    const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(block);
    const d = /<(pubDate|published|updated|dc:date)[^>]*>([\s\S]*?)<\/\1>/i.exec(block);
    items.push({ link, title: t ? clean(t[1], 200) : '', publishedAt: d ? iso(clean(d[2], 80)) : null });
  }
  return items.length ? { format: rss ? 'rss' : 'atom', items } : { format: 'bad', reason: 'no items with links', items: [] };
}

module.exports = { parseFeed, MAX_ITEMS };

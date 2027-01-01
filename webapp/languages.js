// Which language a page is sent in, and putting it into that language with its
// word list (translate.js says how a list works). A person who has chosen a
// language keeps it, by a cookie holding only that; everyone else gets their
// browser's. Pressing the page's own link is choosing; opening an address that
// names one (a shared link, a search result) is that language for a while.
const COOKIE = 'closedhand-lang';
const NAMES = { en: 'English', ja: '日本語' };

// The first language the browser asks for that there is one of.
function asked(header) {
  const wants = String(header || '').split(',').map((part, i) => {
    const [tag, ...rest] = part.trim().split(';');
    const q = rest.map(r => /^\s*q=([\d.]+)\s*$/.exec(r)).find(Boolean);
    return { lang: tag.toLowerCase().split('-')[0], q: q ? Number(q[1]) : 1, i };
  }).filter(w => w.q > 0).sort((a, b) => b.q - a.q || a.i - b.i);
  return wants.map(w => w.lang).find(l => Object.hasOwn(NAMES, l)) || null;
}
// What the person chose: in the address they opened, or earlier.
function chosen(req) {
  const named = req.query && req.query.lang;
  if (typeof named === 'string' && Object.hasOwn(NAMES, named)) return named;
  const kept = new RegExp('(?:^|;\\s*)' + COOKIE + '=([a-z]{2})(?:;|$)').exec(req.headers.cookie || '');
  return kept && Object.hasOwn(NAMES, kept[1]) ? kept[1] : null;
}
// The language to answer in, keeping one named in the address for next time.
function of(req, res) {
  const lang = chosen(req) || asked(req.headers['accept-language']) || 'en';
  if (res) {
    res.vary('Accept-Language').vary('Cookie');
    const pressed = req.headers['sec-fetch-site'] === 'same-origin';
    if (req.query && req.query.lang === lang) res.append('Set-Cookie', `${COOKIE}=${lang}; Path=/; Max-Age=${pressed ? 31536000 : 1800}; SameSite=Lax`);
  }
  return lang;
}

// The page as a tree: elements with what is inside them, and everything else
// (comments, scripts, drawings) as it is written.
const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
const PIECES = /<!--[\s\S]*?-->|<!doctype[^>]*>|<(script|style|svg)\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/\1>|<\/?[a-z][a-z0-9]*(?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+|</gi;
function tree(html) {
  const root = { children: [] }, open = [root];
  for (const [part, whole] of html.matchAll(PIECES)) {
    const at = open[open.length - 1];
    if (whole) { at.children.push({ raw: part, tag: whole.toLowerCase() }); continue; }
    if (/^<!/.test(part)) { at.children.push({ raw: part }); continue; }
    const tag = /^<(\/?)([a-z][a-z0-9]*)/i.exec(part);
    if (!tag) { at.children.push({ text: part }); continue; }
    if (tag[1]) {
      if (at.tag !== tag[2].toLowerCase()) throw new Error(`</${tag[2]}> closes <${at.tag}>`);
      at.close = part; open.pop(); continue;
    }
    const el = { tag: tag[2].toLowerCase(), open: part, close: '', children: [] };
    at.children.push(el);
    if (!VOID.test(el.tag) && !/\/>$/.test(part)) open.push(el);
  }
  if (open.length > 1) throw new Error(`<${open[open.length - 1].tag}> is never closed`);
  return root;
}
const MEANS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', rarr: '→', larr: '←', middot: '·', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', times: '×', copy: '©' };
const plain = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, n) => n[0] === '#' ? String.fromCodePoint(/^#x/i.test(n) ? parseInt(n.slice(2), 16) : Number(n.slice(1))) : MEANS[n] ?? whole);
const safe = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Puts a page into another language. words is its list; missed, if given, is
// called with each piece of text the list doesn't have.
function translate(html, words, { RAW, SAID, LETTER, tidy, speaker }, missed) {
  const say = speaker(words);
  const spoken = (value, means) => { const said = say(value, means); if (said === null && missed && LETTER.test(value)) missed(tidy(value)); return said; };
  const attributes = (open, means) => open.replace(/\s(placeholder|aria-label|title|alt|content)="([^"]*)"/gi, (whole, name, value) => {
    if (name === 'content' ? !/\b(name="description"|property="og:(title|description|image:alt)")/.test(open) : !SAID.includes(name.toLowerCase())) return whole;
    const said = spoken(plain(value), means);
    return said === null ? whole : ` ${name}="${safe(said).replace(/"/g, '&quot;')}"`;
  });
  const opaque = node => !!node.raw || /\s(translate="no"|data-own\b)/.test(node.open || '');
  function key(el, inside) {
    let out = '';
    for (const c of el.children) {
      if (c.text !== undefined) out += plain(c.text);
      else if (c.tag) {
        const at = inside.push(c);
        out += opaque(c) || RAW.test(c.tag) ? `<${at}/>` : `<${at}>${key(c, inside)}</${at}>`;
      }
    }
    return out;
  }
  const filled = (said, inside, means) => said.split(/(<\/?\d+\/?>)/).map(part => {
    const tag = /^<(\/?)(\d+)(\/?)>$/.exec(part);
    if (!tag) return safe(part);
    const c = inside[tag[2] - 1];
    return tag[1] ? c.close : opaque(c) ? whole(c) : attributes(c.open, means);
  }).join('');
  function write(node, means) {
    if (node.raw) return node.raw;
    means = (/\sdata-means="([a-z]+)"/.exec(node.open || '') || [])[1] || means;
    if (node.text !== undefined) {
      const said = LETTER.test(node.text) ? spoken(plain(node.text), means) : null;
      return said === null ? node.text : /^\s*/.exec(node.text)[0] + safe(said) + /\s*$/.exec(node.text)[0];
    }
    if (opaque(node)) return whole(node);
    if (node.children.some(c => c.tag) && node.children.some(c => c.text !== undefined && LETTER.test(c.text))) {
      const inside = [], said = say(key(node, inside), means);
      if (said !== null) return attributes(node.open, means) + filled(said, inside, means) + node.close;
    }
    return (node.open ? attributes(node.open, means) : '') + node.children.map(c => write(c, means)).join('') + (node.close || '');
  }
  const whole = node => node.raw ?? node.text ?? node.open + node.children.map(whole).join('') + node.close;
  return write(tree(html));
}

// The English of something said in another language by these lists, for the
// maintainer's own pages: a pressed button reads the same whoever pressed it.
function english(...lists) {
  const back = new Map(lists.flatMap(words => Object.entries(words)).filter(([en]) => !/<\d|\{/.test(en)).map(([en, said]) => [said.replace(/¦/g, ''), en]));
  return text => { const t = String(text || '').replace(/\u200b/g, '').trim(); return back.get(t) || text; };
}

module.exports = { english, NAMES, COOKIE, asked, chosen, of, translate };

// lib/crypto-request.js: a checkout's request for a crypto payment, read off
// the page by code, never by the LLM.
//
// A crypto payment can't be taken back, so where it goes is copied from the
// page character for character and checked: a page that gives two addresses for
// one coin, a network it doesn't name or no amount gives a reason instead of a
// request. The person then pays from their own wallet (lib/crypto-checkout.js);
// Closedhand holds no coins and no keys.

const crypto = require("node:crypto");

// Payment companies whose crypto checkout sits in a frame on a shop's page.
const CRYPTO_FRAME_HOSTS = ["btcpayserver.org", "commerce.coinbase.com", "bitpay.com", "nowpayments.io", "coingate.com", "opennode.com",
  "plisio.net", "cryptomus.com", "coinpayments.net", "confirmo.net", "triple-a.io", "strike.me", "blockonomics.co", "cryptocloud.plus"];

// What the page gives: wallet links, what its Copy buttons copy, what its QR
// codes say, and its words. Only from the page's own frames and the payment
// companies' above: any other frame can come from anyone, an advert included.
function readScript(engine = "visible") {
  return `
import io, json
from urllib.parse import urlsplit
from browser_helper import _get_browser, _page
HOSTS = json.loads(${JSON.stringify(JSON.stringify(CRYPTO_FRAME_HOSTS))})
BLANK = ("", "about:blank", "about:srcdoc")

def host(url):
    h = (urlsplit(url or "").hostname or "").lower()
    return h[4:] if h.startswith("www.") else h

def maker(fr):
    while fr is not None and (fr.url or "") in BLANK:
        fr = fr.parent_frame
    return fr

def allowed(fr, top):
    fr = maker(fr)
    h = host(fr.url) if fr is not None else ""
    if not h:
        return False
    return h == top or h.endswith("." + top) or any(h == p or h.endswith("." + p) for p in HOSTS)

GIVEN_JS = """() => {
  const seen = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.opacity !== '0'; };
  const out = [];
  for (const a of document.querySelectorAll('a[href]')) if (seen(a) && /^[a-z]+:/i.test(a.getAttribute('href')) && !/^(https?|mailto|tel|javascript|data):/i.test(a.getAttribute('href'))) out.push(a.getAttribute('href'));
  for (const e of document.querySelectorAll('[data-clipboard-text], [data-clipboard], [data-copy], [data-address], input, textarea')) {
    if (!seen(e)) continue;
    for (const v of [e.getAttribute('data-clipboard-text'), e.getAttribute('data-clipboard'), e.getAttribute('data-copy'), e.getAttribute('data-address'), e.type === 'password' ? '' : e.value]) if (v && v.length < 2000) out.push(v);
  }
  return out.slice(0, 200);
}"""

def codes(fr):
    try:
        import zxingcpp
        from PIL import Image
    except Exception:
        return []
    said, looked = [], 0
    for el in fr.query_selector_all("canvas, img, svg"):
        if looked >= 12:
            break
        try:
            box = el.bounding_box()
            if not box or not el.is_visible() or box["width"] < 80 or box["height"] < 80 or not 0.8 < box["width"] / box["height"] < 1.25:
                continue
            looked += 1
            with Image.open(io.BytesIO(el.screenshot(timeout=5000))) as im:
                said += [c.text for c in zxingcpp.read_barcodes(im.convert("RGB"))]
        except Exception:
            continue
    return said

pw, browser, context = _get_browser(${JSON.stringify(engine === "headless" ? "headless" : "visible")})
try:
    page = _page(context)
    top = host(page.url)
    given, qr, text, left = [], [], [], set()
    for fr in [page.main_frame] + [f for f in page.frames if f != page.main_frame]:
        if not allowed(fr, top):
            m = maker(fr)
            if m is not None and host(m.url):
                left.add(host(m.url))
            continue
        try:
            given += fr.evaluate(GIVEN_JS)
            qr += codes(fr)
            text.append(fr.inner_text("body")[:6000])
        except Exception:
            continue
    try:
        came_from = page.evaluate("() => document.referrer")
    except Exception:
        came_from = ""
    print(json.dumps({"url": page.url, "title": page.title(), "from": came_from, "given": given, "qr": qr, "text": "\\n".join(text)[:12000], "left_out": sorted(left)}))
finally:
    browser.close()
    pw.stop()
`;
}

// ---- Addresses -------------------------------------------------------------

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function unbase58(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
  const hex = n === 0n ? "" : n.toString(16).padStart(n.toString(16).length + (n.toString(16).length % 2), "0");
  return Buffer.concat([Buffer.alloc(/^1*/.exec(s)[0].length), Buffer.from(hex, "hex")]);
}
const sha = (b) => crypto.createHash("sha256").update(b).digest();
function base58Check(s, versions) {
  const b = unbase58(s);
  return !!b && b.length === 25 && versions.includes(b[0]) && sha(sha(b.subarray(0, 21))).subarray(0, 4).equals(b.subarray(21));
}
const B32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function bech32(s, prefixes, sums) {
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return false;
  s = s.toLowerCase();
  const at = s.lastIndexOf("1"), hrp = s.slice(0, at), data = [...s.slice(at + 1)].map((c) => B32.indexOf(c));
  if (at < 1 || data.length < 6 || data.includes(-1) || !prefixes.some((p) => p instanceof RegExp ? p.test(hrp) : p === hrp)) return false;
  let chk = 1;
  for (const v of [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31), ...data]) {
    const t = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((t >>> i) & 1) chk ^= g; });
  }
  return sums.includes(chk >>> 0);
}
const BECH32 = 1, BECH32M = 0x2bc830a3;
const evm = (s) => /^0x[0-9a-fA-F]{40}$/.test(s);

// A network, how a page names it, its own coin, and what an address on it is.
const EVM = {
  1: { name: "Ethereum", coin: "ETH", words: /\bethereum\b|\berc-?20\b/i },
  137: { name: "Polygon", coin: "POL", words: /\bpolygon\b|\bmatic\b/i },
  56: { name: "BNB Smart Chain", coin: "BNB", words: /\bbnb smart chain\b|\bbinance smart chain\b|\bbsc\b|\bbep-?20\b/i },
  8453: { name: "Base", coin: "ETH", words: /\bbase (?:network|chain|mainnet)\b|\b(?:on|network:?) base\b/i },
  42161: { name: "Arbitrum", coin: "ETH", words: /\barbitrum\b/i },
  10: { name: "Optimism", coin: "ETH", words: /\boptimism\b|\bop mainnet\b/i },
};
const TOKENS = {
  "1:0xdac17f958d2ee523a2206206994597c13d831ec7": ["USDT", 6], "1:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": ["USDC", 6],
  "137:0xc2132d05d31c914a87c6611c10748aeb04b58e8f": ["USDT", 6], "137:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359": ["USDC", 6],
  "56:0x55d398326f99059ff775485246999027b3197955": ["USDT", 18], "56:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d": ["USDC", 18],
  "8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": ["USDC", 6], "42161:0xaf88d065e77c8cc2239327c5edb3a432268e5831": ["USDC", 6],
  "42161:0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9": ["USDT", 6], "10:0x0b2c639c533813f4aa9d7837caf62653d097ff85": ["USDC", 6],
};
const MINTS = { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC", Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT" };
const CHAINS = {
  bitcoin: { name: "Bitcoin", coin: "BTC", ok: (s) => base58Check(s, [0, 5]) || bech32(s, ["bc"], [BECH32, BECH32M]), find: /\b(?:bc1[02-9ac-hj-np-z]{11,71}|BC1[02-9AC-HJ-NP-Z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})\b/g },
  litecoin: { name: "Litecoin", coin: "LTC", ok: (s) => base58Check(s, [48, 50]) || bech32(s, ["ltc"], [BECH32, BECH32M]), find: /\b(?:ltc1[02-9ac-hj-np-z]{11,71}|[LM][1-9A-HJ-NP-Za-km-z]{26,33})\b/g },
  dogecoin: { name: "Dogecoin", coin: "DOGE", ok: (s) => base58Check(s, [30, 22]), find: /\bD[1-9A-HJ-NP-Za-km-z]{25,34}\b/g },
  tron: { name: "Tron", coin: "TRX", ok: (s) => base58Check(s, [65]), find: /\bT[1-9A-HJ-NP-Za-km-z]{33}\b/g },
  // Too like any other long word to be picked out of a page's text: only from a wallet link.
  solana: { name: "Solana", coin: "SOL", ok: (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && unbase58(s)?.length === 32 },
  monero: { name: "Monero", coin: "XMR", ok: (s) => /^[48][1-9A-HJ-NP-Za-km-z]{94}(?:[1-9A-HJ-NP-Za-km-z]{11})?$/.test(s), find: /\b[48][1-9A-HJ-NP-Za-km-z]{94}(?:[1-9A-HJ-NP-Za-km-z]{11})?\b/g },
};
const lower = (s) => /^(bc1|ltc1)/i.test(s) ? s.toLowerCase() : /^0x/i.test(s) ? s.toLowerCase() : s;

// ---- Amounts, as exact decimals in text --------------------------------------

function units(whole, decimals) {
  // "2.5e16" and "25000000000000000" both, never through a float.
  const m = /^(\d+)(?:\.(\d+))?(?:e(\d+))?$/i.exec(String(whole));
  if (!m) return null;
  const exp = Number(m[3] || 0), frac = m[2] || "";
  if (exp > 40 || frac.length > exp) return null;
  const n = (m[1] + frac + "0".repeat(exp - frac.length)).replace(/^0+(?=\d)/, "").padStart(decimals + 1, "0");
  return tidy(`${n.slice(0, -decimals)}.${n.slice(-decimals)}`);
}
function tidy(s) {
  s = String(s).replace(/,(?=\d{3}(?:\D|$))/g, "");
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  s = s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
  s = s.replace(/^0+(?=\d)/, "");
  return /[1-9]/.test(s) ? s : null;
}

// The amount of one coin the page's words ask for: the only one it gives, or
// the only one on lines that ask for it. Several that differ is no answer.
const ASKS = /\b(send|pay|amount|total|due|exact(?:ly)?|to pay|transfer)\b/i;
const NOT_ASKS = /\b(fee|rate|balance|minimum|min|network cost|1 (?:BTC|ETH|SOL|LTC|XMR|DOGE|TRX|POL|BNB))\b/i;
function amountIn(text, coin) {
  const lines = String(text || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const names = coin === "USDT" ? "USDT|USD₮|Tether" : coin === "BTC" ? "BTC|₿" : coin;
  const found = [];
  lines.forEach((l, i) => {
    for (const m of l.matchAll(new RegExp(`(?<![\\d.,])(\\d[\\d,]*(?:\\.\\d+)?)\\s*(?:${names})(?![\\w])|(?:${names})\\s*(\\d[\\d,]*(?:\\.\\d+)?)(?![\\d.,]*\\d)`, "gi"))) {
      const value = tidy(m[1] || m[2]);
      if (value && !NOT_ASKS.test(l)) found.push({ value, asks: ASKS.test(l) || ASKS.test(lines[i - 1] || "") });
    }
  });
  const only = (list) => { const v = [...new Set(list.map((f) => f.value))]; return v.length === 1 ? v[0] : null; };
  return only(found) || only(found.filter((f) => f.asks));
}

// ---- One wallet link ---------------------------------------------------------

const query = (q) => new Map([...new URLSearchParams(q || "")].map(([k, v]) => [k.toLowerCase(), v]));

// A wallet link (bitcoin:, ethereum:, lightning:...) as { network, coin,
// address, amount, uri }, or null when it isn't one that can be trusted whole.
function fromUri(raw) {
  const m = /^([a-z]+):(?:\/\/)?([^?]*)(?:\?(.*))?$/i.exec(String(raw || "").trim());
  if (!m || /[\s"'<>\\]/.test(raw)) return null;
  const scheme = m[1].toLowerCase(), q = query(m[3]);
  let to = m[2];
  try { to = decodeURIComponent(to); } catch { return null; }
  if (scheme === "ethereum") {
    const e = /^(?:pay-)?(0x[0-9a-f]{40})(?:@(\d+))?(?:\/(\w+))?$/i.exec(to);
    const chain = e && EVM[e[2] || 1];
    if (!chain) return null;
    const id = Number(e[2] || 1);
    if (e[3]) {
      const token = TOKENS[`${id}:${e[1].toLowerCase()}`], payee = q.get("address");
      if (e[3].toLowerCase() !== "transfer" || !token || !evm(payee || "")) return null;
      return { network: chain.name, coin: token[0], address: payee, amount: q.get("uint256") ? units(q.get("uint256"), token[1]) : null, uri: raw.trim() };
    }
    return { network: chain.name, coin: chain.coin, address: e[1], amount: q.get("value") ? units(q.get("value"), 18) : null, uri: raw.trim() };
  }
  if (scheme === "lightning") return lightning(to, raw.trim());
  const chain = CHAINS[scheme];
  if (!chain) return null;
  if (!chain.ok(to)) {
    // A bitcoin: link may hold a Lightning invoice and no address.
    return scheme === "bitcoin" && !to && q.get("lightning") ? lightning(q.get("lightning"), raw.trim()) : null;
  }
  const mint = q.get("spl-token");
  if (mint && !MINTS[mint]) return null;
  const amount = q.get("amount") || q.get("tx_amount");
  return { network: chain.name, coin: mint ? MINTS[mint] : chain.coin, address: lower(to), amount: amount ? tidy(amount) : null, uri: raw.trim() };
}

// A Lightning invoice carries its own amount: lnbc2500u is 2,500 millionths.
function lightning(invoice, uri = null) {
  const s = String(invoice || "").toLowerCase();
  const m = /^lnbc(\d+)?([munp])?1[02-9ac-hj-np-z]+$/.exec(s);
  if (!m || !bech32(s, [/^lnbc\d*[munp]?$/], [BECH32])) return null;
  const amount = m[1] ? units(m[1] + "0".repeat(12 - ({ m: 3, u: 6, n: 9, p: 12 }[m[2]] || 0)), 12) : null;
  return { network: "Lightning", coin: "BTC", address: s, amount, uri: uri || `lightning:${s}` };
}

// ---- The request ---------------------------------------------------------------

const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase() || null; } catch { return null; } };
const label = (r) => r.coin + (r.network.toUpperCase().includes(r.coin) || (r.network === "Bitcoin" && r.coin === "BTC") ? "" : ` on ${r.network}`);

// How long the page says is left ("Expires in 14:59"), in seconds, or null.
function timeLeft(text) {
  const lines = String(text || "").split(/\n+/);
  const says = /\b(expir\w*|remaining|time left|left to pay|within|valid for|awaiting payment)\b/i;
  for (let i = 0; i < lines.length; i++) {
    const clock = /(?<![\d:])(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?![\d:])(?!\s*(?:am|pm|utc|gmt))/i.exec(lines[i]);
    if (clock && [lines[i - 1], lines[i], lines[i + 1]].some((l) => says.test(l || ""))) {
      const s = Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
      if (s > 0 && s <= 24 * 3600) return s;
    }
  }
  return null;
}

const SHOW_THEM = "Tell the user, and that they can open the page on the sandbox computer and pay from there with their own wallet.";

// What the page asks for, or { error } saying why it can't be passed on, or
// { choose } when it takes several coins and none was named.
function requestFrom(read, { coin = null, now = Date.now() } = {}) {
  const text = String(read.text || "");
  const found = [];
  const add = (r) => { if (r && !found.some((f) => f.network === r.network && f.coin === r.coin && lower(f.address) === lower(r.address) && f.amount === r.amount)) found.push(r); };
  const strings = [...(read.given || []), ...(read.qr || [])].map((s) => String(s).trim());
  for (const s of strings) {
    add(fromUri(s));
    // One link for both: the Lightning invoice inside a bitcoin: link stays in it.
    if (/^lnbc/i.test(s)) add(lightning(s));
  }
  // Addresses with no wallet link round them: what Copy copies, a plain QR
  // code, and the page's own words.
  const bare = strings.concat(text);
  const known = (a) => found.some((f) => lower(f.address) === lower(a));
  for (const [key, c] of Object.entries(CHAINS)) {
    if (!c.find) continue;
    for (const s of bare) for (const [a] of s.matchAll(c.find)) {
      if (known(a) || !c.ok(a)) continue;
      const usdt = key === "tron" && (amountIn(text, "USDT") || /\bUSDT\b|\bTRC-?20\b/i.test(text));
      add({ network: c.name, coin: usdt ? "USDT" : c.coin, address: lower(a), amount: null, uri: null });
    }
  }
  for (const s of bare) for (const [a] of s.matchAll(/(?<![0-9a-zA-Z])0x[0-9a-fA-F]{40}(?![0-9a-zA-Z])/g)) {
    // A token's own contract is named on some pages; it is never who to pay.
    if (known(a) || Object.keys(TOKENS).some((k) => k.endsWith(a.toLowerCase()))) continue;
    const nets = Object.values(EVM).filter((n) => n.words.test(text));
    const coins = ["USDT", "USDC"].filter((t) => new RegExp(`\\b${t}\\b`, "i").test(text));
    if (nets.length !== 1 || coins.length > 1) return { error: `The page gives an address but doesn't say plainly which ${nets.length === 1 ? "coin" : "network"} it is for, and money sent on the wrong one is lost. Nothing was passed on. ${SHOW_THEM}` };
    add({ network: nets[0].name, coin: coins[0] || nets[0].coin, address: a, amount: null, uri: null });
  }
  if (!found.length) {
    const left = (read.left_out || []).join(", ");
    return { error: `No crypto payment request could be read on this page.${left ? ` Parts of it come from ${left}, which is neither this site nor a known crypto payment company, so they were not read.` : ""} Choose the coin on the page first if it hasn't been, and wait for the address to show. If it is showing: ${SHOW_THEM[0].toLowerCase()}${SHOW_THEM.slice(1)}` };
  }

  const kinds = [...new Set(found.map(label))];
  let kind = kinds[0];
  if (kinds.length > 1) {
    const want = String(coin || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const fits = want ? kinds.filter((k) => { const r = found.find((f) => label(f) === k); return want === k.toLowerCase() || want.split(" ").every((w) => w === "on" || `${r.coin} ${r.network}`.toLowerCase().includes(w)); }) : [];
    const exact = fits.filter((k) => k.toLowerCase() === want);
    if (exact.length !== 1 && fits.length !== 1) return { choose: kinds };
    kind = exact[0] || fits[0];
  }
  const list = found.filter((f) => label(f) === kind);
  if (new Set(list.map((f) => lower(f.address))).size > 1) return { error: `The page shows more than one ${kind} address, so which is the shop's can't be told. Nothing was passed on. ${SHOW_THEM}` };
  const amounts = [...new Set(list.map((f) => f.amount).filter(Boolean))];
  const said = amountIn(text, list[0].coin);
  if (amounts.length > 1) return { error: `The page gives two different amounts of ${list[0].coin}. Nothing was passed on. ${SHOW_THEM}` };
  // What the wallet link asks for and what the page says must agree, but for rounding.
  if (amounts[0] && said && Math.abs(Number(amounts[0]) / Number(said) - 1) > 0.02) return { error: `The page says ${said} ${list[0].coin} but its payment link asks for ${amounts[0]}. Nothing was passed on. ${SHOW_THEM}` };
  const amount = amounts[0] || said;
  if (!amount) return { error: `The page gives an address but no amount of ${list[0].coin} that can be read for certain. Nothing was passed on. ${SHOW_THEM}` };

  const best = list.find((f) => f.uri && f.amount) || list.find((f) => f.uri) || list[0];
  const page = hostOf(read.url), from = hostOf(read.from);
  // An exchange rate ("1 BTC = £61,200") is no total.
  const total = require("./spend-guard").extractTotal(text.split("\n").filter((l) => !/=|≈|\bper\b/.test(l) && !NOT_ASKS.test(l)).join("\n")).total;
  const left = timeLeft(text);
  return {
    network: best.network, coin: best.coin, address: best.address, amount,
    // Bitcoin's link can always carry the amount, so the wallet opens with it filled in.
    uri: best.network === "Bitcoin" && !best.amount ? `bitcoin:${best.address}?amount=${amount}` : best.uri,
    shop: from && page && from !== page ? from : page, through: from && page && from !== page ? page : null,
    url: read.url, title: read.title || null, total: total && total.currency ? total : null,
    expires_at: left ? new Date(now + left * 1000).toISOString() : null,
  };
}

module.exports = { readScript, requestFrom, fromUri, amountIn, timeLeft, label, hostOf, CRYPTO_FRAME_HOSTS };

// lib/tidy-links.js: a link as short as its page allows. WhatsApp shows every
// address in full, and a news feed gives its own long one in place of the
// article's: a two-line story arrived over eight lines of letters.

// Tags that only say where a click came from; the page is the same without
// them. Named one by one, as anything else in an address can matter to it.
const TAG = "(?:utm_[a-z_]+|fbclid|gclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|igshid)=[^&#\\s)\\]>\"']*";
const LINK = /https?:\/\/[^\s<>"'\])]+/g;

// An address a site wraps around another to count the click.
function unwrap(link) {
  let u;
  try { u = new URL(link); } catch (_) { return link; }
  const host = u.hostname.replace(/^www\./, "");
  const inside = host === "google.com" && u.pathname === "/url" ? u.searchParams.get("q") || u.searchParams.get("url")
    : host === "bing.com" && u.pathname === "/news/apiclick.aspx" ? u.searchParams.get("url") : null;
  return inside && /^https?:\/\/[^\s<>"')\]]+$/.test(inside) ? inside : link;
}
function tidyLink(link) {
  return unwrap(link)
    .replace(new RegExp(`([?&])${TAG}(?:&${TAG})*(&)?`, "gi"), (_, before, after) => (after ? before : ""));
}

// Everything but code, whose addresses are left as written.
const outsideCode = (text, change) => String(text).split(/(```[^]*?```|`[^`\n]*`)/g).map((part, i) => (i % 2 ? part : change(part))).join("");
// A full stop after a link belongs to the sentence.
const tidy = (text) => outsideCode(text, (part) => part.replace(LINK, (link) => {
  const end = link.match(/[.,;:!?]*$/)[0];
  return tidyLink(link.slice(0, link.length - end.length)) + end;
}));

// Google News gives the article's own address only when asked for it, the way
// its page does on a click. Google changes this without notice, so anything
// unexpected leaves the link as it came, which still opens the article.
const GOOGLE_NEWS = /https:\/\/news\.google\.com\/(?:rss\/)?(?:articles|read)\/([\w-]+)(?:\?[^\s<>"'\])]*)?/g;
const AGENT = { "User-Agent": "Mozilla/5.0 (compatible; ClosedHand/1.0; +https://closedhand.com)" };
// Kept once found. A link Google would not give is left alone for ten minutes,
// so a reply that grows as it is written never waits on it at every change.
const known = new Map();
async function article(id, get) {
  const kept = known.get(id);
  if (kept && (kept.url || kept.until > Date.now())) return kept.url;
  const url = await ownAddress(id, get).catch(() => null);
  if (known.size >= 200) known.delete(known.keys().next().value);
  known.set(id, { url, until: Date.now() + 600000 });
  return url;
}
async function ownAddress(id, get) {
  const signal = AbortSignal.timeout(5000);
  const page = await (await get("https://news.google.com/articles/" + id, { headers: AGENT, signal })).text();
  const sign = (page.match(/data-n-a-sg="([^"]+)"/) || [])[1], at = Number((page.match(/data-n-a-ts="(\d+)"/) || [])[1]);
  if (!sign || !at) return null;
  const ask = ["garturlreq", [["X", "X", ["X", "X"], null, null, 1, 1, "US:en", null, 1, null, null, null, null, null, 0, 1], "X", "X", 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, at, sign];
  const answer = await (await get("https://news.google.com/_/DotsSplashUi/data/batchexecute", {
    method: "POST", headers: { ...AGENT, "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: "f.req=" + encodeURIComponent(JSON.stringify([[["Fbv4je", JSON.stringify(ask)]]])), signal,
  })).text();
  const line = answer.split("\n").find((l) => l.includes("garturlres"));
  const url = JSON.parse(JSON.parse(line).find((r) => r[1] === "Fbv4je")[2])[1];
  if (!/^https?:\/\/[^\s<>"')\]]+$/.test(url) || /(^|\.)google\.com$/.test(new URL(url).hostname)) return null;
  return tidyLink(url);
}

// The words with every link tidied, Google News ones as the article's own.
async function tidyLinks(text, { get = fetch } = {}) {
  const ids = [...new Set([...String(text).matchAll(GOOGLE_NEWS)].map((m) => m[1]))];
  const found = new Map(await Promise.all(ids.map(async (id) => [id, await article(id, get)])));
  return tidy(outsideCode(text, (part) => part.replace(GOOGLE_NEWS, (link, id) => found.get(id) || link)));
}

module.exports = { tidyLinks, tidyLink };

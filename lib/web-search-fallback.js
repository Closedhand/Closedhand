// lib/web-search-fallback.js -- free web search, with no key and nothing to pay.
//
// Every Closedhand can search the web, whatever AI provider it uses. With no
// search key and no provider search, this reads the ordinary results pages of
// DuckDuckGo, Brave Search, DuckDuckGo's Lite page and Bing, asking as an
// ordinary browser does. A request that said it came from a program got a
// check for bots or, from Bing, results that had nothing to do with the
// search, and from a server that left every engine unanswered at once. Each
// answer takes the shape the paid searches return.
//
// An engine can still show a connection a check for bots, more often after a
// burst of searches. A check is never read as "no results": that engine rests
// for a while and the next one answers. Requests to one engine are spaced out
// and a repeated search is answered from memory for ten minutes, so there are
// fewer bursts to begin with. Only when every engine is resting does the
// search fail, with an error the model can act on.
const { isBlockedUrl } = require("./ssrf");

function decodeEntities(s) {
  return String(s || "")
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}
function stripTags(s) { return decodeEntities(String(s || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim(); }

// A results page that is really a check for bots.
class BotCheck extends Error {}

// DuckDuckGo wraps each result URL in a redirect: //duckduckgo.com/l/?uddg=<url>
function realUrl(href) {
  const m = String(href || "").match(/[?&]uddg=([^&]+)/);
  if (m) { try { return decodeURIComponent(m[1]); } catch (_) { return m[1]; } }
  return href;
}

function parseDuckDuckGo(statusCode, body, count = 5) {
  if (statusCode !== 200 || /bots use DuckDuckGo|anomaly-modal|challenge-form/i.test(body)) throw new BotCheck("DuckDuckGo");
  const results = [];
  const linkRe = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snippetRe = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  const snippets = [];
  let m;
  while ((m = snippetRe.exec(body))) snippets.push(stripTags(m[1]));
  let i = 0;
  while ((m = linkRe.exec(body)) && results.length < count) {
    const url = realUrl(decodeEntities(m[1]));
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com/.test(url)) { i++; continue; }
    results.push({ title: stripTags(m[2]), url, snippet: snippets[i] || "" });
    i++;
  }
  return results;
}

// DuckDuckGo's Lite page: a table, each result a result-link and then its
// result-snippet, addresses wrapped as on the main page.
function parseDuckDuckGoLite(statusCode, body, count = 5) {
  const links = [...String(body).matchAll(/<a[^>]+href="([^"]+)"[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/g)];
  if (statusCode !== 200 || /bots use DuckDuckGo|anomaly-modal|challenge-form/i.test(body) || (!links.length && /captcha/i.test(body))) throw new BotCheck("DuckDuckGo Lite");
  const snippets = [...String(body).matchAll(/<td[^>]+class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g)].map((m) => stripTags(m[1]));
  const results = [];
  links.forEach((m, i) => {
    const url = realUrl(decodeEntities(m[1]));
    if (results.length < count && /^https?:\/\//.test(url) && !/duckduckgo\.com/.test(url)) results.push({ title: stripTags(m[2]), url, snippet: snippets[i] || "" });
  });
  return results;
}

// Brave's page marks each web result data-type="web": the first link is the
// result, then its title and its snippet.
function parseBrave(statusCode, body, count = 5) {
  const blocks = String(body).split('data-type="web"').slice(1);
  if (statusCode !== 200 || (!blocks.length && /captcha/i.test(body))) throw new BotCheck("Brave");
  const results = [];
  for (const block of blocks) {
    if (results.length >= count) break;
    const link = block.match(/<a[^>]+href="(https?:\/\/[^"]+)"/);
    const title = block.match(/class="title[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const snippet = block.match(/class="content[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    if (!link || !title) continue;
    const url = decodeEntities(link[1]);
    if (/(^|\.)brave\.com\//.test(url.replace(/^https?:\/\//, ""))) continue;
    results.push({ title: stripTags(title[1]), url, snippet: snippet ? stripTags(snippet[1]) : "" });
  }
  return results;
}

// Bing's results: each li.b_algo has its link in the h2 and its snippet in
// b_caption. The link goes through Bing's redirect, its address in u= as
// "a1" and then base64url; a date before the snippet is left off.
function bingUrl(href) {
  const u = String(href || "").match(/[?&]u=a1([A-Za-z0-9_-]+)/);
  if (!u) return href;
  try { return Buffer.from(u[1], "base64url").toString("utf8"); } catch (_) { return href; }
}
function parseBing(statusCode, body, count = 5) {
  const blocks = String(body).split(/<li class="b_algo"/).slice(1);
  if (statusCode !== 200 || (!blocks.length && /captcha|unusual traffic|b_captcha/i.test(body))) throw new BotCheck("Bing");
  const results = [];
  for (const block of blocks) {
    if (results.length >= count) break;
    const link = block.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!link) continue;
    const url = bingUrl(decodeEntities(link[1]));
    if (!/^https?:\/\//.test(url) || /(^|\.)bing\.com\//.test(url.replace(/^https?:\/\//, ""))) continue;
    const caption = block.match(/class="b_caption"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/);
    const snippet = caption ? stripTags(caption[1].replace(/<span class="news_dt">[\s\S]*?<\/span>/, "")).replace(/^[\s·]+/, "") : "";
    results.push({ title: stripTags(link[2]), url, snippet });
  }
  return results;
}

// Bing can answer a program with results for one word of the search: "best
// ramen in Soho London" came back as dictionary pages for "best", and "do UK
// citizens need a visa" as lessons on "do", all passed on as the answer
// (2026-12-24). Results are about a search when one of them has more than one
// of its words that say something; a search of one or two such words, or in a
// script written without spaces, is not judged.
const SAYS_NOTHING = new Set("a an the and or of in on at to for from by with is are was were be do does did can could will would should has have had it its this that these those what when where which who whom whose how why my your our their i you we they me us now not no if as than then there here about into over near me much many long best top latest new".split(" "));
const wordsOf = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) || [];
function aboutSearch(query, results) {
  const asked = [...new Set(wordsOf(query))].filter((w) => w.length > 1 && !SAYS_NOTHING.has(w));
  if (asked.length < 3 || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(query)) return true;
  // The start of a word is enough: "strikes" is met by "strike", "fee" by "fees".
  const stem = (w) => (w.length > 4 ? w.slice(0, Math.max(4, w.length - 2)) : w);
  return results.some((r) => {
    let url = r.url; try { url = decodeURIComponent(r.url); } catch (_) {}
    const has = wordsOf([r.title, r.snippet, url].join(" "));
    return asked.filter((w) => has.some((h) => h.startsWith(stem(w)))).length >= Math.max(2, Math.ceil(asked.length / 2));
  });
}

const ENGINES = [
  { name: "DuckDuckGo", url: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, parse: parseDuckDuckGo },
  { name: "Brave", url: (q) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`, parse: parseBrave },
  { name: "DuckDuckGo Lite", url: (q) => `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(q)}`, parse: parseDuckDuckGoLite },
  { name: "Bing", url: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`, parse: parseBing },
];
// What an ordinary browser sends; fetch adds the compression it reads.
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-GB,en;q=0.9",
};
// One results page as a browser gets it, compressed or not, following the
// engine's own redirects but never to a private address.
async function browserGet(url, headers) {
  const res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(15000) });
  if (isBlockedUrl(res.url)) throw new Error("Redirect blocked: target is a private/internal address");
  return { statusCode: res.status, body: await res.text() };
}
// An engine that shows a check rests 15 minutes, doubling each time it
// shows another straight after, up to four hours.
const REST_MS = 15 * 60000, MAX_REST_MS = 4 * 3600000;
// At least this long between two requests to one engine, and how long a
// search is remembered.
const GAP_MS = 2000, REMEMBER_MS = 10 * 60000, REMEMBERED = 100;
// An engine that has not answered by then is passed over, so a slow one
// cannot keep a person waiting.
const ANSWER_WITHIN_MS = 8000;

const UNAVAILABLE = "web search is unavailable: the free search engines are showing this connection a check for bots instead of results, so searching again will not help. Fetch a page whose address you know, or answer from what you know and say it is unchecked";

function createFreeSearch({ get = browserGet, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)), engines = ENGINES, answerWithinMs = ANSWER_WITHIN_MS } = {}) {
  const resting = new Map(); // engine name -> { until, rest }
  const nextAt = new Map(); // engine name -> earliest time for its next request
  const remembered = new Map(); // "count:query" -> { at, answer }
  let lead = 0; // the engine that answered last goes first next time
  return async function freeSearch(query, count = 5) {
    const key = count + ":" + String(query).trim().toLowerCase();
    const hit = remembered.get(key);
    if (hit && now() - hit.at < REMEMBER_MS) return hit.answer;
    const order = engines.map((_, i) => engines[(lead + i) % engines.length]);
    let answered = null, lastError = null, astray = false;
    for (const engine of order) {
      const r = resting.get(engine.name);
      if (r && r.until > now()) continue;
      try {
        const at = Math.max(now(), nextAt.get(engine.name) || 0);
        nextAt.set(engine.name, at + GAP_MS);
        if (at > now()) await wait(at - now());
        let timer;
        const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${engine.name} took too long`)), answerWithinMs); });
        const { statusCode, body } = await Promise.race([get(engine.url(query), HEADERS), late]).finally(() => clearTimeout(timer));
        const results = engine.parse(statusCode, body, count);
        if (results.length && !aboutSearch(query, results)) {
          console.warn(`[web-search] ${engine.name} answered something other than the search; went on`);
          astray = true;
          continue;
        }
        resting.delete(engine.name);
        lead = engines.indexOf(engine);
        if (results.length) { answered = { results, source: engine.name }; break; }
        answered = answered || { results, source: engine.name };
      } catch (e) {
        if (e instanceof BotCheck) {
          const rest = r ? Math.min(r.rest * 2, MAX_REST_MS) : REST_MS;
          resting.set(engine.name, { until: now() + rest, rest });
          console.warn(`[web-search] ${engine.name} showed a check for bots; resting it ${Math.round(rest / 60000)} minutes`);
        } else {
          lastError = e;
        }
      }
    }
    if (answered) {
      remembered.delete(key);
      remembered.set(key, { at: now(), answer: answered });
      if (remembered.size > REMEMBERED) remembered.delete(remembered.keys().next().value);
      return answered;
    }
    if (astray) throw new Error(UNAVAILABLE);
    if (lastError) throw new Error(`web search failed: ${lastError.message}`);
    throw new Error(UNAVAILABLE);
  };
}

const freeSearch = createFreeSearch();

module.exports = { freeSearch, createFreeSearch, aboutSearch, parseDuckDuckGo, parseDuckDuckGoLite, parseBrave, parseBing, browserGet, HEADERS, BotCheck, UNAVAILABLE };

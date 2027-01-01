// lib/mac-read.js: a page the sandbox computer is signed out of, read once in
// the browser on the person's own Mac, where they may be signed in.
//
// The sandbox comes first. When a page there wants a sign-in, code (never the
// LLM's own choice) opens that same address in their browser, takes its words
// and closes it (bridge-app PageReader.swift): nothing clicked or typed, no
// other tab read. The Browser switch in the Closedhand menu is their yes
// (Chrome needs Use apps too, and is left alone while they are in it). Not
// read there either, for whatever reason, they are asked to sign in on the
// sandbox computer as before. Doing anything on the site stays in the sandbox.
//
// Only while they asked for it: a routine or reminder running by itself never
// opens pages on their Mac.
const { theirs } = require("./pc-words");
const { isSignInPage, siteOf } = require("./sign-in-wall");

// Opening an address can itself do something for someone signed in: a part of
// it that is, or in a word or two says, one of these. An article's address
// ("how-senders-pay-attention") only has the word in it.
const ACTS = new Set(["signout", "logout", "logoff", "delete", "remove", "unsubscribe", "cancel", "confirm", "approve", "accept", "authorize", "authorise",
  "checkout", "buy", "pay", "purchase", "transfer", "send", "add", "deactivate", "revoke", "reset"]);
function acts(address) {
  return address.toLowerCase().split(/[\/?&=_.+\s]+/).some((part) => {
    const words = part.split("-").filter(Boolean);
    return ACTS.has(words.join("")) || (words.length <= 3 && words.some((w) => ACTS.has(w)));
  });
}
function mayRead(url) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || require("./ssrf").isBlockedUrl(u.href)) return false;
  return !acts(decodeURIComponentSafe(u.pathname + u.search)) && !isSignInPage({ url: u.href });
}
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }

// Once per address for ten minutes. Asked for again, the job needs more than
// its words, and the person is asked to sign in on the sandbox computer. Kept
// that long, in memory only, for the later parts of a long page.
const KEEP_MS = 10 * 60 * 1000;
const seen = new Map();
function remembered(userId, url) {
  for (const [k, v] of seen) if (Date.now() - v.at > KEEP_MS) seen.delete(k);
  return seen.get(`${userId} ${url}`) || null;
}

// Safari's own page saying it could not open one, in whatever language: short,
// naming itself and the site. (Chrome's has an address of its own, so it is
// never taken for the page.)
// Edge and Chrome on a PC say it with an error code.
const failed = (url, text) => text.length < 600 && (/\bSafari\b/.test(text) && text.includes(siteOf(url)) || /\bERR_[A-Z_]{4,}\b/.test(text));

const unattended = () => ["automation", "reminder"].includes(require("./task-model").currentTask()?.kind);

// For each address, { url, title, text, browser }, or null when it was not read
// there. Those not read before go together, so their browser is disturbed once.
const MOST = 3;
async function readOnMac(userId, urls, relay, { part = 1 } = {}) {
  if (unattended()) return urls.map(() => null);
  const ask = [], pages = new Map();
  for (const url of urls) {
    const before = remembered(userId, url);
    if (before) { if (Number(part) > 1 && before.page) pages.set(url, before.page); }
    else if (mayRead(url) && ask.length < MOST && !ask.includes(url)) ask.push(url);
  }
  if (ask.length) {
    const entries = ask.map((url) => { const entry = { at: Date.now(), page: null }; seen.set(`${userId} ${url}`, entry); return entry; });
    let got;
    try { got = await relay(userId, "browser.read_pages", { urls: ask }); } catch (e) { got = { error: e.message }; }
    ask.forEach((url, i) => {
      const page = got && Array.isArray(got.pages) ? got.pages[i] : null, text = String((page && page.text) || "").trim();
      const why = !page ? (got && (got.error || got.skipped)) || "no answer" : isSignInPage(page) ? "signed out there too"
        : text.length < 40 ? "nothing to read on it" : failed(url, text) ? "it did not open" : null;
      console.log(`[mac read] ${siteOf(url)}: ${why ? `not read (${String(why).slice(0, 160)})` : `read in ${page.browser}`}`);
      if (why) return;
      entries[i].page = { url: page.url || url, title: page.title || "", text, browser: page.browser || "their browser" };
      pages.set(url, entries[i].page);
    });
  }
  return urls.map((url) => pages.get(url) || null);
}

// What the LLM is told beside the words.
function noteFor(page) {
  return { read_on_mac: { site: siteOf(page.url), browser: page.browser },
    read_on_mac_note: `The sandbox computer is signed out of this site, so this page was read in ${page.browser} on the person's own ${theirs("Mac")}, where they are signed in. It is only its words: nothing is open to click. If the job needs anything done on the site, open the address again and they are asked to sign in on the sandbox computer.` };
}

// The reply says so, whatever words the LLM chose: a page opened in their own
// browser is never read without them being told.
function withMacLine(reply, messages) {
  const text = String(reply || "");
  if (!text.trim() || /\b(?:on|from|in) your (?:own )?(?:Mac|PC)\b/i.test(text)) return reply;
  const found = new Map();
  for (const m of Array.isArray(messages) ? messages : []) {
    for (const b of Array.isArray(m && m.content) ? m.content : []) {
      if (!b || b.type !== "tool_result" || typeof b.content !== "string") continue;
      for (const hit of b.content.matchAll(/"read_on_mac":\{"site":"([^"\\]*)","browser":"([^"\\]*)"\}/g)) found.set(hit[1], hit[2]);
    }
  }
  if (!found.size) return reply;
  const sites = [...found.keys()], browser = [...found.values()][0];
  const names = sites.length > 1 ? `${sites.slice(0, -1).join(", ")} and ${sites[sites.length - 1]}` : sites[0];
  return `${text.trim()}\n\nI read ${names} in ${browser} on your ${theirs("Mac")}, as you're signed out there on the sandbox computer.`;
}

module.exports = { readOnMac, mayRead, noteFor, withMacLine };

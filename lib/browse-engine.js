// lib/browse-engine.js: which of the sandbox computer's two browsers a step
// runs in.
//
// The visible browser is the Chrome the person watches on the sandbox computer.
// The hidden one has no window: it reads faster, takes several pages at once,
// stays out of the person's way, and carries the visible one's logins (its
// cookies are copied in for every request and handed back after). Closedhand
// picks per job, as the LLM says with `browser`; code knows the sites that
// watch for automation and can restrict an account, which always run visible;
// and a site that answers the hidden browser with a check for bots moves to
// the visible one, where most such checks pass by themselves, for the rest of
// the day.
//
// Reading is the hidden browser's; doing is the visible one's. Typing,
// clicking and pressing keys on a site are done where the person can watch
// and check them before anything is sent: a reply to a refund claim was typed
// in the hidden browser, so the person, told it was about to be sent, looked
// and saw an empty box. The first such step on a site the job has been
// reading hidden is not done there: the page is opened in the visible browser
// and read again (the numbers an outline gives belong to the browser that
// made it), and the step is done on that, there, with the site staying
// visible for the day.
//
// Asked in the web chat and still there, the person can watch, so a page is
// worked on in the visible browser from its first step (watching). Several
// pages read at once stay hidden, and so does a routine, which nobody is
// sitting in front of.

const { looksBlocked } = require("./blocked-page");

const VISIBLE_SITES = /(^|\.)(instagram\.com|facebook\.com|messenger\.com|threads\.net|tiktok\.com|linkedin\.com|x\.com|twitter\.com|snapchat\.com|pinterest\.com|web\.whatsapp\.com)$/i;
const MOVED_FOR_MS = 24 * 60 * 60 * 1000;

// Where each job is (lib/browser-job.js): one job's page is never another's.
const _state = new Map(); // job's key -> { engine, at, lastUrl: { visible, headless } }
const _moved = new Map(); // userId -> Map(host -> until)

function stateOf(userId) {
  const key = require("./browser-job").keyOf(userId);
  if (!_state.has(key)) _state.set(key, { engine: null, lastUrl: {} });
  return _state.get(key);
}
// When this job last did a step in either browser, 0 if it never has.
const browsed = (userId, job) => _state.get(require("./browser-job").keyOf(userId, job))?.at || 0;
const pageOf = (userId, engine) => stateOf(userId).lastUrl[engine] || null;
function moveJob(from, to) {
  const st = _state.get(from);
  _state.delete(from);
  if (st && to) _state.set(to, st);
}

function hostOf(url) {
  try { return new URL(String(url)).hostname.toLowerCase(); } catch { return null; }
}

// The address a step or a sequence opens first.
function firstUrl(input) {
  if (input && input.url) return input.url;
  const steps = input && Array.isArray(input.steps) ? input.steps : [];
  const withUrl = steps.find((s) => s && s.url);
  if (withUrl) return withUrl.url;
  const urls = input && Array.isArray(input.urls) ? input.urls : [];
  return urls[0] || null;
}

function visibleOnly(userId, host) {
  if (!host) return false;
  if (VISIBLE_SITES.test(host)) return true;
  const until = _moved.get(userId)?.get(host);
  return !!until && until > Date.now();
}

const ACTS = new Set(["click", "fill", "press", "upload"]);
function acts(input = {}) {
  if (ACTS.has(input.action)) return true;
  return input.action === "batch" && Array.isArray(input.steps) && input.steps.some((s) => s && ACTS.has(s.action));
}

// A step that types, clicks or presses on a site the job is reading in the
// hidden browser: where to open it in the visible one instead, or null.
function actsHidden(userId, input, engine) {
  if (engine !== "headless" || !acts(input)) return null;
  const url = firstUrl(input) || stateOf(userId).lastUrl.headless || null;
  const host = hostOf(url);
  if (!host) return null;
  return { host, url };
}

// Whether the person asked in the web chat and has it open. Not while the
// visible browser is waiting on them to sign in somewhere: a page opened
// there would take that one from under them.
function watching(userId) {
  const ctx = require("./context");
  if (ctx.activePlatform !== "web" || require("./task-model").currentTask()?.kind === "automation") return false;
  if (!require("./web-chat-ws").hasWebChatConnection(userId)) return false;
  const open = require("./open-questions");
  return !(open.has(ctx, userId) && open.of(ctx, userId).some((q) => q.kind === "sign_in"));
}

// What a step names by its number, however the number is given: as ref, or
// written out in a selector or a script ([data-ch-ref="7"]), where a button's
// words were never looked up and Pay or Send could be pressed unasked.
function numberedIn(value, label) {
  return [...(typeof value === "string" ? value : JSON.stringify(value) || "").matchAll(/data-ch-ref\s*=\s*\\*["']?(\d+)/g)].map((m) => label(Number(m[1]))).filter(Boolean).join(" ");
}
const targetLabel = (step, label) => label(step.ref) || numberedIn(step.selector, label);

// What a step acts on, by the words the outline read it by: one line for each
// number it names. Null when it acts on something no number names (a selector,
// a bare key), which cannot be told to be the same on another page.
function actsOn(input, labelOf) {
  const steps = (input.action === "batch" ? input.steps || [] : [input]).filter((s) => s && ACTS.has(s.action));
  const said = steps.map((s) => targetLabel(s, labelOf));
  return said.length && said.every(Boolean) ? said : null;
}
const stillThere = (before, now) => !!before && !!now && before.join("\n") === now.join("\n");

// Whether it names what it acts on by the numbers of the last outline, which
// belong to the browser that made it.
const numbered = (input) => (input.action === "batch" ? input.steps || [] : [input]).some((s) => s && ((s.ref !== undefined && s.ref !== null && s.ref !== "") || /data-ch-ref/.test(`${s.selector || ""} ${s.script || ""}`)));

function choose(userId, input = {}) {
  const st = stateOf(userId);
  if (input.action === "fill_card" || input.action === "fill_address") return st.engine || "visible"; // where the checkout is
  const host = hostOf(firstUrl(input));
  if (visibleOnly(userId, host)) return "visible";
  // With no address, a press is on the page the job has open, whichever browser
  // it names. A shop's pay button, asked for in the hidden one, was put to the
  // person as paying another shop, whose page was still open there.
  if (!host && st.engine && (numbered(input) || (st.engine === "visible" && acts(input)))) return st.engine;
  if (input.action !== "read_pages" && watching(userId)) return host || input.browser === "visible" ? "visible" : st.engine || "visible";
  if (input.browser === "visible" || input.browser === "headless") return input.browser;
  if (!host) return st.engine || "headless"; // a follow-up stays where the job is
  return "headless";
}

// Whether a step runs where the person can see it. Watch is offered only for
// one that does: offered for any, it opened on a blank tab while the work
// went on for minutes in the hidden browser (2026-12-21).
function shows(userId, input = {}) {
  const engine = choose(userId, input);
  return engine === "visible" || !!actsHidden(userId, input, engine);
}

// A step in the other browser than the last one, with no address of its own,
// picks up on the page the job was on.
function carryOver(userId, engine) {
  const st = stateOf(userId);
  // Nothing opened yet, one page read: that is the page it is on. An order that
  // had read its basket and then asked for "the page" got a travel site's
  // sign-in, left open in another tab (2026-12-23).
  if (!st.engine) return st.read || null;
  if (st.engine === engine) return null;
  return st.lastUrl[st.engine] || null;
}

function ran(userId, engine, url) {
  const st = stateOf(userId);
  st.engine = engine;
  st.at = Date.now();
  if (url && /^https?:/i.test(url)) st.lastUrl[engine] = url;
}

const readOne = (userId, url) => { if (/^https?:/i.test(url || "")) stateOf(userId).read = url; };

// The browser the person's last step ran in: "visible", "headless" or null.
function engineNow(userId) {
  return stateOf(userId).engine;
}

function moveToVisible(userId, host) {
  if (!host) return;
  if (!_moved.has(userId)) _moved.set(userId, new Map());
  _moved.get(userId).set(host, Date.now() + MOVED_FOR_MS);
}

// A page that is a check for bots rather than the page (lib/blocked-page.js),
// or one the site refused outright.
function wasStopped(probe) {
  if (!probe) return false;
  if (probe.status === 403 || probe.status === 429) return true;
  return looksBlocked(probe.html || "", probe.text);
}

function needsPerson(host) {
  return `${host || "The site"} wants a person to show they are human. Ask the person to open the sandbox computer and do it there, once, then carry on.`;
}

// What the browser cleared out of the way by itself (browser_helper.py
// _clear_in_the_way: optional cookies declined, a nag answered "Not now"),
// as one line for the log, or null when it cleared nothing and left nothing.
function clearedLine(result) {
  const cleared = result && Array.isArray(result.cleared) ? result.cleared : [];
  const parts = cleared.map((c) => `${c.kind === "cookies" ? "cookies" : c.kind === "stay" ? "staying signed in" : "a pop-up"} on ${c.host || "the page"}: "${c.pressed}"`);
  if (result && result.in_the_way) parts.push("left a cookie dialog with no way to decline");
  return parts.length ? parts.join("; ") : null;
}

// Several pages at once. The hidden browser reads them together, each in a
// tab of its own; a page on a site that runs visible, or that stops the
// hidden browser with a check, is read in the visible one, one at a time.
// `browse` sends one request to the sandbox computer (lib/sandbox.js).
async function readPages(userId, urls, browse) {
  const read = new Map();
  const visible = urls.filter((u) => visibleOnly(userId, hostOf(u)));
  const hidden = urls.filter((u) => !visible.includes(u));
  if (hidden.length) {
    const answer = await browse({ op: "read_pages", urls: hidden, engine: "headless" });
    const refused = answer && (answer.error || (answer.result && answer.result.error));
    if (refused) return { error: refused };
    for (const page of (answer && answer.result && answer.result.pages) || []) {
      if (!page.error && wasStopped(page.probe)) {
        moveToVisible(userId, hostOf(page.url || page.asked));
        visible.push(page.asked);
        continue;
      }
      const { probe, html, ...kept } = page;
      if (html) { const r = require("./page-reader").readPage(html, page.url); kept.text = r.text; kept.title = kept.title || r.title; }
      read.set(page.asked, kept);
    }
  }
  for (const u of visible) {
    const answer = await browse({ op: "step", engine: "visible", step: { action: "page_text", url: u, probe: true } });
    if (answer && answer.error) { read.set(u, { asked: u, error: answer.error }); continue; }
    const r = (answer && answer.result) || {};
    if (r.error) { read.set(u, { asked: u, error: r.error }); continue; }
    const text = r.html ? require("./page-reader").readPage(r.html, r.url).text : String(r.text || "");
    const page = { asked: u, url: r.url, title: r.title, text, read_in: "visible" };
    // Handed to the person the one way every page is: cleared of what is in
    // the way first (lib/sign-in-wall.js openForPerson).
    if (wasStopped(r.probe)) {
      page.needs_person = needsPerson(hostOf(r.url || u));
      await require("./sign-in-wall").openForPerson(userId, r.url || u, browse);
    }
    read.set(u, page);
    ran(userId, "visible", r.url);
  }
  return { pages: urls.map((u) => read.get(u) || { asked: u, error: "Not read." }) };
}

module.exports = { VISIBLE_SITES, acts, actsHidden, actsOn, numberedIn, targetLabel, stillThere, watching, choose, shows, carryOver, ran, readOne, engineNow, moveToVisible, wasStopped, visibleOnly, hostOf, needsPerson, clearedLine, readPages, browsed, pageOf, moveJob, _reset: () => { _state.clear(); _moved.clear(); } };

// A sign-in page in the sandbox browser means the person has to sign in there
// themselves, once: the browser keeps them signed in for later tasks. Left to
// work that out, an agent emailed the restaurant instead, told the person the
// browser was "signed into a different account" when nobody was signed in,
// and went reading the browser's cookie file. The tool's own result now says
// what to do at the moment it lands on the page, with the link to where the
// person signs in.
const { dashboardBase } = require("./config");

const SIGN_IN_HOST = /^(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|login\.yahoo\.com)$/i;
// A step on the way in is part of signing in too: Instagram's robot check
// after the password sat at /auth_platform/recaptcha/ and read as signed in
// (2026-12-09).
const SIGN_IN_PATH = /\/(sign[-_]?in|log[-_]?in|signin|login|sso|oauth2?|auth(?:[-_][a-z]+)?|(?:re)?captcha|challenge|checkpoint|two[-_]?factor|2fa|mfa|verify|verification|codeentry)(\/|\?|$|#)/i;
const SIGN_IN_TITLE = /\b(sign in|log in|login)\b/i;

// A page that asks for what only the person gives is one too, whatever its
// address: a password (a site's home page can be its sign-in form, as
// Instagram's is, where the job gave up instead of waiting for them,
// 2026-12-08) or a code sent to them. A robot check after the password sits
// at an address like these (Instagram's /challenge/, 2026-12-09); one on any
// other page is a check for bots (browse-engine.js needsPerson), not a
// sign-in. So is a step confirming it is them (a passkey asked for, a choice
// of where to send a code). browser_helper.py _asks_person says which the
// page shows.
function isSignInPage(page) { return !!signInReason(page); }

// What made a page read as a sign-in, for the log: a page seen signed in a
// few seconds later had read as one again and again, and nothing said why
// (2026-12-09).
function signInReason(page) {
  if (!page || !page.url) return null;
  if (page.password_box) return "a password box";
  if (page.code_box) return "a code box";
  if (page.confirm_step) return "a step confirming it is them";
  let u;
  try { u = new URL(String(page.url)); } catch { return null; }
  if (SIGN_IN_HOST.test(u.hostname)) return "a sign-in site";
  if (SIGN_IN_PATH.test(u.pathname)) return `a sign-in address (${u.pathname.slice(0, 60)})`;
  if (SIGN_IN_TITLE.test(String(page.title || ""))) return `a sign-in title (${String(page.title).slice(0, 60)})`;
  return null;
}

// Of several pages read together, those whose address led to a sign-in page
// instead. One asked for by a sign-in address of its own, or that stayed where
// it was and only has "log in" in its title (a guide to logging in), is not.
function sentToSignIn(pages) {
  const at = (url) => { try { const u = new URL(String(url)); return u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/+$/, ""); } catch { return ""; } };
  return (pages || []).filter((p) => p && !p.error && p.url && at(p.url) !== at(p.asked) && isSignInPage(p) && !signInReason({ url: p.asked }));
}

function siteOf(url) {
  try { return new URL(String(url)).hostname.replace(/^www\./, ""); } catch { return ""; }
}

// The page put in front of the person, in the sandbox computer's visible
// browser, where they sign in: true only when the browser says it is there.
// A job once told them "it's open on the page" when it was not, and they
// looked and found nothing. Every page handed to them comes through here,
// cleared of what is in the way, optional cookies declined (browser_helper.py
// clear): Instagram's cookie dialog once covered its sign-in page when they
// were told it was ready. The tab goes to the page only if it is elsewhere.
//
// It waits as long as a step in the visible browser may take (60 s): at 20 s
// a browser still starting answered too late, the person was told the page
// could not be opened while it was up in front of them, and why was never
// logged (2026-12-08). An answer that fails is checked against what the
// browser shows: the page there already counts.
async function openForPerson(userId, url, browse = (body) => require("./sandbox").sandboxBrowse(userId, body, 60000)) {
  if (!/^https?:\/\//i.test(String(url || ""))) return false;
  const site = siteOf(url);
  let why;
  try {
    const answer = await browse({ op: "step", engine: "visible", step: { action: "clear", url: String(url), wait_ms: 2000 } });
    const opened = !!(answer && !answer.error && answer.result && typeof answer.result === "object" && !answer.result.error);
    const cleared = opened ? require("./browse-engine").clearedLine(answer.result) : null;
    if (cleared) console.log(`[sign-in] before handing ${site || "the page"} over: ${cleared}`);
    if (opened) { require("./browser-job").leftForPerson(userId); return true; }
    why = (answer && (answer.error || (answer.result && answer.result.error))) || "no answer";
  } catch (e) { why = e.message; }
  const there = await tabOn(userId, site, browse).catch(() => null);
  console.log(`[sign-in] opening ${site || "the page"} for the person: ${String(why).slice(0, 200)}${there ? "; it is up there all the same" : ""}`);
  return !!there;
}

// The visible browser's tab on this site, read without touching anything
// (browser_helper.py where_now): Closedhand's own tab first.
async function tabOn(userId, site, browse = (body) => require("./sandbox").sandboxBrowse(userId, body, 15000)) {
  if (!site) return null;
  const answer = await browse({ op: "where", engine: "visible" });
  const tabs = (answer && !answer.error && answer.result && Array.isArray(answer.result.tabs)) ? answer.result.tabs : [];
  const onSite = tabs.filter((t) => { const h = siteOf(t.url); return h === site || h.endsWith("." + site) || site.endsWith("." + h); });
  return onSite.find((t) => t.ours) || onSite[0] || null;
}

// Signed in, as the sandbox computer's browser shows it: its tab on the site
// is on no sign-in page (nothing asked of the person: no password, code or
// robot check) and offers no "Sign in" button. A page that still offered one
// had counted as signed in.
async function seenSignedIn(userId, site, browse) {
  const tab = await tabOn(userId, site, browse);
  return !!tab && !isSignInPage(tab) && !tab.offers_sign_in && !tab.robot_check;
}

// While a job waits for a sign-in, the browser is looked at every few
// seconds, and seen signed in twice running, the job carries on by itself:
// the person signed in and then had to come back and say done (2026-12-08).
// "done" still works; the watch ends when the job stops waiting, or after
// half an hour. Not signed in yet, a code the site sent them is put in for
// them (lib/sign-in-codes.js). Seen signed in, what the site puts up next is
// answered on their tabs there as on any page Closedhand opens (browser_helper.py settle: yes to
// saving the sign-in, "Not now" to a nag), so they are not left to press
// "Save info" and "Not now" themselves (2026-12-09). Answered on every look
// that sees them signed in, the last just before the job carries on: on the
// first alone, Instagram's "Save your login info?" was not up yet, and stood
// until the job's own steps reached it (2026-12-10).
// helped(what, pending): a step taken with a code ("chose", "sent",
// "entered", "other way"), or one left to the person ("pick", "late"), for
// the job's line to say.
function watchSignIn(userId, taskId, carryOn, { every = 5000, longest = 30 * 60 * 1000, look = (site) => seenSignedIn(userId, site),
  help = (pending) => require("./sign-in-codes").helpWithCode(userId, pending), helped = () => {},
  settle = (pending) => require("./sandbox").sandboxBrowse(userId, { op: "settle", engine: "visible", site: pending.site }, 30000)
    .then((answer) => { const line = require("./browse-engine").clearedLine(answer && answer.result); if (line) console.log(`[sign-in] after signing in to ${pending.site}: ${line}`); return answer; }) } = {}) {
  const ctx = require("./context");
  const until = Date.now() + longest;
  // Looked at on the job's own tab (lib/browser-job.js).
  const onItsTab = (fn) => require("./browser-job").as(taskId, fn);
  let seen = 0, busy = false;
  // The job that asked has stopped to wait: the watch is nobody's run, so
  // carrying on starts the job afresh (lib/task-model.js outsideTask).
  const timer = require("./task-model").outsideTask(() => setInterval(async () => {
    const openQuestions = require("./open-questions");
    const pending = openQuestions.has(ctx, userId) ? openQuestions.of(ctx, userId).find((q) => q.kind === "sign_in" && q.taskId === taskId) : null;
    if (!pending || Date.now() > until) { clearInterval(timer); return; }
    if (busy) return;
    busy = true;
    try {
      seen = (await onItsTab(() => look(pending.site))) ? seen + 1 : 0;
      if (seen) await onItsTab(() => settle(pending)).catch((e) => console.warn(`[sign-in] after signing in to ${pending.site || "the site"}: ${e.message}`));
      if (seen >= 2 && openQuestions.has(ctx, userId, pending)) { clearInterval(timer); await carryOn(pending); }
      else if (!seen && openQuestions.has(ctx, userId, pending)) {
        const did = await onItsTab(() => help(pending)).catch((e) => { console.warn(`[sign-in] a code for ${pending.site || "the site"}: ${e.message}`); return null; });
        if (did) helped(did, pending);
      }
    } catch (e) { seen = 0; console.warn(`[sign-in] looking for the sign-in: ${e.message}`); }
    finally { busy = false; }
  }, every));
  if (timer.unref) timer.unref();
  return () => clearInterval(timer);
}

async function computersLink() {
  try { const base = await dashboardBase(); return base ? `${base}/#sandbox` : null; } catch { return null; /* no public address */ }
}

async function signInNote(page, { opened = true } = {}) {
  const site = siteOf(page.url);
  const link = await computersLink();
  const where = link ? `at [the sandbox computer](${link})` : "opened with the cube at the top of the web chat";
  const open = opened ? "The page is open there now." : `The page could not be opened there, so tell them to go to ${site || "the site"} in that browser first.`;
  return `This is a sign-in page${site ? ` (${site})` : ""}: the site needs the person signed in. Ask them to sign in to it themselves on Closedhand's sandbox computer, ${where}; it stays signed in for later tasks. ${open} Then carry on from where you are. Offer this before any other way round it. Never type their details, and never look for another way past the sign-in (other addresses, a direct request, the browser's own files).`;
}

// Google's sign-in, met on the way to a Drive, mail or calendar page, when
// that is connected already: said once, so the job goes to the tools that
// reach it instead of asking the person to sign in to what they connected
// (2026-12-28). Met again within the half hour the page itself is what the
// job needs, such as a document edited there, and they are asked as usual.
const GOOGLE_PAGES = /^(?:drive|docs|sheets|slides|mail|calendar|drive\.usercontent)\.google\.com$/;
const toldConnected = new Map();
function alreadyConnected(userId, url, accounts, now = Date.now()) {
  const ready = (accounts || []).filter((a) => !a.needsSignIn && a.email).map((a) => a.email);
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (!ready.length || u.hostname !== "accounts.google.com") return null;
  let to = "";
  try { to = new URL(u.searchParams.get("continue") || "").hostname; } catch { return null; }
  if (!GOOGLE_PAGES.test(to) || now - (toldConnected.get(userId) || 0) < 30 * 60 * 1000) return null;
  toldConnected.set(userId, now);
  return `Nobody needs to sign in for this: the Drive, mail and calendar of ${ready.join(", ")} are already connected. Drive files: drive_search, then drive_read or drive_send_file, which look in every account. Mail and events: search_cache, search_calendar, fetch_attachment. Only when the job can be done nowhere but on Google's own page, open it again and the person will be asked to sign in.`;
}

// A page that is not a sign-in page but offers one ("Sign in" in its header):
// the person is signed out of that site on the sandbox computer. Shown a help
// page like that, a reply said a message thread there "can't be read
// directly", when signing in there was all it needed. The browse result says
// so as facts (lib/signed-out.js adds the line to the reply); told it as an
// instruction, the LLM went on searching elsewhere every time (measured: 0 of
// 5, with or without).
const OFFERS_SIGN_IN = /\[\d+\] (?:link|button) "(?:sign in|log in|login)(?: or (?:register|sign up))?"/i;
function offersSignIn(outline) {
  return OFFERS_SIGN_IN.test(String(outline || ""));
}
async function signedOut(page) {
  return { site: siteOf(page && page.url), url: (page && page.url) || null, sign_in_at: await computersLink() };
}

// A job running in the background stops on a sign-in page and asks in the chat
// it came from (lib/agents.js), with the page already open in the sandbox
// computer's browser; a reply that says it is done carries the job on.
//
// Links are named, never a bare address: a sign-in address ran three lines
// (2026-12-08). It says once where to sign in, and that the job carries on by
// itself (watchSignIn).
// signInPage: false for a site found signed out on a page of its own (one
// that offers "Sign in"), open there as it was. A code the site sends them
// is put in for them where Closedhand can read it (lib/sign-in-codes.js), but
// the question says nothing of it: it is an extra, and said, it read as if
// they should leave the code alone (2026-12-09).
// again: asked already in this chat for this site. The same words a second
// time, after they had said what went wrong, read as a bot not listening
// (2026-12-09): it says where things stand now instead.
// codesBy: the ways a code reaches Closedhand (lib/sign-in-codes.js
// waysHeard), so the person knows a code sent there is put in for them.
async function signInQuestion(site, { url = null, opened = true, signInPage = true, again = false, codesBy = [] } = {}) {
  const link = await computersLink();
  const computer = link ? `[Closedhand's sandbox computer](${link})` : "Closedhand's sandbox computer (the cube at the top of the web chat)";
  const name = site || "the site";
  const how = !opened ? `Sign in on ${computer}: go to ${name} in its browser.`
    : signInPage ? `Sign in on ${computer}, where its sign-in page is open.` : `Sign in on ${computer}, where ${name} is open.`;
  const codes = codeLine(codesBy);
  if (again) return `I still see ${name} asking you to sign in, so you're not in yet. ${how}${codes} I'll carry on as soon as I see you're in.`;
  // Seen signed in, it carries on by itself (watchSignIn); their word is the
  // way on if that look misses it, so it is asked for too (2026-12-09).
  return `${site || "This site"} needs you signed in before I can carry on. ${how}${codes} It stays signed in for next time. I'll carry on as soon as I see you're in, or tell me when you are.`;
}
// A code sent where Closedhand reads it is put in for them: said, so they
// don't fetch it themselves while it is (2026-12-10).
// Sent "by text", fetched "from your texts".
const WAY_NAME = { whatsapp: "WhatsApp", email: "email", sms: "text" };
const FROM_NAME = { ...WAY_NAME, sms: "texts" };
function codeLine(ways = []) {
  const named = ways.map((w) => WAY_NAME[w]).filter(Boolean);
  const list = named.length > 1 ? `${named.slice(0, -1).join(", ")} or ${named.at(-1)}` : named[0];
  return named.length ? ` If it sends a code by ${list}, I'll put it in for you, or you can type it yourself.` : "";
}
// What the job's line says while it helps with a code.
function codeStep(what, site, way) {
  const where = FROM_NAME[way] ? `your ${FROM_NAME[way]}` : "your messages";
  if (what === "chose" || what === "sent") return `Getting the code from ${where} to put in for you, or type it yourself`;
  if (what === "entered") return `Put in the code from ${where}, checking it worked`;
  if (what === "other way") return `Asking ${site || "the site"} to send its code another way`;
  if (what === "pick") return `Pick how ${site || "the site"} sends your code, on the sandbox computer`;
  if (what === "late") return `No code from ${where} has reached me yet. If you got one, type it in yourself`;
  return null;
}

// Told the page is not there ("it isn't open", "I can't see it"): it is opened
// again, and the job goes on waiting. What is said back, by whether it opened.
async function reopenedReply(opened, url) {
  const link = await computersLink();
  const there = link ? `[the sandbox computer](${link})` : "the sandbox computer (the cube at the top of the web chat)";
  return opened ? `Sorry, it wasn't there. It's open now on ${there}, and I'll carry on as soon as you're in.`
    : `I couldn't open it there myself. Go to ${siteOf(url) || "the site"} in the browser on ${there} and sign in, and I'll carry on as soon as you're in.`;
}

// "done", "signed in", "I've logged in now": carry on. "no", "skip", "can't":
// go on without. "not yet", "one sec": keep waiting. "it isn't open", "I
// can't see it": the page is not in front of them, so it is opened again
// (a reply like that was taken for moving on, and the job was dropped).
const WAIT = /\b(not yet|wait|hold on|hang on|one (sec|second|moment|min|minute)|in a (sec|second|bit|minute)|still|later)\b/i;
const DONE = /\b(done|signed|logged|finished|ready|yes|yep|yeah|ok|okay|sure|go)\b/i;
const NOT = /\b(no|nope|nah|skip|can'?t|cannot|won'?t|don'?t|not|never|stop|cancel)\b/i;
// A longer reply carries the job on when it says plainly that they have
// signed in ("I've signed in there now. Should I keep the screen open?"): read
// by the short words alone, it was taken for moving on and the job was lost.
const SAYS_SIGNED_IN = /\b(?:i'?m|i am|i'?ve|i have|we'?re|it'?s|all|now|just|got)\s+(?:now\s+|just\s+|all\s+)?(?:signed|logged)\s+(?:in|on)\b|\b(?:signed|logged) in (?:now|on it|there|fine)\b/i;
const SAYS_NOT_SIGNED_IN = /\b(?:can'?t|cannot|couldn'?t|won'?t|not|haven'?t|hasn'?t|didn'?t|isn'?t)\s+(?:yet\s+|be\s+|been\s+|able to\s+)?(?:sign|log)(?:ged)?\s*(?:in|on)\b/i;
// The page is not there: "it's not open", "you don't have it open", "there's
// no Lumo page", "I can't see it", "it's blank", "it's on a different page".
const SAYS_MISSING = new RegExp([
  "\\b(?:isn'?t|is not|wasn'?t|was not|it'?s not|its not|not)\\s+(?:\\w+\\s+){0,3}?(?:open|opened|there|showing|up|loaded|on (?:the|my) screen)\\b",
  "\\b(?:don'?t|doesn'?t|do not|does not|didn'?t|did not|haven'?t|hasn'?t|have not|has not)\\s+(?:\\w+\\s+){0,2}?(?:have|has|open|opened|see|show|showing)\\s+(?:\\w+\\s+){0,3}?(?:open|there|up|anything|it|the page|any page)\\b",
  "\\bthere'?s no\\s+(?:\\w+\\s+){0,3}?(?:page|tab|window|site)\\b",
  "\\bno\\s+(?:\\w+\\s+){0,2}?(?:page|tab|window)\\s+(?:is\\s+)?(?:open|there|showing)\\b",
  // Them, and the page: "not sure why you couldn't see it" and "I can't find
  // the invoice" are about something else.
  "(?<!\\b(?:you|it|he|she|they|we|closedhand)\\s)\\b(?:can'?t|cannot|couldn'?t)\\s+(?:see|find)\\s*(?:$|[.,!?]|(?:it|that|this|anything|(?:the |a |any |that )?(?:\\w+[- ]){0,2}?(?:page|tab|window|site|screen|browser))\\b)",
  "\\b(?:blank|empty)\\b",
  "\\b(?:wrong|different|another)\\s+(?:page|site|tab)\\b",
].join("|"), "i");
function signInAnswer(text) {
  const t = String(text || "").replace(/[’]/g, "'").trim();
  if (!t) return null;
  const japanese = require("./japanese-answer").japaneseSignIn(t);
  if (japanese) return japanese;
  if (SAYS_MISSING.test(t) && !SAYS_SIGNED_IN.test(t) && !SAYS_NOT_SIGNED_IN.test(t)) return "missing";
  if (t.split(/\s+/).length > 8) return SAYS_SIGNED_IN.test(t) && !SAYS_NOT_SIGNED_IN.test(t) ? "done" : null;
  if (WAIT.test(t)) return "wait";
  if (NOT.test(t)) return "no";
  if (DONE.test(t)) return "done";
  return null;
}

// The sign-in the last tool results stopped on (lib/tools/handlers.js
// sign_in_needed), read from the messages as they were sent: a chat turn hands
// such a request over (lib/engine.js waitMet) and the task asks at once.
function neededIn(messages) {
  const last = Array.isArray(messages) ? messages[messages.length - 1] : null;
  for (const b of Array.isArray(last?.content) ? last.content : []) {
    if (b?.type !== "tool_result") continue;
    const text = typeof b.content === "string" ? b.content
      : Array.isArray(b.content) ? b.content.filter((c) => c?.type === "text").map((c) => c.text).join("\n") : "";
    if (!text.includes('"sign_in_needed"')) continue;
    const field = (name) => { const m = text.match(new RegExp(`"${name}":"((?:[^"\\\\]|\\\\.)*)"`)); return m ? JSON.parse(`"${m[1]}"`) : null; };
    return { site: field("sign_in_site") || "", url: field("sign_in_url"), opened: !text.includes('"sign_in_opened":false') };
  }
  return null;
}

module.exports = { codeLine, codeStep, isSignInPage, sentToSignIn, signInReason, signInNote, alreadyConnected, siteOf, signInQuestion, signInAnswer, openForPerson, reopenedReply, offersSignIn, signedOut, computersLink, tabOn, seenSignedIn, watchSignIn, neededIn };

// lib/sign-in-codes.js: a code a site sends the person while they sign in on
// the sandbox computer, put in for them the way they would do it themselves.
// Asked for a code sent to their phone, the person had to fetch it there and
// type it on the sandbox computer, though Closedhand reads their WhatsApp and
// mail (2026-12-09).
//
// Only while a job waits on their sign-in to that site (lib/sign-in-wall.js
// watchSignIn), on Closedhand's own tab there, and only a code that came
// after the wait began, from a message that names the site. Where the page
// offers a way Closedhand can read (WhatsApp, then email, then a text) and
// the code went somewhere else, it asks for that way ("Try another way"); it
// ticks "trust this device" so the code is not asked for next time, and
// submits. A check that they are not a robot stays theirs. The code is never
// said in chat or written to the log. A passkey asked for is passed by the
// same "Try another way": the sandbox computer has none.

const KEEP_MS = 15 * 60 * 1000;
const heardCodes = new Map(); // userId -> [{ via, from, text, at }]

// The code in a message that is about one: "123456 is your Instagram code",
// "Your verification code: 482 913", "Your code is 482913." Six digits first,
// then five to eight, then four that are not a year. Never part of a decimal,
// a time or a date ("4.50", "19:30", "12/05"), though a full stop may end it.
const ABOUT_A_CODE = /\b(code|verification|verify|otp|one[- ]time|passcode|pin|security|log ?in|sign[- ]in|2fa|confirm)/i;
function codeIn(text) {
  const t = String(text || "").replace(/[*_~]/g, "");
  if (!ABOUT_A_CODE.test(t)) return null;
  const found = [...t.matchAll(/(?<![\d.,:/+£$€-])(\d{3}[ -]\d{3}|\d{4,8})(?!\d|[.,:/-]\d|\s?(?:am|pm|%))/gi)].map((m) => m[1].replace(/\D/g, ""));
  return found.find((c) => c.length === 6) || found.find((c) => c.length >= 5) || found.find((c) => !/^(19|20)\d\d$/.test(c)) || null;
}

// The site's own name, as messages from it say it: instagram.com is
// "instagram", accounts.google.com "google", bbc.co.uk "bbc".
function brandOf(site) {
  const labels = String(site || "").toLowerCase().replace(/^www\./, "").split(".").filter(Boolean);
  if (labels.length < 2) return labels[0] || "";
  const short = labels.length >= 3 && labels.at(-1).length === 2 && labels.at(-2).length <= 3;
  return labels.at(short ? -3 : -2);
}
// From the site: the message or its sender names it ("Instagram", a sender
// "Microsoft" for microsoftonline.com).
function fromSite(site, from, text) {
  const brand = brandOf(site);
  if (!brand) return false;
  const said = `${from || ""} ${text || ""}`.toLowerCase();
  if (said.includes(brand)) return true;
  return String(from || "").toLowerCase().split(/[^a-z0-9]+/).some((w) => w.length >= 4 && brand.includes(w));
}

// A message that arrived in a chat app (lib/platforms/whatsapp-linked.js) or
// by text (lookAtTexts), kept a short while only if it carries a code. A text
// is read again at each look, so one already kept is kept once.
// Said in the log, never the code: an Instagram code on WhatsApp went
// unused and nothing said whether it was ever heard (2026-12-10).
function heard(userId, { via, from, text, at = Date.now() }) {
  if (!userId || !codeIn(text)) return;
  const kept = (heardCodes.get(userId) || []).filter((m) => Date.now() - m.at < KEEP_MS);
  const said = { via, from: String(from || ""), text: String(text).slice(0, 500), at };
  if (kept.some((m) => m.via === said.via && m.at === said.at && m.from === said.from && m.text === said.text)) return;
  kept.push(said);
  heardCodes.set(userId, kept.slice(-20));
  console.log(`[sign-in] heard a code by ${via}, from a sender ${from ? "with a name" : "with no name"}`);
}

// Mail arrives every few minutes by itself: while a code is awaited by email,
// the mailbox is looked at now and then, without holding anything up.
let mailAskedAt = 0;
function refreshMail(userId) {
  if (Date.now() - mailAskedAt < 30000) return;
  mailAskedAt = Date.now();
  (async () => {
    const store = await require("../user-store").UserStore.load(userId);
    if (!store) return;
    const { syncMailboxNow } = require("./services/data-sync");
    for (const kind of ["gmail", "outlook"]) await syncMailboxNow(userId, store, kind).catch(() => {});
  })().catch((e) => console.warn(`[sign-in] checking mail for a code: ${e.message}`));
}

// Texts: what the person's phone gets by text reaches their Mac's Messages
// app (iMessage, or texts their iPhone passes on), where Closedhand for Mac or
// Closedhand Bridge reads the code-like ones of the last few minutes while its
// Messages switch is on and macOS allows it (MessagesBridge.swift). While a
// code is awaited by text the Mac is asked at each look, and what it has is
// heard like a WhatsApp message. Nothing comes back from a Mac whose switch is
// off, one macOS hasn't allowed, or one not connected.
// What the Mac answered is logged when it changes, never the texts: a run
// where no texted code came showed nothing of why (2026-12-10).
const TEXTS_EVERY_MS = 4000;
const textsAskedAt = new Map(); // userId -> when the Mac was last asked
const textsSaid = new Map(); // userId -> what the Mac last answered, as logged
const macAnswer = (userId, since, timeoutMs) => require("./services/bridge-relay")
  .bridgeRequest(userId, "messages.codes", { since }, timeoutMs)
  .then((texts) => (Array.isArray(texts) ? { texts } : { why: (texts && texts.error) || "no texts in its answer" }), (e) => ({ why: e.message || "no answer" }));
const askMac = (userId, since, timeoutMs) => macAnswer(userId, since, timeoutMs).then((a) => a.texts || null);
async function lookAtTexts(userId, since) {
  if (Date.now() - (textsAskedAt.get(userId) || 0) < TEXTS_EVERY_MS) return;
  textsAskedAt.set(userId, Date.now());
  const got = await macAnswer(userId, since, 8000);
  const said = got.texts ? `${got.texts.length} text${got.texts.length === 1 ? "" : "s"} with a number that could be a code` : `nothing (${got.why})`;
  if (textsSaid.get(userId) !== said) { textsSaid.set(userId, said); console.log(`[sign-in] Messages on the Mac: ${said}`); }
  for (const t of got.texts || []) heard(userId, { via: "sms", from: t.from, text: t.text, at: Number(t.at) || Date.now() });
}

// The newest code from the site that came after `since`, by the ways given,
// not one already put in. unnamed: the page says its code went to WhatsApp or
// by text, so a message there since then counts even when neither it nor its
// sender names the site (a verification template from a business with no
// name on record, a text from a short number), after any that does name it.
async function freshCode(userId, { site, since, via = ["whatsapp", "email", "sms"], used = new Set(), unnamed = false }) {
  const found = [];
  if (via.includes("sms")) await lookAtTexts(userId, since);
  for (const m of heardCodes.get(userId) || []) {
    if (!via.includes(m.via) || m.at < since) continue;
    const named = fromSite(site, m.from, m.text);
    if (named || unnamed) found.push({ code: codeIn(m.text), via: m.via, at: m.at, named });
  }
  if (via.includes("email")) {
    refreshMail(userId);
    const { data } = await require("./db").supabase.from("data_cache").select("data, created_at")
      .eq("user_id", userId).eq("type", "email").gte("created_at", new Date(since).toISOString())
      .order("created_at", { ascending: false }).limit(20);
    for (const row of data || []) {
      const d = row.data || {};
      const text = `${d.subject || ""}\n${d.body || d.snippet || ""}`;
      if (fromSite(site, d.from, text)) found.push({ code: codeIn(text), via: "email", at: Date.parse(row.created_at) });
    }
  }
  return found.filter((f) => f.code && !used.has(f.code)).sort((a, b) => (b.named !== false) - (a.named !== false) || b.at - a.at)[0] || null;
}

// The ways a code can reach Closedhand: WhatsApp while it is connected now
// (a link on record whose phone has since logged it out hears nothing), mail
// it reads, and texts while the Mac answers for them now (asked at most once
// a minute). Telegram is a bot, which sees only what is sent to it.
const MAC_TEXTS_MS = 60000;
const macTexts = new Map(); // userId -> { at, ok }
async function textsHeard(userId) {
  const known = macTexts.get(userId);
  if (known && Date.now() - known.at < MAC_TEXTS_MS) return known.ok;
  const ok = (await askMac(userId, Date.now(), 5000)) !== null;
  macTexts.set(userId, { at: Date.now(), ok });
  return ok;
}
async function waysHeard(userId) {
  const ways = [];
  if (require("./platforms/whatsapp-linked").selfChat(userId)) ways.push("whatsapp");
  const { data } = await require("./db").supabase.from("data_cache").select("id").eq("user_id", userId).eq("type", "email").limit(1);
  if (data && data.length) ways.push("email");
  if (await textsHeard(userId)) ways.push("sms");
  return ways;
}

// A WhatsApp message or a text often names no site: one the page says its
// code went to counts anyway (freshCode unnamed).
const UNNAMED_WAYS = ["whatsapp", "sms"];

const states = new WeakMap();
const stateOf = (pending) => {
  if (!states.has(pending)) states.set(pending, { other: false, chose: new Set(), sent: false, used: new Set() });
  return states.get(pending);
};

// One look while a job waits on a sign-in: what the site's page asks for, and
// the one thing to do about it, if any. Returns what was done, or null.
// A code awaited this long with none arriving is said, once a wait: one
// that came to the person but never reached Closedhand left the job's line
// saying it was fetching it (2026-12-10).
const LATE_MS = 2 * 60 * 1000;

async function helpWithCode(userId, pending, {
  browse = (body) => require("./sandbox").sandboxBrowse(userId, body, 30000),
  ways = () => waysHeard(userId),
  find = (opts) => freshCode(userId, opts),
  now = Date.now,
} = {}) {
  const site = pending && pending.site;
  if (!site) return null;
  const wall = require("./sign-in-wall");
  // Closedhand's own tab, on the site, asking for a code or how to send one:
  // never while the password is still to be typed, or a robot check is up.
  const tab = await wall.tabOn(userId, site, browse);
  if (!tab || !tab.ours || tab.password_box || tab.robot_check || !wall.isSignInPage(tab)) return null;
  const step = async (mode, more = {}) => {
    const answer = await browse({ op: "step", engine: "visible", step: { action: "sign_in_code", site, mode, ...more } });
    const r = answer && !answer.error && answer.result;
    return r && typeof r === "object" && !r.error && r.tab !== false ? r : null;
  };
  const look = await step("look");
  if (!look) return null;
  const st = stateOf(pending);
  // A choice Closedhand could not make is the person's, said once: a page
  // whose ways it could not press left them stuck there unaware (2026-12-10).
  const theirPick = () => {
    if (st.asked) return null;
    st.asked = true;
    console.log(`[sign-in] ${site} offers ways to send its code that Closedhand can't choose; asked the person`);
    return "pick";
  };
  const otherWay = async (why) => {
    st.other = true;
    const r = await step("other");
    if (r && r.other) { console.log(`[sign-in] ${site} ${why}; asked for another way`); return "other way"; }
    return null;
  };
  // A passkey asked for: the sandbox computer has none (browser_helper.py
  // _NO_PASSKEYS_JS), so the page's other ways, whichever Closedhand reads.
  // Left there, the person had to press Cancel and "Try another way"
  // themselves (2026-12-09).
  if (look.passkey && !look.code_box && look.other_way && !st.other) return otherWay("asked for a passkey");
  const can = await ways();
  if (!can.length) return null;
  // The code went where Closedhand reads it (or the page does not say): the
  // newest one from the site goes in, unless something of theirs is typed
  // there already.
  if (look.code_box && (can.includes(look.sent_to) || !look.sent_to)) {
    if (look.filled && !st.used.has(look.filled)) return null;
    const found = await find({ site, since: pending.pausedAt || 0, via: look.sent_to ? [look.sent_to] : can, used: st.used, unnamed: UNNAMED_WAYS.includes(look.sent_to) || (!look.sent_to && UNNAMED_WAYS.some((w) => st.chose.has(w))) });
    if (found) {
      st.used.add(found.code);
      const r = await step("enter", { code: found.code });
      if (r && r.entered) { st.via = found.via; st.waitFrom = null; st.late = false; console.log(`[sign-in] put in the code ${site} sent by ${found.via}${r.trust ? ", trusting this device" : ""}`); return "entered"; }
      return null;
    }
    if (st.waitFrom == null) st.waitFrom = now();
    if (!st.late && now() - st.waitFrom >= LATE_MS) {
      st.late = true;
      st.via = look.sent_to || st.via;
      console.log(`[sign-in] no code from ${site} by ${look.sent_to || "any way Closedhand reads"} after ${LATE_MS / 60000} minutes`);
      return "late";
    }
    if (look.sent_to) return null; // still on its way
  }
  // Offered a way Closedhand reads ("Get a code on WhatsApp instead", or a
  // choice of ways): that one.
  const way = can.find((w) => (look.ways || []).includes(w) && !st.chose.has(w) && w !== look.sent_to);
  if (way) {
    st.chose.add(way);
    const r = await step("choose", { prefer: [way] });
    if (r && r.chose) { st.via = way; console.log(`[sign-in] asked ${site} to send its code by ${way}`); return "chose"; }
    return theirPick();
  }
  // "We'll send a code to your WhatsApp": send it.
  if (look.send && !st.sent && can.includes(look.sent_to)) {
    st.sent = true;
    const r = await step("send");
    if (r && r.sending) { st.via = look.sent_to; console.log(`[sign-in] asked ${site} to send its code by ${look.sent_to}`); return "sent"; }
    return null;
  }
  // Sent where Closedhand cannot read it (an authenticator app, a text with
  // Messages off on the Mac): the page's other ways, once.
  if (look.code_box && look.other_way && !st.other) return otherWay(`sent its code by ${look.sent_to || "a way Closedhand can't read"}`);
  // A choice of ways, none of them one Closedhand reads or could press.
  if (!look.code_box && (look.ways || []).length) return theirPick();
  return null;
}

// The way the code being helped with comes by, for the job's line.
const codeVia = (pending) => (pending && states.has(pending) ? states.get(pending).via || null : null);

module.exports = { heard, codeIn, brandOf, fromSite, freshCode, waysHeard, helpWithCode, codeVia };

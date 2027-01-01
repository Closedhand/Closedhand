// lib/waiting-on.js: what waits on the person, in one look, for the chat's
// "anything need doing?" and "who haven't I answered?": each conversation,
// by mail or in a chat app, where someone else wrote last and they have not
// written since; their unsent mail drafts; and their calendar today and
// tomorrow. Which conversations wait on them is worked out by Pulse's own
// rules (lib/pulse-facts.js), so the chat and Pulse never disagree. Asked by
// searching instead, "anything else need doing today?" took three calls of
// the LLM, one of them a search of their mail for the word "draft".

const facts = require("./pulse-facts");
const { sortedAsBulk, JUNK_SENDER } = require("./pulse-triage");

const DAY = 86400000;
const SHOWN = 40;
const DRAFTS = 10;

// The mail each booking since `since` came from, so what its provider sent
// around it reads as part of the booking (lib/pulse-facts.js partOfBooking).
async function bookingMail(db, userId, since) {
  const { data: made } = await db.from("bookings").select("source_email_id")
    .eq("user_id", userId).gt("detected_at", since).not("source_email_id", "is", null).limit(50);
  const ids = [...new Set((made || []).map((b) => b.source_email_id))];
  if (!ids.length) return [];
  const { data: from } = await db.from("data_cache").select("received_at, data->>from, data->>date")
    .eq("user_id", userId).eq("type", "email").in("external_id", ids);
  return (from || []).map((r) => ({ domain: facts.domainOf(r.from), at: Date.parse(r.date || r.received_at) || 0 })).filter((b) => b.domain && b.at);
}

// Whether they have ever written in a chat (lib/pulse-facts.js quietGroups).
function wroteIn(db, userId) {
  return async (chat) => {
    const { data } = await db.from("data_cache").select("external_id").eq("user_id", userId).eq("type", "message")
      .eq("data->>chat", chat).eq("data->>sender", "me").limit(1);
    return !!(data && data.length);
  };
}

// Mail that could be someone waiting on their reply: to them, from a person.
// Not what they sent or drafted, not a no-reply address, not what came around
// a booking, and not what their mail provider set apart as bulk (`bulk` on the
// cached email: Gmail's tabs other than Primary, Outlook's Other, a mailing
// list's headers; lib/services/email-record.js) unless it is someone replying.
// Without the bulk mark, 298 threads waited on one person over two weeks,
// meetup invitations and newsletters among them; with it alone, a customer's
// reply to a shop's delivery notice, filed under Updates with the notice, was
// left out.
const sentMail = (e) => Array.isArray(e.data.labels) && e.data.labels.includes("SENT");
const drafted = (e) => e.data.is_draft === "true" || e.data.is_draft === true;
const REPLY = /^\s*(re|aw|sv|antw)\s*:/i;
function awaitsReply(e, booked = []) {
  const d = e.data;
  const bulk = (d.bulk === true || d.bulk === "true") && !REPLY.test(d.subject || "");
  return !sentMail(e) && !drafted(e) && !JUNK_SENDER.test(d.from || "") && !bulk && !sortedAsBulk(d.labels) && !facts.partOfBooking(e, booked);
}

const clip = (s, n = 200) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
// A row as the cache gives it, its data fields under `data` as Pulse reads them.
const asRow = ({ source, type, external_id, received_at, ...data }) => ({ source, type, external_id, received_at, data });
const rows = (res) => {
  if (res.error) throw new Error(res.error.message || String(res.error));
  return (res.data || []).map(asRow);
};

async function waitingOn(userId, { days = 14, now = Date.now(), db = require("./db").supabase, calendar = null } = {}) {
  const span = Math.min(30, Math.max(1, Math.round(Number(days) || 14)));
  const since = new Date(now - span * DAY).toISOString();
  const chatFields = "source, type, external_id, received_at, data->>chat, data->>chat_name, data->>sender, data->>text, data->>date";
  const lookCalendar = calendar || ((id) => require("./services/data-access").searchCalendar(id, { start: "today", end: "2 days" }));
  const [mineRes, theirsRes, mailRes, booked, cal] = await Promise.all([
    db.from("data_cache").select(chatFields)
      .eq("user_id", userId).eq("type", "message").neq("source", "conversation").eq("data->>sender", "me")
      .gt("received_at", since).order("received_at", { ascending: false }).limit(3000),
    db.from("data_cache").select(chatFields)
      .eq("user_id", userId).eq("type", "message").neq("source", "conversation").neq("data->>sender", "me")
      .gt("received_at", since).order("received_at", { ascending: false }).limit(3000),
    db.from("data_cache").select("source, type, external_id, received_at, data->>from, data->>to, data->>subject, data->labels, data->>threadId, data->>snippet, data->>account, data->>is_draft, data->>draft_id, data->>inReplyTo, data->>date, data->>bulk")
      .eq("user_id", userId).eq("type", "email")
      .gt("received_at", since).order("received_at", { ascending: false }).limit(3000),
    bookingMail(db, userId, since).catch(() => []),
    Promise.resolve().then(() => lookCalendar(userId)).catch((e) => ({ error: `Calendar not read: ${e.message}` })),
  ]);
  const mine = rows(mineRes), theirs = rows(theirsRes), mail = rows(mailRes);

  const wrote = facts.lastWritten({ mine, sentMail: mail.filter(sentMail) });
  const inbound = mail.filter((e) => awaitsReply(e, booked));
  const watches = require("./watches");
  const all = facts.waiting([...theirs, ...inbound], wrote, now).filter((r) => !watches.ignored(r));
  const quiet = await facts.quietGroups(all, wroteIn(db, userId)).catch(() => new Set());
  const spoken = all.filter((r) => !facts.neverWrote(r, quiet));
  const waiting = spoken.filter((r) => !facts.isGroup(r)), groups = spoken.filter(facts.isGroup);

  const item = (r) => (r.type === "email"
    ? { source: r.source, id: r.external_id, account: r.data.account, from: r.data.from, subject: r.data.subject, said: clip(r.data.snippet), date: r.data.date || r.received_at }
    : { source: r.source, id: r.external_id, chat: r.data.chat_name || r.data.chat, from: r.data.sender, said: clip(r.data.text), date: r.data.date || r.received_at });
  const drafts = mail.filter(drafted).slice(0, DRAFTS);
  // How many, from where, never who: so a reply that left something out can
  // be told from a look that never found it, as the calendar's count is.
  const from = {};
  for (const r of waiting) from[r.source] = (from[r.source] || 0) + 1;
  console.log(`[waiting] ${waiting.length} waiting${waiting.length ? ` (${Object.entries(from).map(([k, n]) => `${k} ${n}`).join(", ")})` : ""}, ${groups.length} groups apart, ${all.length - spoken.length} left out as groups they never write in, ${drafts.length} unsent drafts`);
  const behind = require("./draft-behind");
  const moved = await behind.forDrafts(db, userId, drafts.map((d) => ({ ...d.data, id: d.external_id, source: d.source, received_at: d.received_at }))).catch(() => new Map());

  return {
    waiting_on_you: waiting.slice(0, SHOWN).map((r) => ({ ...item(r), waiting: facts.replyNote(r, wrote, now) })),
    ...(waiting.length > SHOWN ? { more_waiting: waiting.length - SHOWN } : {}),
    // Said to everyone there, so theirs to answer only when it is to them.
    ...(groups.length ? { last_said_in_groups: { read_as: require("./chat-thread").WHAT_IT_ANSWERS, groups: groups.slice(0, 10).map(item) } } : {}),
    unsent_drafts: drafts.map((d) => ({ source: d.source, id: d.external_id, draft_id: d.data.draft_id, account: d.data.account, to: d.data.to, subject: d.data.subject, said: clip(d.data.snippet), date: d.data.date || d.received_at,
      ...behind.field(moved.get(String(d.data.draft_id || d.external_id))) })),
    calendar_today_and_tomorrow: cal,
    range_used: `conversations and drafts from the last ${span} days`,
    left_out: "mailing lists, automatic mail, booking mail, sign-in codes, and groups they have never written in",
  };
}

module.exports = { waitingOn, awaitsReply, bookingMail, wroteIn };

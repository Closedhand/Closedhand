// A reply draft its thread has moved on from: the emails that came in on the
// thread after the one the draft answers. A draft answering a customer's
// earlier email sat unsent while two more came in from her, and nothing said
// so until the person asked for it to be moved. Shown beside the draft
// wherever Closedhand reads it (search_cache, read_cached_record, a draft
// update's result) and beside the new email in Pulse's picture, so it can be
// said and the move offered (the draft update tools' reply_to_message_id).
//
// What a draft answers is its In-Reply-To where the mailbox gives one
// (inReplyTo on the cached copy); otherwise its own last save stands in.

const threadOf = (d) => (d && (d.threadId || d.thread_id)) ? String(d.threadId || d.thread_id) : null;
const labelsOf = (r) => (Array.isArray(r.labels) ? r.labels : []);
const inbound = (r) => r.is_draft !== true && r.is_draft !== "true" && !labelsOf(r).includes("SENT") && !labelsOf(r).includes("DRAFT");
const time = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; };

// Every cached email on these threads, oldest first.
async function threadRows(db, userId, threads) {
  if (!threads.length) return [];
  const { data, error } = await db.from("data_cache")
    .select("external_id, source, received_at, data->>from, data->>account, data->>threadId, data->>messageId_header, data->>inReplyTo, data->>is_draft, data->>draft_id, data->>date, data->labels")
    .eq("user_id", userId).eq("type", "email").in("data->>threadId", threads.slice(0, 50))
    .order("received_at", { ascending: true }).limit(1000);
  if (error) throw new Error(error.message);
  return data || [];
}

// How far each draft's thread has moved on: draft id -> { emails, latest:
// { id, source, from, date } }, only for drafts something came in after.
function behindOf(drafts, rows) {
  const out = new Map();
  for (const d of drafts) {
    const thread = threadOf(d);
    const key = d.draft_id || d.id;
    if (!thread || !key) continue;
    const mine = rows.filter((r) => r.threadId === thread && (!d.source || !r.source || r.source === d.source) && (!d.account || !r.account || r.account === d.account));
    const answered = d.inReplyTo ? mine.find((r) => r.messageId_header === d.inReplyTo) : null;
    const since = time(answered && answered.received_at) ?? time(d.received_at) ?? time(d.date);
    if (since == null) continue;
    const newer = mine.filter((r) => inbound(r) && (time(r.received_at) ?? 0) > since);
    if (!newer.length) continue;
    const last = newer[newer.length - 1];
    out.set(String(key), { emails: newer.length, latest: { id: last.external_id, source: last.source, from: last.from || "", date: last.received_at } });
  }
  return out;
}

// For drafts already in hand (search results, a read record).
async function forDrafts(db, userId, drafts) {
  const list = (drafts || []).filter((d) => d && (d.is_draft === true || d.is_draft === "true") && threadOf(d));
  if (!list.length) return new Map();
  const rows = await threadRows(db, userId, [...new Set(list.map(threadOf))]);
  return behindOf(list, rows);
}

// For new mail: the person's unsent drafts on each email's thread that it
// came in after. thread id -> { draft_id, account, emails, latest }.
async function onThreads(db, userId, threads) {
  const wanted = [...new Set((threads || []).filter(Boolean).map(String))];
  if (!wanted.length) return new Map();
  const rows = await threadRows(db, userId, wanted);
  const drafts = rows.filter((r) => r.is_draft === "true" || r.is_draft === true);
  const behind = behindOf(drafts, rows);
  const out = new Map();
  for (const d of drafts) {
    const b = behind.get(String(d.draft_id || d.external_id));
    if (b && !out.has(d.threadId)) out.set(d.threadId, { draft_id: d.draft_id || d.external_id, account: d.account || null, ...b });
  }
  return out;
}

// An email opened from the middle of its thread: what was written on the thread
// after it, oldest first, with the files each carried. Asked what a customer
// had ordered, a task opened her first order and answered from it, never
// knowing that her second one, hours later on the same thread, replaced it.
const LATER = 20;
async function laterOnThread(db, userId, mail) {
  const thread = threadOf(mail), since = time(mail && (mail.received_at || mail.date));
  if (!thread || since == null || mail.is_draft === true || mail.is_draft === "true") return {};
  const { data, error } = await db.from("data_cache")
    .select("external_id, received_at, data->>from, data->>is_draft, data->labels, data->attachments")
    .eq("user_id", userId).eq("type", "email").eq("source", mail.source).eq("data->>threadId", thread)
    .gt("received_at", new Date(since).toISOString()).order("received_at", { ascending: true }).limit(200);
  if (error) throw new Error(error.message);
  const later = (data || []).filter((r) => r.external_id !== String(mail.id) && r.is_draft !== "true" && r.is_draft !== true).map((r) => {
    const files = (Array.isArray(r.attachments) ? r.attachments : []).filter((f) => f && f.filename && !f.inline).map((f) => f.filename);
    return { id: r.external_id, date: r.received_at, from: labelsOf(r).includes("SENT") ? "the person" : r.from || "", ...(files.length ? { files } : {}) };
  });
  if (!later.length) return {};
  // On a long thread the ones that brought files, then the newest, are kept.
  const kept = new Set(later.length <= LATER ? later : [...later.filter((r) => r.files).slice(-LATER / 2), ...later.slice(-LATER / 2)]);
  const list = later.filter((r) => kept.has(r));
  // How each begins, in its own words: "consider the attached as our order"
  // is what shows one replaces another. Pointed at by date and sender alone,
  // none was opened (0 of 8).
  const { data: bodies } = await db.from("data_cache").select("external_id, data->>body, data->file_texts")
    .eq("user_id", userId).eq("type", "email").eq("source", mail.source).in("external_id", list.map((r) => r.id)).limit(LATER);
  const said = new Map((bodies || []).map((r) => {
    // A sign-in code or reset link stays out, as in the email itself.
    const safe = require("./otp-guard").redactEmail({ from: later.find((l) => l.id === r.external_id)?.from, subject: mail.subject, body: r.body }, userId);
    return [r.external_id, opening(safe.body)];
  }));
  // A file of this email's sent again later, by the name it keeps: the newer
  // one's words come with it. Told only that it was there, the LLM still
  // answered from the old order nearly every time.
  const newer = {};
  for (const f of Array.isArray(mail.attachments) ? mail.attachments : []) {
    if (!f || !f.filename || f.inline) continue;
    for (const r of list) for (const name of r.files || []) if (sameFile(f.filename, name)) {
      const text = ((bodies || []).find((b) => b.external_id === r.id)?.file_texts || []).find((t) => t && t.name === name)?.text;
      newer[f.filename] = { newer_version: name, sent: r.date, from: r.from, email_id: r.id, ...(text ? { text: String(text).slice(0, 4000) } : {}) };
    }
  }
  return { ...(Object.keys(newer).length ? { files_replaced: newer } : {}), later_on_thread: { emails: later.length, list: list.map((r) => (said.get(r.id) ? { ...r, begins: said.get(r.id) } : r)),
    note: "Written on this thread after this email. Any that changes or replaces what it says is how things stand now: open that one (read_cached_record) and answer from it." } };
}
// "Order.xlsx" and "Order_V1.xlsx", "Order (2).xlsx" or "Order final.xlsx": one
// file, sent again. Dates in the name stay, since they tell two files apart.
const VERSION = /[\s_.-]*(?:\(\d{1,2}\)|\b(?:v|ver|version|rev|revision)[\s_.-]*\d{1,2}|(?<=[\s_.-])(?:revised|updated?|final|new|copy|corrected|amended))$/;
function sameFile(a, b) {
  const stem = (n) => {
    let t = String(n).toLowerCase().replace(/\.(\w{1,5})$/, "").replace(/_/g, " ").trim();
    for (let was = null; was !== t && t; ) { was = t; t = t.replace(VERSION, "").trim() || t; }
    return t;
  };
  const kind = (n) => (/\.(\w{1,5})$/.exec(String(n)) || [])[1]?.toLowerCase();
  return kind(a) === kind(b) && stem(a) === stem(b);
}
// The email it answers, copied under it, is not its own: Outlook heads that
// with a line or "From: ... Sent: ...".
function opening(body) {
  const own = String(body || "").replace(/\r/g, "").split(/^(?:_{10,}|\s*From: .+\n\s*(?:Sent|Date): )/m)[0];
  return require("./services/usi").ownWords(own).slice(0, 240);
}

// New mail under a waiting draft, for Pulse to look at within a minute rather
// than at its next hourly look. A reply came in under a draft the person was
// discussing, and nothing was said until they asked. Each person's mail is read on from where the last look ended, by
// when it reached Closedhand (created_at), so mail that synced late counts;
// the first look only marks where to start. The threads whose draft now
// answers an older email, or null.
const _mailFrom = new Map(); // userId -> created_at of the last email looked at
async function newUnderDraft(db, userId, now = new Date()) {
  const since = _mailFrom.get(userId);
  if (!since) { _mailFrom.set(userId, now.toISOString()); return null; }
  const { data, error } = await db.from("data_cache").select("created_at, data->>threadId, data->>is_draft, data->labels")
    .eq("user_id", userId).eq("type", "email").gt("created_at", since).order("created_at", { ascending: true }).limit(200);
  if (error) throw new Error(error.message);
  if (!data || !data.length) return null;
  _mailFrom.set(userId, data[data.length - 1].created_at);
  const threads = data.filter(inbound).map((r) => r.threadId).filter(Boolean);
  if (!threads.length) return null;
  const found = await onThreads(db, userId, threads);
  return found.size ? found : null;
}

// A reply draft goes to whoever is on the email it answers. People on the
// thread's other emails of the last two months who are not on it: a buyer's
// colleague wrote to the person alone, the reply went to her alone, and the
// three others who had asked for what it held were not thought of until the
// person did. {} when everyone is on it. own: the person's addresses.
const named = (list) => [...String(list || "").matchAll(/(?:"([^"]*)"\s*|([^<>,;"]*))<([^<>\s]+@[^<>\s]+)>|([^\s<>,;"]+@[^\s<>,;"]+)/g)].map((m) => ({ name: (m[1] || m[2] || "").trim().replace(/^\S+@\S+$/, ""), address: m[3] || m[4] }));
const LATELY_MS = 60 * 86400000, OTHERS = 12;
async function leftOff(db, userId, { messageId, draft, own = [] }) {
  if (!messageId) return {};
  const { data: found, error } = await db.from("data_cache").select("source, received_at, data->>threadId")
    .eq("user_id", userId).eq("type", "email").eq("external_id", String(messageId)).limit(1);
  if (error) throw new Error(error.message);
  const answered = found && found[0], at = answered && time(answered.received_at);
  if (!answered || !answered.threadId || at == null) return {};
  const { data, error: readError } = await db.from("data_cache").select("received_at, data->>from, data->>to, data->>cc, data->>is_draft, data->labels")
    .eq("user_id", userId).eq("type", "email").eq("source", answered.source).eq("data->>threadId", answered.threadId)
    .gt("received_at", new Date(at - LATELY_MS).toISOString()).order("received_at", { ascending: false }).limit(100);
  if (readError) throw new Error(readError.message);
  const { addresses } = require("./self-send");
  const mail = (data || []).filter((r) => r.is_draft !== "true" && r.is_draft !== true);
  const known = new Set([...own, ...mail.filter((r) => labelsOf(r).includes("SENT")).flatMap((r) => addresses(r.from)), ...addresses(draft.to), ...addresses(draft.cc)].map((a) => String(a).toLowerCase()));
  const off = new Map();
  for (const r of mail) for (const [field, how] of [["from", "wrote"], ["to", "was sent"], ["cc", "was copied on"]]) for (const { name, address } of named(r[field])) {
    const key = address.toLowerCase();
    if (known.has(key) || /no-?reply|do-?not-?reply|mailer-daemon/.test(key)) continue;
    if (!off.has(key)) off.set(key, { who: name ? `${name} <${address}>` : address, last: `${how} the email of ${String(r.received_at).slice(0, 10)}` });
    if (field === "from" && !off.get(key).wrote) off.get(key).wrote = `last wrote on ${String(r.received_at).slice(0, 10)}`;
  }
  if (!off.size) return {};
  return { also_on_thread: { people: [...off.values()].slice(0, OTHERS).map((x) => `${x.who} (${x.wrote || x.last})`),
    note: "On this thread's recent emails but not on this draft, as the email it answers went to fewer people. If what the draft says concerns them (something they asked for, or their side of the same matter), say in one line who is not on it and ask whether to copy them; otherwise say nothing about them. Never add them unasked." } };
}

// What the model is shown beside a draft its thread has moved on from.
function note(b) {
  const n = b.emails;
  return `${n} email${n === 1 ? " has" : "s have"} come in on this thread since the one this draft answers, the latest from ${b.latest.from || "someone"} (id ${b.latest.id}). Say so, and offer to move the draft to answer it: the draft update's reply_to_message_id does that, keeping its wording and files.`;
}

// The field as it rides on a draft in a tool result.
const field = (b) => (b ? { newer_on_thread: { emails: b.emails, latest: b.latest, note: note(b) } } : {});

module.exports = { forDrafts, onThreads, laterOnThread, leftOff, sameFile, newUnderDraft, behindOf, note, field };

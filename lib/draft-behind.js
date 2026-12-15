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

// What the model is shown beside a draft its thread has moved on from.
function note(b) {
  const n = b.emails;
  return `${n} email${n === 1 ? " has" : "s have"} come in on this thread since the one this draft answers, the latest from ${b.latest.from || "someone"} (id ${b.latest.id}). Say so, and offer to move the draft to answer it: the draft update's reply_to_message_id does that, keeping its wording and files.`;
}

// The field as it rides on a draft in a tool result.
const field = (b) => (b ? { newer_on_thread: { emails: b.emails, latest: b.latest, note: note(b) } } : {});

module.exports = { forDrafts, onThreads, newUnderDraft, behindOf, note, field };

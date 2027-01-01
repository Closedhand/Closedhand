// lib/services/wa-digest.js — one entry per chat per day, for WhatsApp and
// the Mac's Messages (lib/services/mac-sources.js) alike.
//
// The raw messages land in data_cache as they arrive and are keyword-searchable
// immediately; that side needs nothing from this file. This is the meaning
// layer, and it deliberately does NOT work per message: a ten-word chat message
// has no standalone meaning, and embedding each one would pay per-message model
// costs to index noise. The unit of a chat is a stretch of conversation, so
// once a day each chat that had activity gets ONE entry, its transcript, and
// ONE embedding covering everything said in it. No language model writes it.
//
// Rules:
//   - the last LOOKBACK_DAYS go first, picked by when their messages were
//     sent, with their files read. Older days (the history the phone sends
//     when it is linked) follow a few at a time while Closedhand is idle,
//     newest first, by their words alone: what was settled in a chat last
//     month was found only by a question that repeated its words
//   - a day is digested only once it is COMPLETE in the user's timezone
//   - runs are idempotent and resumable: a bucket is skipped if its vector
//     already exists, so downtime is caught up on the next pass
//
// Each chat app is a kind below, with its own source, index service and ids,
// so a day of WhatsApp and a day of Messages are never one entry.

const { STAMP } = require("../whatsapp-quote");

const KINDS = {
  whatsapp: { source: "whatsapp", prefix: "wa-day-", app: "WhatsApp" },
  imessage: { source: "imessage", prefix: "im-day-", app: "Messages" },
};

const LOOKBACK_DAYS = 5;        // how far back a pass looks for undigested days
const MAX_BUCKETS_PER_RUN = 100;
const OLDER_DAYS_PER_RUN = 10;  // older days filed in one go, while idle
const OLDER_EVERY_MS = 5 * 60 * 1000;
const MIN_BUCKET_CHARS = 120;   // below this a day is chit-chat; keyword covers it
const MIN_BUCKET_MSGS = 3;
const RUN_EVERY_MS = 60 * 60 * 1000;

let _running = false;
let _timer = null;

function dayInTz(iso, tz) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date(iso));
  } catch (_) {
    return String(iso).substring(0, 10);
  }
}

// Counted as busy (lib/idle.js) while it runs.
async function runWhatsAppDigest() {
  return require("../idle").during(digestAll);
}
async function digestAll() {
  if (_running) return;
  _running = true;
  try {
    const { supabase } = require("../../user-store");

    // Who has chat rows at all. Self-host is one user; on anything bigger
    // this stays a bounded read of recent rows, not a table scan. Recent by
    // when they were sent: the history saved when the phone was linked is
    // all saved that day, and picking by that had every old day digested,
    // and its files fetched, as if it were new.
    const cutoff = new Date(Date.now() - LOOKBACK_DAYS * 86400000).toISOString();
    const { data: rows, error } = await supabase
      .from("data_cache")
      .select("user_id, source, data")
      .in("source", Object.keys(KINDS))
      .eq("type", "message")
      .gte("received_at", cutoff)
      .limit(20000);
    if (error) return;

    const byUser = new Map();
    for (const r of rows || []) {
      const key = `${r.user_id}\n${r.source}`;
      if (!byUser.has(key)) byUser.set(key, { userId: r.user_id, kind: KINDS[r.source], msgs: [] });
      byUser.get(key).msgs.push(r.data || {});
    }

    // One person's digest failing leaves everyone else's to run. An account
    // deleted while its digest was under way is said once, as that.
    for (const { userId, kind, msgs } of byUser.values()) {
      try { await _digestForUser(supabase, userId, msgs, kind); }
      catch (e) {
        if (require("../account-gone").accountGone(e)) console.log("[wa-digest] the account was deleted; its digest stopped");
        else console.error(`[wa-digest] digest failed for ${String(userId).slice(0, 8)}: ${e.message}`);
      }
    }
  } catch (e) {
    console.error(`[wa-digest] pass failed: ${e.message}`);
  } finally {
    _running = false;
  }
}

// Older days not filed yet, newest first. One with too little in it is never
// filed, and one that fails is tried three times, so neither holds up the
// days behind it; and once none is left, nothing is looked at again until the
// number of older messages changes (more history from the phone).
const _tries = new Map();
const _allFiled = new Map(); // person and app -> older messages there were
async function fileOlder(supabase) {
  const cutoff = new Date(Date.now() - LOOKBACK_DAYS * 86400000).toISOString();
  const { data: people } = await supabase.from("profiles").select("id, timezone");
  for (const { id: userId, timezone } of people || []) for (const kind of Object.values(KINDS)) {
    const older = (columns, opts) => supabase.from("data_cache").select(columns, opts).eq("user_id", userId).eq("source", kind.source).eq("type", "message").lt("received_at", cutoff);
    const { count } = await older("id", { count: "exact", head: true });
    if (!count || _allFiled.get(userId + kind.source) === count) continue;
    const tz = timezone || require("../timezone").DEFAULT_TZ;
    const want = new Map(); // day's id -> its chat and the days its messages were sent
    let looked = 0;
    while (want.size < OLDER_DAYS_PER_RUN && looked < count) {
      const { data: rows, error } = await older("external_id, received_at, data->>chat, data->>date").order("received_at", { ascending: false }).order("external_id", { ascending: true }).range(looked, looked + 999);
      if (error || !rows?.length) break;
      looked += rows.length;
      const days = new Map();
      for (const r of rows) {
        if (!r.chat || !r.date) continue;
        const key = `${kind.prefix}${r.chat}-${dayInTz(r.date, tz)}`;
        if ((_tries.get(key) || 0) < 3) days.set(key, { chat: r.chat, at: Date.parse(r.date) });
      }
      const keys = [...days.keys()];
      for (let i = 0; i < keys.length; i += 200) {
        const { data: filed, error: readErr } = await supabase.from("data_vectors").select("external_id").eq("user_id", userId).eq("service", kind.source).in("external_id", keys.slice(i, i + 200));
        if (readErr) return;
        for (const f of filed || []) days.delete(f.external_id);
      }
      for (const [key, d] of days) if (want.size < OLDER_DAYS_PER_RUN) want.set(key, d);
    }
    if (!want.size) { _allFiled.set(userId + kind.source, count); continue; }
    const msgs = new Map();
    for (const { chat, at } of want.values()) {
      const near = (ms) => new Date(at + ms).toISOString();
      const { data } = await supabase.from("data_cache").select("external_id, data").eq("user_id", userId).eq("source", kind.source).eq("type", "message")
        .eq("data->>chat", chat).gt("received_at", near(-86400000)).lt("received_at", near(86400000)).limit(2000);
      for (const r of data || []) msgs.set(r.external_id, r.data || {});
    }
    const tried = await _digestForUser(supabase, userId, [...msgs.values()], kind, new Set(want.keys()));
    for (const key of want.keys()) _tries.set(key, tried.has(key) ? (_tries.get(key) || 0) + 1 : 3);
  }
}

// A chat stored under a number is named from what its rows know (migration
// 053), and the days written while it had no name are renamed and
// re-embedded, so recall finds "Dental Clinic" where it used to see digits.
// No model call: the text keeps its words, with the number replaced.
const RENAMES_PER_RUN = 40;
const NUMBERED = /^[\d+() -]*$/;

async function nameChats(supabase, userId) {
  const { data, error } = await supabase.rpc("name_whatsapp_chats", { match_user_id: userId });
  if (error) { console.error(`[wa-digest] naming chats failed: ${error.message}`); return new Map(); }
  return new Map((data || []).map((r) => [r.chat, r.name]));
}

async function renameDaySummaries(supabase, userId, names, embedDocument) {
  if (!names.size) return 0;
  const { data: rows, error } = await supabase.from("data_vectors")
    .select("id, content, source_metadata")
    .eq("user_id", userId).eq("service", "whatsapp").eq("item_type", "chat_day");
  if (error) { console.error(`[wa-digest] reading summaries failed: ${error.message}`); return 0; }
  let renamed = 0;
  for (const row of rows || []) {
    if (renamed >= RENAMES_PER_RUN) break;
    const meta = row.source_metadata || {};
    const name = names.get(meta.chat);
    if (!name || (meta.chat_name && !NUMBERED.test(meta.chat_name))) continue;
    const number = meta.chat_name || String(meta.chat).split("@")[0];
    const content = number ? String(row.content || "").split(number).join(name) : row.content;
    const embedding = await embedDocument(content).catch(() => null);
    if (!embedding) continue;
    const { error: writeErr } = await supabase.from("data_vectors").update({
      content, embedding: JSON.stringify(embedding),
      source_metadata: { ...meta, chat_name: name }, updated_at: new Date().toISOString(),
    }).eq("id", row.id);
    if (writeErr) { console.error(`[wa-digest] renaming a summary failed: ${writeErr.message}`); continue; }
    renamed++;
  }
  if (renamed) console.log(`[wa-digest] named ${renamed} chat-day summar${renamed === 1 ? "y" : "ies"} for ${userId}`);
  return renamed;
}

// only: just these days, by their words, without reading their files (fileOlder).
async function _digestForUser(supabase, userId, msgs, kind = KINDS.whatsapp, only = null) {
  // Only WhatsApp keeps chats under a number until their name is learned;
  // Messages names them from Contacts as they are kept.
  const names = kind === KINDS.whatsapp ? await nameChats(supabase, userId) : new Map();
  if (kind === KINDS.whatsapp) await renameDaySummaries(supabase, userId, names, require("./usi").embedDocument);
  const { data: profile } = await supabase
    .from("profiles").select("timezone").eq("id", userId).single();
  const tz = profile?.timezone || require("../timezone").DEFAULT_TZ;
  const today = dayInTz(new Date().toISOString(), tz);

  // Bucket by (chat, local day). Today's bucket is still being written to, so
  // it waits for tomorrow's pass.
  const buckets = new Map();
  for (const m of msgs) {
    if (!m.chat || !m.date || !m.text) continue;
    const day = dayInTz(m.date, tz);
    if (day >= today) continue;
    if (only && !only.has(`${kind.prefix}${m.chat}-${day}`)) continue;
    const key = `${m.chat}|${day}`;
    if (!buckets.has(key)) buckets.set(key, { chat: m.chat, chat_name: names.get(m.chat) || m.chat_name, day, items: [] });
    buckets.get(key).items.push(m);
  }
  if (buckets.size === 0) return new Set();

  // Skip buckets already digested. The external id is the idempotence key.
  const wanted = [...buckets.values()].map(b => `${kind.prefix}${b.chat}-${b.day}`);
  const { data: existing } = await supabase
    .from("data_vectors").select("external_id")
    .eq("user_id", userId).eq("service", kind.source)
    .in("external_id", wanted);
  const done = new Set((existing || []).map(e => e.external_id));

  // A day's files (photos, documents, voice notes) are read with it by the
  // index's one file step: the day names the messages it is made of (`rows`,
  // lib/services/usi.js indexItems). A day with files is gone over on every
  // pass while it is in the lookback, and indexed again only when its words
  // changed (its hash, lib/services/usi.js): a file read since, a large video
  // by the reader of large files, or one that could not be fetched before.
  const files = require("../item-files");
  const rowOf = (m) => ({ source: kind.source, external_id: m.id || m.external_id, data: m });
  const days = [];
  for (const b of buckets.values()) {
    if (days.length >= MAX_BUCKETS_PER_RUN) break;
    const extId = `${kind.prefix}${b.chat}-${b.day}`;
    if (done.has(extId) && (only || !b.items.some((m) => files.filesOf(rowOf(m)).length))) continue;

    b.items.sort((x, y) => String(x.date).localeCompare(String(y.date)));
    const totalChars = b.items.reduce((n, m) => n + (m.text || "").length, 0);

    // A day of "ok" and "on my way" is not a memory. The raw rows stay
    // keyword-searchable; there is just nothing here worth a fingerprint.
    if (b.items.length < MIN_BUCKET_MSGS && totalChars < MIN_BUCKET_CHARS) continue;

    // Every line the user's own: notes to self, which keep keyword search, or
    // their chat with Closedhand, whose replies carry its stamp. Each exchange
    // there is filed as it happens (lib/conversation.js), so only what no
    // exchange holds is filed from here: talk from before Closedhand was set
    // up again, or on another computer, has this copy alone.
    let said = b.items;
    const withClosedhand = said.every(m => m.sender === "me") && said.some(m => STAMP.test(m.text));
    if (!withClosedhand && said.every(m => m.sender === "me")) continue;
    if (withClosedhand) {
      const { data: had, error } = await supabase.from("data_vectors").select("content").eq("user_id", userId).eq("service", "conversation").eq("source_metadata->>date", b.day).limit(1000);
      if (error) continue;
      const bare = (t) => t.replace(STAMP, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
      const held = (had || []).map((v) => bare(v.content || "")).join(" ");
      said = said.filter((m) => !held.includes(bare(m.text).slice(0, 200)));
      if (said.length < MIN_BUCKET_MSGS && said.reduce((n, m) => n + m.text.length, 0) < MIN_BUCKET_CHARS) continue;
      b.chat_name = "Closedhand";
    }

    // The whole day, indexed in pieces like any other item (lib/services/
    // usi.js): no part of a long day is out of reach. A day not embedded is
    // not written, so the next pass simply retries it.
    const transcript = said.map(m => (withClosedhand
      ? (STAMP.test(m.text) ? `Closedhand: ${m.text.replace(STAMP, "")}` : `Person: ${m.text}`)
      : `${m.sender}: ${m.text}`)).join("\n");
    days.push({
      external_id: extId,
      text: `[${kind.app} ${b.chat_name || b.chat}, ${b.day}] ${transcript}`,
      rows: only ? [] : b.items.filter((m) => files.filesOf(rowOf(m)).length).map(rowOf),
      metadata: { chat: b.chat, chat_name: b.chat_name || null, date: b.day, message_count: b.items.length },
    });
  }
  const tried = new Set(days.map((d) => d.external_id));
  if (!days.length) return tried;
  const { indexed, gone } = await require("./usi").indexItems(userId, kind.source, "chat_day", days, { scoped: true, quiet: true });
  if (indexed > 0 && !gone) console.log(`[wa-digest] wrote ${indexed} chat day(s) for ${userId}`);
  return tried;
}

// Hourly, not at literal midnight: a pass only digests days that are complete
// in the user's timezone, so running often just means downtime is caught up
// quickly and every timezone gets its midnight within the hour.
function startWhatsAppDigest() {
  if (_timer) return;
  _timer = setInterval(() => runWhatsAppDigest().catch(() => {}), RUN_EVERY_MS);
  setTimeout(() => runWhatsAppDigest().catch(() => {}), 2 * 60 * 1000);
  const idle = require("../idle");
  setInterval(() => {
    if (_running || !idle.isIdle()) return;
    _running = true;
    idle.during(() => fileOlder(require("../../user-store").supabase))
      .catch((e) => console.error(`[wa-digest] older days: ${e.message}`)).finally(() => { _running = false; });
  }, OLDER_EVERY_MS).unref?.();
}

module.exports = { runWhatsAppDigest, startWhatsAppDigest, _test: { nameChats, renameDaySummaries, digestForUser: _digestForUser, fileOlder } };

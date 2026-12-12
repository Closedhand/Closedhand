// lib/services/mac-sources.js: the Mac's Messages, Contacts, Reminders and
// Notes, kept like every connection (AGENTS.md).
//
// The Mac app reads each while its switch is on in the Closedhand menu and
// macOS allows it (bridge-app/Sources/Bridges). Every item is saved whole on
// a cached row, found by its words at once, and indexed by meaning by the
// index's one entry (lib/services/usi.js indexItems): a contact, a reminder
// and a note each as one item, and messages by chat and day, as WhatsApp's
// are (lib/services/wa-digest.js). A message's files are listed on its row
// and fetched by data-access.js attachmentBytes, through messageFile below.
// What the Mac no longer has leaves the cache and the index.
//
// Each kind is a source of its own, with its own kind of row
// (imessage/message, mac_contacts/contact, mac_reminders/reminder,
// mac_notes/note), so nothing from the Mac is taken for a WhatsApp chat, a
// calendar or mail. Contacts are read first, so the numbers and addresses
// Messages shows are kept under the names the person gave them.

const fs = require("fs");
const { bridgeRequest } = require("./bridge-relay");
const { supabase } = require("../../user-store");
const { APP_NAMES } = require("../source-names");

// What the Mac says when a switch is off, macOS hasn't allowed it, or
// Messages isn't set up: that source is not read this time, nothing failed.
const OFF = /switched off in the Closedhand menu|hasn't allowed|can't .+ yet|isn't set up on this Mac/;

// Said in the log once each time it changes, not every pass.
const _said = new Map();
function say(userId, what, line) {
  const key = `${userId}:${what}`;
  if (_said.get(key) === line) return;
  _said.set(key, line);
  console.log(`[mac-sources] ${what}: ${line}`);
}

async function ask(userId, action, params = {}, timeoutMs = 90000) {
  let got;
  try { got = await bridgeRequest(userId, action, params, timeoutMs); }
  catch (e) { e.off = OFF.test(e.message); throw e; }
  if (got && !Array.isArray(got) && got.error) {
    const e = new Error(String(got.error));
    e.off = OFF.test(e.message);
    throw e;
  }
  return got;
}

// What a source keeps now, by external id.
async function kept(userId, source) {
  const out = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("data_cache").select("external_id, data")
      .eq("user_id", userId).eq("source", source).order("external_id").range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const r of data || []) out.set(r.external_id, r.data || {});
    if (!data || data.length < 1000) return out;
  }
}

// The items whose own fields differ from what is kept: only they are saved
// again, so a pass that finds nothing new writes nothing.
function changedOf(items, had) {
  const same = (item, data) => !!data && Object.keys(item).every((k) => JSON.stringify(item[k]) === JSON.stringify(data[k]));
  return items.filter((i) => !same(i, had.get(i.external_id)));
}

// What the Mac no longer has, out of the cache and the index (an item's
// further pieces go with its first, migration 085). Only ever after a whole
// list was read, so a read cut short deletes nothing.
async function dropGone(userId, source, service, items, had) {
  const live = new Set(items.map((i) => i.external_id));
  const gone = [...had.keys()].filter((id) => !live.has(id));
  for (let at = 0; at < gone.length; at += 200) {
    const ids = gone.slice(at, at + 200);
    const { error } = await supabase.from("data_cache").delete().eq("user_id", userId).eq("source", source).in("external_id", ids);
    if (error) throw new Error(error.message);
    const { error: vectors } = await supabase.from("data_vectors").delete().eq("user_id", userId).eq("service", service).in("external_id", ids);
    if (vectors) console.log(`[mac-sources] ${APP_NAMES[source]}: what was deleted stays in the index for now: ${vectors.message}`);
  }
  return gone.length;
}

// Indexed by the one entry; an item whose words haven't changed is passed
// over there by its hash, so every item can be handed over each pass.
async function index(userId, source, kind, items) {
  const list = items.filter((i) => String(i.text || "").trim()).map((i) => ({
    external_id: i.external_id,
    text: i.text,
    metadata: { source_name: APP_NAMES[source], title: i.title || "", ...(i.date ? { date: String(i.date).slice(0, 10) } : {}) },
  }));
  if (!list.length) return 0;
  const { indexed } = await require("./usi").indexItems(userId, source, kind, list, { scoped: true, quiet: true });
  return indexed || 0;
}

// ── Contacts ────────────────────────────────────────────────────────────────

function contactItem(c) {
  const labelled = (list, fallback) => (Array.isArray(list) ? list : [])
    .filter((x) => x && x.value).map((x) => ({ label: String(x.label || fallback), value: String(x.value) }));
  const emails = labelled(c.emails, "email");
  const phones = labelled(c.phones, "phone");
  const addresses = labelled(c.addresses, "address");
  const urls = (Array.isArray(c.urls) ? c.urls : []).map(String).filter(Boolean);
  const name = String(c.name || "");
  const work = [c.title, c.department, c.company].filter(Boolean).join(", ");
  const text = [
    name,
    c.nickname ? `Nickname: ${c.nickname}` : "",
    work,
    ...phones.map((p) => `${p.label}: ${p.value}`),
    ...emails.map((e) => `${e.label}: ${e.value}`),
    ...addresses.map((a) => `${a.label}: ${a.value.replace(/\n+/g, ", ")}`),
    c.birthday ? `Birthday: ${String(c.birthday).replace(/^--/, "")}` : "",
    ...urls,
  ].filter(Boolean).join("\n");
  const id = `mc-${c.id}`;
  return {
    external_id: id, id, title: name, text,
    given: String(c.given || ""), family: String(c.family || ""), nickname: String(c.nickname || ""),
    company: String(c.company || ""), department: String(c.department || ""), job_title: String(c.title || ""),
    emails, phones, addresses, birthday: String(c.birthday || ""), urls,
  };
}

async function syncContacts(userId) {
  const { upsertCacheItems } = require("./data-sync");
  const got = await ask(userId, "contacts.list");
  if (!Array.isArray(got)) throw new Error("the Mac gave no list of contacts");
  const items = got.filter((c) => c && c.id).map(contactItem);
  const had = await kept(userId, "mac_contacts");
  const changed = changedOf(items, had);
  await upsertCacheItems(userId, "mac_contacts", "contact", changed);
  const removed = await dropGone(userId, "mac_contacts", "mac_contacts", items, had);
  const indexed = await index(userId, "mac_contacts", "contact", items);
  return { saved: changed.length, removed, indexed };
}

// A phone number or an address, as Messages and Contacts can both be matched
// by: an address in small letters, a number by its last nine digits, which
// "+44 7700 900123" and "07700 900123" share.
function addressKey(handle) {
  const s = String(handle || "").trim().toLowerCase();
  if (s.includes("@")) return s;
  const digits = s.replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-9) : s;
}

// The names the person gave each number and address, from their contacts as
// kept, so names are known even while Contacts can't be read this pass.
async function namesOf(userId) {
  const names = new Map();
  for (const c of (await kept(userId, "mac_contacts")).values()) {
    if (!c.title) continue;
    for (const x of [...(c.phones || []), ...(c.emails || [])]) if (x && x.value) names.set(addressKey(x.value), c.title);
  }
  return names;
}

// ── Messages ────────────────────────────────────────────────────────────────

// Where reading Messages has got to: chat.db's number for the last message
// read (an internal fact, never shown).
const CURSOR = "_mac_messages_rowid";
const BATCH = 2000;
// A first read of years of messages goes on over the next passes.
const PASS_MS = 3 * 60 * 1000;

// One message as a row, in the shape every chat's messages share (as
// WhatsApp's, lib/platforms/whatsapp-linked.js ingestMessages): its chat (a
// person's chat by their number or address, so their iMessages and texts are
// one chat; a group by its own id), the chat's name, who wrote ("me" for the
// person), the words, when, and its files.
function messageItem(m, chats, names) {
  const chat = (chats && chats[m.chat]) || {};
  const group = !!chat.group;
  const handle = String(m.handle || "");
  const identifier = String(chat.identifier || handle || m.chat || "");
  const key = group ? String(m.chat || "") : identifier;
  if (!m.guid || !key) return null;
  const named = (h) => names.get(addressKey(h)) || h;
  const chatName = group ? (chat.name || (chat.people || []).map(named).join(", ") || "Group") : named(identifier);
  const files = (Array.isArray(m.files) ? m.files : []).filter((f) => f && f.key != null)
    .map((f) => ({ key: String(f.key), name: String(f.name || "file"), mime: String(f.mime || ""), size: Number(f.size) || 0 }));
  const text = [...files.map((f) => `[file: ${f.name}]`), String(m.text || "")].filter(Boolean).join(" ");
  if (!text) return null;
  const id = `im-${m.guid}`;
  return {
    external_id: id, id,
    chat: key, chat_name: chatName,
    sender: m.from_me ? "me" : named(handle || identifier),
    text,
    date: new Date(Number(m.date) || Date.now()).toISOString(),
    via: m.service === "SMS" ? "text" : m.service === "RCS" ? "RCS" : "iMessage",
    ...(files.length ? { files } : {}),
  };
}

async function syncMessages(userId) {
  const { upsertCacheItems } = require("./data-sync");
  const { data: fact } = await supabase.from("facts").select("value").eq("user_id", userId).eq("key", CURSOR).maybeSingle();
  let after = Number(fact?.value) || 0;
  const names = await namesOf(userId);
  const started = Date.now();
  let saved = 0, fresh = false;
  for (;;) {
    const got = await ask(userId, "messages.list", { after, limit: BATCH });
    // Past chat.db's newest: Messages was set up afresh, so from the start.
    if (after > 0 && Number(got.top) < after && !fresh) { after = 0; fresh = true; continue; }
    const items = (got.messages || []).map((m) => messageItem(m, got.chats, names)).filter(Boolean);
    await upsertCacheItems(userId, "imessage", "message", items);
    saved += items.length;
    const last = Math.max(after, Number(got.last) || 0);
    if (last !== after) {
      after = last;
      const { error } = await supabase.from("facts").upsert({ user_id: userId, key: CURSOR, value: String(after) }, { onConflict: "user_id,key" });
      if (error) throw new Error(`where reading got to wasn't kept: ${error.message}`);
    }
    if (!got.more || Date.now() - started > PASS_MS) break;
  }
  return { saved };
}

// A file that came with a message: whole, or a larger one in pieces to a
// file on disk, so any size is read (lib/item-files.js). { buffer, name } or
// { path, size, name }.
const PIECE = 20 * 1024 * 1024;
async function messageFile(userId, key, tempPath) {
  let first;
  try { first = await ask(userId, "messages.file", { id: String(key) }, 120000); }
  catch (e) { e.lasting = /no longer in Messages/.test(e.message); throw e; }
  if (!first.pieces) return { buffer: Buffer.from(first.base64 || "", "base64"), name: first.name };
  const dest = tempPath(first.name);
  try {
    const out = fs.openSync(dest, "w");
    try {
      for (let at = 0; at < first.size;) {
        const got = await ask(userId, "messages.file", { id: String(key), offset: at, length: PIECE }, 120000);
        const bytes = Buffer.from(got.base64 || "", "base64");
        if (!bytes.length) throw new Error("the Mac stopped handing it over partway");
        fs.writeSync(out, bytes);
        at += bytes.length;
      }
    } finally { fs.closeSync(out); }
    return { path: dest, size: first.size, name: first.name };
  } catch (e) {
    require("../download-file").removeTemp(dest);
    throw e;
  }
}

// ── Reminders ───────────────────────────────────────────────────────────────

function reminderItem(r) {
  const id = `mr-${r.id}`;
  const title = String(r.title || "");
  const text = [
    title,
    r.notes ? String(r.notes) : "",
    r.list ? `List: ${r.list}` : "",
    r.due ? `Due ${r.due}` : "",
    r.done ? `Done${r.done_at ? ` ${r.done_at}` : ""}` : "",
    r.url ? String(r.url) : "",
  ].filter(Boolean).join("\n");
  return {
    external_id: id, id, title, text,
    notes: String(r.notes || ""), list: String(r.list || ""), due: r.due || null,
    done: !!r.done, done_at: r.done_at || null, priority: Number(r.priority) || 0, url: r.url || null,
    created: r.created || null, modified: r.modified || null,
    date: r.modified || r.created || null,
  };
}

async function syncReminders(userId) {
  const { upsertCacheItems } = require("./data-sync");
  const got = await ask(userId, "reminders.list");
  if (!Array.isArray(got)) throw new Error("the Mac gave no list of reminders");
  const items = got.filter((r) => r && r.id).map(reminderItem);
  const had = await kept(userId, "mac_reminders");
  const changed = changedOf(items, had);
  await upsertCacheItems(userId, "mac_reminders", "reminder", changed);
  const removed = await dropGone(userId, "mac_reminders", "mac_reminders", items, had);
  const indexed = await index(userId, "mac_reminders", "reminder", items);
  return { saved: changed.length, removed, indexed };
}

// ── Notes ───────────────────────────────────────────────────────────────────

const NOTES_AT_ONCE = 10;
// Reading thousands of notes the first time goes on over the next passes.
const NOTES_PASS_MS = 4 * 60 * 1000;
// Asking Notes opens it, so while it is closed it is asked at most this
// often (and the Mac quits it again after), unless notes are still to read.
const NOTES_CLOSED_EVERY_MS = 6 * 60 * 60 * 1000;
const _notesOpened = new Map();
const _notesBehind = new Set();

// The Mac's own time of a note's last change (2026-12-10T14:03:22), read
// where Closedhand runs; null when it doesn't read as a time.
function noteDate(modified) {
  const t = new Date(String(modified || "")).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function noteItem(n, body) {
  const id = `mn-${n.id}`;
  return {
    external_id: id, id, title: String(n.name || ""), folder: String(n.folder || ""), modified: String(n.modified || ""),
    // Notes keeps a note as HTML, read by the one reader of HTML, which
    // keeps each link's address (AGENTS.md). A locked note has none to give.
    text: body == null ? "" : require("../file-reader").htmlText(String(body)),
    ...(body == null ? { locked: true } : {}),
    date: noteDate(n.modified),
  };
}

async function syncNotes(userId) {
  const { upsertCacheItems } = require("./data-sync");
  const open = _notesBehind.has(userId) || Date.now() - (_notesOpened.get(userId) || 0) > NOTES_CLOSED_EVERY_MS;
  const listed = await ask(userId, "notes.list", open ? {} : { only_if_open: true }, 150000);
  if (listed && listed.closed) return { note: "Notes is closed, so it is read when open or every six hours" };
  if (!Array.isArray(listed)) throw new Error("the Mac gave no list of notes");
  if (open) _notesOpened.set(userId, Date.now());
  const notes = [...new Map(listed.filter((n) => n && n.id).map((n) => [n.id, n])).values()];
  const had = await kept(userId, "mac_notes");
  // Only notes new or changed since they were kept are read whole.
  const fresh = notes.filter((n) => {
    const d = had.get(`mn-${n.id}`);
    return !d || d.modified !== String(n.modified || "") || d.folder !== String(n.folder || "") || d.title !== String(n.name || "");
  });
  const started = Date.now();
  const read = [];
  for (let at = 0; at < fresh.length && Date.now() - started < NOTES_PASS_MS; at += NOTES_AT_ONCE) {
    const batch = fresh.slice(at, at + NOTES_AT_ONCE);
    const got = await ask(userId, "notes.read", { ids: batch.map((n) => n.id) }, 150000);
    const bodies = new Map((Array.isArray(got) ? got : []).map((b) => [b.id, b.body]));
    for (const n of batch) read.push(noteItem(n, bodies.has(n.id) ? bodies.get(n.id) : null));
  }
  await upsertCacheItems(userId, "mac_notes", "note", read);
  const live = notes.map((n) => ({ external_id: `mn-${n.id}` }));
  const removed = await dropGone(userId, "mac_notes", "mac_notes", live, had);
  const now = new Map(had);
  for (const r of read) now.set(r.external_id, r);
  const indexed = await index(userId, "mac_notes", "note", live.map((l) => now.get(l.external_id)).filter(Boolean)
    .map((d) => ({ ...d, text: [d.title, d.folder ? `Folder: ${d.folder}` : "", d.text].filter(Boolean).join("\n") })));
  if (fresh.length > read.length) _notesBehind.add(userId); else _notesBehind.delete(userId);
  return { saved: read.length, removed, indexed, waiting: fresh.length - read.length };
}

// ── Each pass ───────────────────────────────────────────────────────────────

const KINDS = [["Contacts", syncContacts], ["Messages", syncMessages], ["Reminders", syncReminders], ["Notes", syncNotes]];
const _running = new Set();

// Every kind, or only those named (Messages is read more often than the rest:
// a text is news). Each kind's switch decides on the Mac; one that is off is
// passed over quietly and the rest go on.
async function syncMacSources(userId, { only = null } = {}) {
  const { data: bridge } = await supabase.from("user_bridges").select("status").eq("user_id", userId).maybeSingle();
  if (!bridge || bridge.status !== "connected") return;
  for (const [what, run] of KINDS) {
    if (only && !only.includes(what)) continue;
    const key = `${userId}:${what}`;
    if (_running.has(key)) continue;
    _running.add(key);
    try {
      const done = await run(userId);
      const bits = Object.entries(done).filter(([k, n]) => n && k !== "note").map(([k, n]) => `${n} ${k}`);
      say(userId, what, done.note || (bits.length ? bits.join(", ") : "read, nothing new"));
    } catch (e) {
      say(userId, what, e.off ? `not read: ${e.message}` : `failed: ${e.message}`);
    } finally {
      _running.delete(key);
    }
  }
}

module.exports = { syncMacSources, messageFile, _test: { contactItem, messageItem, reminderItem, noteItem, addressKey, changedOf } };

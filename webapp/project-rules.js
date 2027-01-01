// What holds for a project however it is changed, from a chat or from the
// dashboard (lib/projects.js, webapp/projects.js). Vendored byte-identical in
// lib/ and webapp/ (scripts/check-vendored-identical.js).
//
// A project's mark is one emoji, and it marks the project in every chat app:
// a message starting with it, or replying to a message that does, belongs to
// that project. Chat apps and keyboards send the same emoji in several
// spellings (with or without the colour selector, with a skin tone), so marks
// are compared by a key with those taken out.

const crypto = require("crypto");
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function isMark(g) {
  const s = String(g || "");
  return /\p{Extended_Pictographic}/u.test(s) || /^\p{Regional_Indicator}{2}$/u.test(s) || /⃣/.test(s);
}

// The same emoji however it was typed.
function markKey(g) {
  return String(g || "").replace(/[︎️\u{1F3FB}-\u{1F3FF}]/gu, "");
}

function firstGrapheme(text) {
  for (const { segment } of segmenter.segment(String(text || "").trimStart())) return segment;
  return "";
}

// The emoji a message starts with, or null.
function firstMark(text) {
  const g = firstGrapheme(text);
  return isMark(g) ? g : null;
}

// One emoji and nothing else: a message that asks how a project stands, or
// what a mark typed into a form becomes.
function onlyMark(text) {
  const t = String(text || "").trim();
  const g = firstGrapheme(t);
  return isMark(g) && g === t ? g : null;
}

// Chat apps hand a reply over with the message it answers in front
// ("[Replying to: "..."]", "[replying to Closedhand's message: "..."]").
const REPLY = /^\s*\[replying to[^"\]]*"([\s\S]*?)"\]\s*/i;
function splitReply(text) {
  const s = String(text || "");
  const m = s.match(REPLY);
  return m ? { quoted: m[1], rest: s.slice(m[0].length) } : { quoted: null, rest: s };
}

// One emoji marks one project at a time; an archived one keeps its emoji
// until another project takes it.
function takenBy(rows, emoji, exceptId = null) {
  const key = markKey(emoji);
  return rows.find((p) => p.status === "active" && p.id !== exceptId && p.emoji && markKey(p.emoji) === key) || null;
}

// A project's context: what the person gave it to work from. Files sent or
// added (attachment ids), notes in their own words, links, and items from
// their connected apps (an email, an event, a message), kept by id so the
// original is read when needed. Notes and links are taken as typed; a file or
// an app item is only ever made here from a stored record, never from what a
// form sent.
const MAX_CONTEXT = 100;
const clip = (x, n) => String(x == null ? "" : x).replace(/\s+/g, " ").trim().slice(0, n);
const newId = (kind) => `${kind}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// A note's title says what it is. Given none, its first sentence stands in,
// cut at a whole word: the start of the text cut mid-word was no title.
function firstSentence(body) {
  const line = clip(String(body).split("\n")[0], 400);
  const sentence = (/^.*?[.!?](?=\s|$)/.exec(line) || [line])[0];
  if (sentence.length <= 80) return sentence.replace(/[.!?]$/, "");
  return sentence.slice(0, 80).replace(/\s+\S*$/, "") + "\u2026";
}

function note(title, text) {
  const body = String(text || "").trim().slice(0, 20000);
  if (!body) return null;
  return { kind: "note", id: newId("note"), title: clip(title, 120) || firstSentence(body), text: body };
}

function link(url, title = "") {
  const u = String(url || "").trim();
  if (!/^https?:\/\/\S+$/i.test(u)) return null;
  return { kind: "link", id: newId("link"), title: clip(title, 120), url: u.slice(0, 600) };
}

function file(id, name) {
  if (!/^att_[\w-]{1,80}$/.test(String(id || ""))) return null;
  return { kind: "file", id: String(id), title: clip(name, 160) || "file" };
}

// A synced record (a data_cache row) as a context item.
function synced(row) {
  if (!row || !row.source || !row.external_id) return null;
  const d = row.data || {};
  const kind = String(row.type || "item");
  const title = kind === "email" ? d.subject || "(no subject)"
    : kind === "event" ? d.summary || "Event"
    : kind === "message" ? `${d.chat_name || "Chat"}: ${d.text || ""}`
    : d.title || d.subject || d.summary || d.name || "Item";
  // A sender as people say it: the name, without the address when there is one.
  const from = String((kind === "email" ? d.from : kind === "message" ? d.sender : "") || "").replace(/^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/, "$1");
  const at = [kind === "event" ? d.start : null, d.date, row.received_at].find((v) => v && !isNaN(new Date(v).getTime()));
  const web = /^https:\/\/\S+$/.test(String(d.webLink || "")) ? d.webLink : null;
  return { kind, id: `${row.source}:${row.external_id}`, source: row.source, ref: String(row.external_id), title: clip(title, 160), ...(from ? { from: clip(from, 120) } : {}), ...(at ? { at: new Date(at).toISOString() } : {}), ...(web ? { web } : {}) };
}

// Notes and links as a form or a chat gave them: [{ kind: "note", title,
// text }, { kind: "link", url, title }] or bare addresses.
function typed(list) {
  return (Array.isArray(list) ? list : []).map((x) => {
    if (typeof x === "string") return link(x);
    if (x && x.kind === "note") return note(x.title, x.text);
    if (x && (x.kind === "link" || x.url)) return link(x.url, x.title);
    return null;
  }).filter(Boolean);
}

function withContext(have, add) {
  const out = [...(have || [])];
  for (const item of add || []) {
    if (!item || out.some((x) => x.id === item.id || (item.url && x.url === item.url))) continue;
    out.push(item);
  }
  return out.slice(-MAX_CONTEXT);
}

// Two projects that turned out to be one: the second's record and context
// join the first.
function merged(into, from) {
  const a = into.state || {}, b = from.state || {};
  const list = (k) => [...new Set([...(a[k] || []), ...(b[k] || [])])];
  const people = [...(a.people || [])];
  for (const x of b.people || []) if (!people.some((y) => y.name === x.name)) people.push(x);
  return {
    about: into.about || from.about || "",
    instructions: [into.instructions, from.instructions].filter(Boolean).join("\n").slice(0, 4000),
    state: { people, facts: list("facts"), open: list("open"), decisions: list("decisions") },
    context: withContext(into.context, from.context),
  };
}

// Their conversations become one: the merged one's first, then the kept
// one's, so the latest exchange stays last. Done before the merged project
// goes, since its conversation goes with it.
async function mergeConversations(db, userId, intoId, fromId) {
  const { data, error } = await db.from("conversation_threads").select("id, project_id, messages").eq("user_id", userId).in("project_id", [intoId, fromId]);
  if (error) throw new Error("Could not merge their conversations.");
  const into = (data || []).find((t) => t.project_id === intoId), from = (data || []).find((t) => t.project_id === fromId);
  if (!from) return;
  const done = into
    ? await db.from("conversation_threads").update({ messages: [...(from.messages || []), ...(into.messages || [])] }).eq("id", into.id).eq("user_id", userId)
    : await db.from("conversation_threads").update({ project_id: intoId }).eq("id", from.id).eq("user_id", userId);
  if (done.error) throw new Error("Could not merge their conversations.");
}

// A routine's name as people read it: "weekly-flight-check" is "Weekly flight check".
const routineName = (n) => { const t = String(n || "").replace(/[-_]+/g, " ").trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

// A project's routines still to run (a one-off that has run is done with),
// oldest first.
async function liveRoutines(db, userId, projectId) {
  const { data, error } = await db.from("automations").select("id, name, status").eq("user_id", userId).eq("project_id", projectId).order("created_at", { ascending: true });
  if (error) throw new Error("Could not read the project's routines.");
  return (data || []).filter((r) => r.status !== "done" && r.status !== "expired");
}

// What deleting a project takes and what stays, in the one set of words its
// card, its page and chat all use, naming only what it has. Its routines would
// carry on running without it, so they are named, and go with it only when the
// person says so (withRoutines). done: the same, said once it has happened.
function deleteWords(p, { files = 0, routines = [], withRoutines = false, done = false } = {}) {
  const names = routines.map((r) => routineName(r.name));
  const and = (xs) => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
  const theirs = names.length === 1 ? `its routine ${names[0]}` : `its ${names.length} routines, ${and(names)}`;
  const going = withRoutines && names.length ? `its conversation, its Context Notes and ${theirs}` : "its conversation and its Context Notes";
  let stays = files ? "Its files and Pinned Facts stay" : "Pinned Facts stay";
  if (names.length && !withRoutines) stays += `, and ${theirs}${names.length === 1 ? " keeps" : ", keep"} running`;
  return `${done ? "Deleted" : "Delete"} ${p.emoji} ${p.name}, ${going}${done ? "." : "?"} ${stays}.`;
}

// Deleting a project removes it and what hangs on it (its goal and its
// conversation go with the row, and the Context Notes and kept turns made from
// that conversation go here, so Chat recalls nothing of it), then leaves its
// name alone, as declined, for a month: Closedhand makes a project of
// something that comes up again, and must not make one the person deleted
// straight back (lib/projects.js). Files and Pinned Facts stay: they are worth
// having without the project. Its routines stay and run on their own, unless
// the person asked for them to go too (withRoutines).
async function deleteProject(db, userId, id, { withRoutines = false } = {}) {
  const { data: p } = await db.from("projects").select("name").eq("user_id", userId).eq("id", id).single();
  // Before the project: deleting it lets go of which routines were its.
  if (withRoutines) {
    let ids;
    try { ids = (await liveRoutines(db, userId, id)).map((r) => r.id); } catch (e) { return { error: e }; }
    if (ids.length) {
      const gone = await db.from("automations").delete().eq("user_id", userId).in("id", ids);
      if (gone.error) return { error: gone.error };
    }
  }
  // Its conversation goes whole: the thread goes with the row; the Context
  // Notes summarising it and the turns kept word for word once condensed
  // (lib/conversation.js) go here, as nothing marks them as the project's once
  // it has gone, and Chat would still recall them and find them in Search Chat.
  const { data: threads } = await db.from("conversation_threads").select("id").eq("user_id", userId).eq("project_id", id);
  const chats = (threads || []).map((t) => String(t.id));
  const { error } = await db.from("projects").delete().eq("user_id", userId).eq("id", id);
  if (error) return { error };
  await forgetConversations(db, userId, chats);
  if (p?.name) {
    // Deleted either way; only the reminder not to make it again is lost.
    const kept = await db.from("projects").insert({ user_id: userId, name: p.name, status: "declined", last_touched: new Date().toISOString() });
    if (kept.error) console.error("[projects] deleted name not kept:", kept.error.message);
  }
  return {};
}

// The turns kept word for word from these conversations and the Context Notes
// made from them, which nothing else ties to a conversation once it has gone.
async function forgetConversations(db, userId, chats) {
  if (!chats.length) return;
  const gone = await db.from("data_cache").delete().eq("user_id", userId).eq("source", "conversation").in("data->>chat", chats);
  if (gone.error) console.error("[projects] kept turns not deleted:", gone.error.message);
  const notes = await db.from("data_vectors").delete().eq("user_id", userId).eq("item_type", "conversation_summary").in("source_metadata->>thread_id", chats);
  if (notes.error) console.error("[projects] Context Notes not deleted:", notes.error.message);
  const filed = await db.from("data_vectors").delete().eq("user_id", userId).eq("service", "conversation").in("source_metadata->>thread_id", chats);
  if (filed.error) console.error("[projects] filed exchanges not deleted:", filed.error.message);
}

// Deleting a project's conversation, from the web chat's list: its messages,
// the turns kept from it and its Context Notes go, as when the project is
// deleted, and the project stays with its page, files and notes. Closedhand
// works from the project's record, not its messages, and the next message
// about the project starts a new conversation (lib/projects.js
// enterConversation).
async function deleteConversation(db, userId, projectId) {
  const { data: threads, error: readErr } = await db.from("conversation_threads").select("id").eq("user_id", userId).eq("project_id", projectId);
  if (readErr) return { error: readErr };
  const chats = (threads || []).map((t) => String(t.id));
  if (!chats.length) return {};
  const { error } = await db.from("conversation_threads").delete().eq("user_id", userId).eq("project_id", projectId);
  if (error) return { error };
  await forgetConversations(db, userId, chats);
  return {};
}

// Every exchange is filed for recall as it happens (lib/conversation.js
// indexExchanges): a person's message and the reply that followed it, from a
// list of turns. The folded note, busy lines and tool turns are not
// exchanges. Its id comes from its chat and its words, so filing it again
// never files it twice, and a chat's messages deleted from the web chat
// (webapp/projects.js) find the exchanges they were part of.
function turnText(m) {
  const c = m && m.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((b) => (b && b.type === "text" ? b.text : "")).join(" ").trim();
  return "";
}
const HANDED_ON = /^\[Handed to a background task/;
function exchangesOf(turns) {
  const out = [];
  const list = (turns || []).filter((m) => m && !m.earlier && !m.busy && (m.role === "user" || m.role === "assistant") && !HANDED_ON.test(turnText(m)));
  // An answer a background task sent later keeps what it answers (asked,
  // lib/task-delivery.js): by then other messages can stand between them.
  for (const m of list) if (m.role === "assistant" && m.asked && turnText(m)) out.push({ asked: m.asked, answered: turnText(m), at: m.ts || null });
  for (let i = 0; i < list.length - 1; i++) {
    if (list[i].role !== "user" || list[i + 1].role !== "assistant" || list[i + 1].asked) continue;
    const asked = turnText(list[i]), answered = turnText(list[i + 1]);
    if (!asked || !answered || asked.startsWith("[System:")) continue;
    out.push({ asked, answered, at: list[i].ts || list[i + 1].ts || null });
    i++;
  }
  return out;
}
function exchangeId(threadId, x) {
  const chat = threadId || "no-thread";
  return `conv-ex-${chat}-${crypto.createHash("sha256").update(`${chat}\n${x.asked}\n${x.answered}`).digest("hex").slice(0, 24)}`;
}
// The synced copy of the same words in their WhatsApp chat with Closedhand
// goes too, with the day filed from it: search read them there still. Matched
// by letters and digits, since WhatsApp marks bold its own way and a reply
// there opens with Closedhand's stamp, and only near when it was said, or one
// "yes" deleted took every "yes".
async function forgetWhatsAppCopy(db, userId, turns) {
  const bare = (t) => String(t || "").replace(/^✊ \*[^*\n]{1,60}:\*/, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const gone = turns.map((m) => ({ words: bare(turnText(m)), at: Date.parse(m.ts || "") })).filter((g) => g.words);
  if (!gone.length) return {};
  // A long reply goes out in parts, each a message of its own.
  const same = (r) => { const words = bare(r.data?.text); const at = Date.parse(r.data?.date || ""); return words && gone.some((g) => (g.at ? Math.abs(at - g.at) < 15 * 60000 : words.length >= 20) && (words === g.words || (words.length >= 20 && g.words.includes(words)))); };
  const { data: links, error } = await db.from("chat_links").select("platform_user_id").eq("user_id", userId).eq("platform", "whatsapp_linked");
  if (error) return { error };
  for (const { platform_user_id: chat } of links || []) {
    const { data: rows, error: readError } = await db.from("data_cache").select("id, data").eq("user_id", userId).eq("source", "whatsapp").eq("data->>chat", String(chat)).order("received_at", { ascending: false }).limit(5000);
    if (readError) return { error: readError };
    const hits = (rows || []).filter(same);
    if (!hits.length) continue;
    const { error: rowError } = await db.from("data_cache").delete().eq("user_id", userId).in("id", hits.map((r) => r.id));
    if (rowError) return { error: rowError };
    const days = new Set(hits.flatMap((r) => [-1, 0, 1].map((d) => new Date(Date.parse(r.data.date) + d * 86400000).toISOString().slice(0, 10))));
    const { error: dayError } = await db.from("data_vectors").delete().eq("user_id", userId).eq("service", "whatsapp").eq("source_metadata->>chat", String(chat)).in("source_metadata->>date", [...days]);
    if (dayError) return { error: dayError };
  }
  return {};
}
// Messages deleted from a chat: each exchange they were part of leaves
// recall with them (its pieces go with its first row, migration 085).
async function forgetExchanges(db, userId, threadId, before, after) {
  const keyOf = (m) => `${m?.ts || ""}|${turnText(m)}`;
  const left = new Set((after || []).map(keyOf));
  const copies = await forgetWhatsAppCopy(db, userId, (before || []).filter((m) => m && !left.has(keyOf(m))));
  if (copies.error) return copies;
  const kept = new Set(exchangesOf(after).map((x) => exchangeId(threadId, x)));
  const gone = [...new Set(exchangesOf(before).map((x) => exchangeId(threadId, x)))].filter((id) => !kept.has(id));
  if (!gone.length) return { forgotten: 0 };
  const { error } = await db.from("data_vectors").delete().eq("user_id", userId).eq("service", "conversation").in("external_id", gone);
  return error ? { error } : { forgotten: gone.length };
}

module.exports = { isMark, markKey, firstMark, onlyMark, splitReply, takenBy, note, link, file, synced, typed, withContext, merged, mergeConversations, deleteProject, deleteWords, liveRoutines, routineName, deleteConversation, turnText, exchangesOf, exchangeId, forgetExchanges, MAX_CONTEXT };

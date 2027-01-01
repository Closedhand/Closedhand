// lib/kept-tools.js: the on-demand tools each conversation has loaded, in the
// order it loaded them, kept for its later turns and kept with its thread.
//
// The tool list sits right after the system prompt in what the provider
// reads, so a list that changes makes it read the whole conversation again at
// full price. The list was kept in memory only: after a restart every tool the
// conversation had been using was looked up again in the middle of a reply,
// and each one made the provider read the whole conversation again (on one
// person's 780-message chat, three times in the first half hour after a
// restart, about 118,000 tokens each). Kept with the thread, the list a
// conversation had is the list it has after a restart.
// Room for every tool of several connected servers: a list cut short comes
// back different after a restart, and the provider reads it all again.
const MAX_KEPT = 300;
// Kept for good, the list only grew: on one person's main chat 40 of its 61
// tools had not been used for a week, about 24,000 tokens on every call of
// every reply and every step of a task carried on from it. A tool not used
// for a week goes, but only on a reply whose cache has lapsed anyway: over an
// hour since the conversation last replied, with nothing keeping it ready
// (lib/keep-ready.js), so the change costs no extra full-price read. The
// last reply's time is kept at most ten minutes stale, hence 70 minutes.
// Three days: a main chat kept 62 tools, some 35,000 tokens on every call,
// and one not needed for three days is looked up again in one step.
const IDLE_DAYS = 3;
const LAPSED_MS = 70 * 60 * 1000;
const STALE_MS = 10 * 60 * 1000;
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
// "user:thread" -> { set, saved: "a,b,c", used: name -> day, at: last reply ms, savedAt, read: Promise }
const _kept = new Map();
let _warned = false;
const keyOf = (userId, threadId) => `${userId}:${threadId || "main"}`;
const base = () => require("./db").supabase;

function entry(userId, threadId) {
  const key = keyOf(userId, threadId);
  if (!_kept.has(key)) _kept.set(key, { set: new Set(), saved: "", used: new Map(), at: null, savedAt: null, read: null });
  return _kept.get(key);
}

// The set itself, as the reply uses it.
function get(userId, threadId) {
  return entry(userId, threadId).set;
}

// Read back what the thread kept, once a process. Never fails a reply: a
// thread with nothing kept, or a database without the column yet, starts empty.
function ready(userId, threadId, db = base()) {
  const e = entry(userId, threadId);
  if (e.read) return e.read;
  e.read = (async () => {
    if (!threadId) return;
    try {
      const read = (cols) => db.from("conversation_threads").select(cols).eq("id", threadId).eq("user_id", userId).maybeSingle();
      // A database without kept_tools_seen yet (migration 097) still gives the list.
      let { data, error } = await read("kept_tools, kept_tools_seen");
      if (error) ({ data, error } = await read("kept_tools"));
      if (error) throw new Error(error.message);
      const names = Array.isArray(data?.kept_tools) ? data.kept_tools.filter((n) => typeof n === "string" && n) : [];
      // What this process loaded already goes after what was kept, in order.
      const now = [...e.set];
      e.set.clear();
      for (const n of [...names, ...now]) e.set.add(n);
      e.saved = names.join(",");
      const seen = data?.kept_tools_seen || {};
      for (const n of names) if (/^\d{4}-\d{2}-\d{2}$/.test(seen.used?.[n] || "") && !e.used.has(n)) e.used.set(n, seen.used[n]);
      const at = Date.parse(seen.at || "");
      if (at && !e.at) e.at = e.savedAt = at;
    } catch (err) {
      if (!_warned) { _warned = true; console.warn(`[kept-tools] could not read a thread's kept tools: ${err.message}`); }
    }
  })();
  return e.read;
}

// The tools a reply, or a task carried on from it, used: each kept one
// counts as used today.
function used(userId, threadId, names, now = Date.now()) {
  const e = entry(userId, threadId);
  for (const n of names || []) if (e.set.has(n)) e.used.set(n, dayOf(now));
}

// Before a reply's first call: the tools not used for a week go, when the
// cache has lapsed anyway (warm: something keeps it ready). A list never
// read back from a reply of this code has no last reply time and stays.
function prune(userId, threadId, { now = Date.now(), warm = false } = {}) {
  const e = entry(userId, threadId);
  if (warm || !e.at || now - e.at < LAPSED_MS) return [];
  const since = dayOf(now - IDLE_DAYS * 24 * 60 * 60 * 1000);
  const idle = [...e.set].filter((n) => e.used.has(n) && e.used.get(n) < since);
  for (const n of idle) { e.set.delete(n); e.used.delete(n); }
  return idle;
}

// Written back after a reply: the list when it changed, and the reply's time
// when the kept one is ten minutes old. A tool with no day yet counts from
// today, so one kept before this code had a week from it.
async function save(userId, threadId, db = base(), now = Date.now()) {
  if (!threadId) return false;
  const e = entry(userId, threadId);
  const names = [...e.set].slice(-MAX_KEPT);
  for (const n of names) if (!e.used.has(n)) e.used.set(n, dayOf(now));
  e.at = now;
  const list = names.join(",");
  if (list === e.saved && e.savedAt && now - e.savedAt < STALE_MS) return false;
  const seen = { at: new Date(now).toISOString(), used: Object.fromEntries(names.map((n) => [n, e.used.get(n)])) };
  let { error } = await db.from("conversation_threads").update({ kept_tools: names, kept_tools_seen: seen }).eq("id", threadId).eq("user_id", userId);
  // A database without kept_tools_seen yet (migration 097) still keeps the list.
  if (error && /kept_tools_seen/.test(error.message || "")) {
    if (list === e.saved) return false;
    const plain = await db.from("conversation_threads").update({ kept_tools: names }).eq("id", threadId).eq("user_id", userId);
    error = plain.error;
  }
  if (error) {
    if (!_warned) { _warned = true; console.warn(`[kept-tools] could not keep a thread's tools: ${error.message}`); }
    return false;
  }
  e.saved = list;
  e.savedAt = now;
  return true;
}

module.exports = { get, ready, save, used, prune, MAX_KEPT, IDLE_DAYS, LAPSED_MS, _reset: () => { _kept.clear(); _warned = false; } };

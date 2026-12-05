// lib/elsewhere.js: what was said in the person's other conversations with
// Closedhand in the last half hour, for a turn in this one.
//
// The main chat and each project keep a conversation of their own, but the
// person reads them as one chat in one app. A follow-up was posted to a
// helpdesk from the main chat with a wrong line in it; asked minutes later, in
// a project's conversation, "should I follow up correcting", the reply had
// never seen that message and said to leave it.

const WINDOW_MS = 30 * 60 * 1000;
const MAX = 8;
const CHARS = 700;

async function line(userId, currentThreadId, { db = null, now = Date.now(), tz = null } = {}) {
  if (!userId) return "";
  db = db || require("../user-store").supabase;
  const { data, error } = await db.from("conversation_threads").select("id, title, project_id, messages")
    .eq("user_id", userId).gt("updated_at", new Date(now - WINDOW_MS).toISOString()).limit(10);
  if (error) throw new Error(error.message);
  const items = [];
  for (const t of data || []) {
    if (!t || t.id === currentThreadId) continue;
    const where = t.project_id ? `in the project ${String(t.title || "").trim()}`.trim() : "in the main chat";
    for (const m of Array.isArray(t.messages) ? t.messages : []) {
      const at = Date.parse((m && m.ts) || "");
      if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string" || !Number.isFinite(at) || at < now - WINDOW_MS) continue;
      const text = m.content.replace(/\s+/g, " ").trim();
      if (!text || text.startsWith("/")) continue;
      items.push({ at, where, who: m.role === "user" ? "They" : "You", text: text.length > CHARS ? text.slice(0, CHARS) + " [...]" : text });
    }
  }
  if (!items.length) return "";
  items.sort((a, b) => a.at - b.at);
  const time = (at) => { try { return new Date(at).toLocaleTimeString("en-GB", { timeZone: tz || undefined, hour: "2-digit", minute: "2-digit" }); } catch { return new Date(at).toISOString().slice(11, 16); } };
  return "ELSEWHERE IN YOUR CHAT WITH THEM, THE LAST HALF HOUR (another of your conversations with them, in the same app; what they say now may be about it):\n"
    + items.slice(-MAX).map((i) => `- ${time(i.at)} ${i.where}. ${i.who}: ${i.text}`).join("\n");
}

module.exports = { line, WINDOW_MS };

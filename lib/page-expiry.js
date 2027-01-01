// lib/page-expiry.js: a page leaves the Pages list for Archived a week after
// it was last used (opened, downloaded, read or sent; webapp/server.js), and
// stays there until the person deletes it. Only a page that lays out a chat
// answer's table again (copy_of_answer, lib/chat-tables.js) is deleted, three
// months after it is archived: the answer itself stays in the chat. A page made
// to be kept (a plan, a document they asked for, an answer too long for the
// chat) is the only one of its kind, so nothing but the person deletes it.

const ARCHIVED_AFTER_MS = 7 * 86400000;
const KEPT_ARCHIVED_MS = 90 * 86400000;
const EVERY_MS = 6 * 3600000;

async function deleteOldPages(db = require("./db").supabase, now = Date.now()) {
  const before = new Date(now - ARCHIVED_AFTER_MS - KEPT_ARCHIVED_MS).toISOString();
  const { data, error } = await db.from("reports").delete().eq("copy_of_answer", true).lt("last_opened_at", before).select("id, user_id, content");
  if (error) throw error;
  // The pictures and other pieces each page held go with it (lib/page-media.js).
  const media = require("./page-media");
  const keys = (data || []).flatMap((p) => media.namedParts(p.content).map((name) => media.partKey(p.user_id, p.id, name)));
  for (let i = 0; i < keys.length; i += 100) await db.storage.from("attachments").remove(keys.slice(i, i + 100)).catch(() => {});
  if (data?.length) console.log(`[pages] deleted ${data.length} copies of chat answers archived over three months ago`);
  return data?.length || 0;
}

function start() {
  const run = () => deleteOldPages().catch((e) => console.error("[pages] old pages not deleted:", e.message));
  setTimeout(run, 5 * 60 * 1000).unref?.();
  setInterval(run, EVERY_MS).unref?.();
}

module.exports = { deleteOldPages, start, ARCHIVED_AFTER_MS, KEPT_ARCHIVED_MS };

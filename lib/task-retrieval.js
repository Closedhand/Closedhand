// fromMailbox(userId, source, id): an email not in the synced copy, read from
// its mailbox (data-access.js readFromMailbox), so an id a live search gave
// opens like any other.
async function readCachedRecord(db, userId, input, { fromMailbox = null } = {}) {
  const { data, error } = await db.from("data_cache").select("external_id,source,data,synced_at")
    .eq("user_id", userId).eq("external_id", input.id).eq("source", input.source).limit(2);
  if (error) return { error: "Could not read the saved source: " + error.message };
  let row = data?.[0];
  if (!row && fromMailbox && /^(gmail|outlook)(_|$)/.test(String(input.source || ""))) {
    const mail = await fromMailbox(userId, input.source, input.id).catch(() => null);
    if (mail) row = { external_id: input.id, source: mail.source || input.source, data: mail, synced_at: null };
  }
  // Said as it is: nothing found under that id and source. "No longer saved"
  // sent a job after a draft it had just made, which was never saved here.
  if (!row) return { error: `Nothing is saved with id ${input.id} in ${input.source}${/^(gmail|outlook)(_|$)/.test(String(input.source || "")) && fromMailbox ? ", and no connected mailbox holds it" : ""}. Use an id and source exactly as search_cache gave them; something made or changed just now may not be saved yet, and a draft's tool result says what the draft holds.` };
  const safe = require("./otp-guard").redactEmail(row.data, userId);
  const text = JSON.stringify(safe, null, 2);
  const offset = Math.min(text.length, Math.max(0, Math.floor(Number(input.offset) || 0)));
  const limit = Math.min(16000, Math.max(500, Math.floor(Number(input.limit) || 8000)));
  const end = Math.min(text.length, offset + limit);
  const notRead = filesNotRead(row);
  // A draft whose thread has moved on since the email it answers says so.
  const behind = row.data && row.data.is_draft
    ? (await require("./draft-behind").forDrafts(db, userId, [{ ...row.data, source: row.source }]).catch(() => new Map())).get(String(row.data.draft_id || row.data.id))
    : null;
  return { id: row.external_id, source: row.source, ...(row.synced_at ? { synced_at: row.synced_at } : { read_from: "the mailbox" }),
    ...require("./draft-behind").field(behind),
    content: text.slice(offset, end), offset, total_characters: text.length,
    next_offset: end < text.length ? end : null, complete: offset === 0 && end === text.length,
    ...(notRead.length ? { files_not_read: notRead, files_note: FILES_NOTE } : {}) };
}

// The files a record lists that it holds no reading of (lib/item-files.js
// file_texts): one not read yet, one that failed. Asked about an email whose
// list was in a picture, the LLM said it was "in an image I can't read"
// without opening it, though fetch_attachment would have shown it.
const FILES_NOTE = "These files are not read into this record. Open each with fetch_attachment, using these values, before saying what it holds or that it can't be read.";
function filesNotRead(row) {
  const d = row.data || {};
  const kept = Array.isArray(d.file_texts) ? d.file_texts : [];
  // A chat message's one file is opened as "file" (fetch_attachment).
  const single = !Array.isArray(d.files) && !Array.isArray(d.attachments) && !!d.file;
  return require("./item-files").filesOf(row)
    .filter((f) => !kept.some((k) => k && k.key === f.key && k.text != null))
    .map((f) => ({ source: row.source, message_id: String(d.id || row.external_id), attachment_id: single ? "file" : f.key, filename: f.name }));
}

module.exports = { readCachedRecord, filesNotRead };

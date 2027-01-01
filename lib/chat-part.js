// Part of a message in the web chat the person asks about: words they
// selected, a table, what was drawn with a reply (the weather, places, a
// route: lib/visuals.js), or a picture, film, sound or file. It goes in front
// of their message as a message replied to does, saying which part, and the
// thing itself goes with it: a picture is shown to the LLM, and any other
// file is named by the id it is opened with. A part of a page goes the same
// way (lib/page-highlight.js).
const { lined, flat } = require("./page-highlight");
const MAX_PICTURE = 15 * 1024 * 1024;

// What each part is called in front of the message it is of.
const CALLED = {
  words: "part of", table: "the table in", code: "the code in",
  weather: "the weather in", air: "the air quality in", places: "the places in", route: "the route in", departures: "the departures in",
  lines: "the line status in", events: "the calendar events in", flights: "the flights in", bookings: "the bookings in",
  picture: "the picture in", film: "the film in", sound: "the recording in", file: "the file in",
};
// A file that is not shown is named by its id, kept with the message, so a
// later question opens it too.
const front = (sent, id = null) => `[replying to ${CALLED[sent.kind] || CALLED.words} ${sent.who === "me" ? "your own message" : "Closedhand's message"}${id ? ` (attachment_id ${id}, read with view_attachment)` : ""}: "${lined(sent.text, CALLED[sent.kind] && sent.kind !== "words").replace(/"\]/g, '" ]')}"]`;

async function rowOf(userId, id, db) {
  if (typeof id !== "string" || !/^[\w-]{1,80}$/.test(id)) return null;
  const { data } = await db.from("attachments").select("attachment_id, file_name, media_type, storage_path, size_bytes").eq("user_id", userId).eq("attachment_id", id).limit(1);
  return (data && data[0]) || null;
}

// What the web chat sent as asked about: { front, files, where }, or null.
// files are pictures to show with the message, already kept (keptAs) so no
// second copy is made; where.within is how the message begins, which finds it
// once it has left the conversation (lib/reply-context.js).
async function taken(userId, sent, { supabase } = {}) {
  if (!sent || typeof sent !== "object" || !lined(sent.text)) return null;
  const db = supabase || require("../user-store").supabase;
  const row = sent.id ? await rowOf(userId, sent.id, db).catch(() => null) : null;
  const files = [];
  if (row && /^image\/(?!svg)/.test(row.media_type || "") && Number(row.size_bytes || 0) <= MAX_PICTURE) {
    const { data, error } = await db.storage.from("attachments").download(row.storage_path);
    if (!error && data) files.push({ name: row.file_name || "picture", type: row.media_type, data: Buffer.from(await data.arrayBuffer()).toString("base64"), keptAs: row.attachment_id });
  }
  return { front: front(sent, row && !files.length ? row.attachment_id : null), files, where: { within: flat(sent.within, 400) } };
}

module.exports = { taken, front, CALLED };

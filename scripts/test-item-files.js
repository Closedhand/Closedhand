// The files that come with anything connected are read by one step, for
// every source, current and future (lib/item-files.js): an email's
// attachments, an event's Drive files, a chat's photos, documents and voice
// notes, a connected app's own files. Invented data only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const files = require("../lib/item-files");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("every source's files are seen in one shape, of any size, a small picture marked to be measured", () => {
  const mail = { source: "gmail", external_id: "m1", data: { id: "m1", attachments: [
    { filename: "Invoice INV-2291.pdf", mimeType: "application/pdf", size: 52000, attachmentId: "a1" },
    { filename: "logo.png", mimeType: "image/png", size: 4000, attachmentId: "a2" },
    { filename: "huge.zip", size: 40 * 1024 * 1024, attachmentId: "a3" }] } };
  assert.deepEqual(files.filesOf(mail).map((f) => [f.key, f.name, !!f.small]), [["a1", "Invoice INV-2291.pdf", false], ["a2", "logo.png", true], ["a3", "huge.zip", false]],
    "a small picture in a person's mail is fetched, and its pixels say whether it is a logo");
  const shop = { source: "gmail", external_id: "m3", data: { labels: ["CATEGORY_UPDATES"], attachments: [{ filename: "logo.png", size: 4000, attachmentId: "s1" }] } };
  assert.equal(files.filesOf(shop).length, 0, "in bulk mail a small picture is not fetched at all");
  const event = { source: "gcal", external_id: "e1", data: { attachments: [{ name: "Agenda.pdf", url: "https://drive.example/file/1", fileId: "f9" }] } };
  assert.deepEqual(files.filesOf(event).map((f) => [f.key, f.name]), [["f9", "Agenda.pdf"]], "a Drive file by its file id");
  const chat = { source: "whatsapp", external_id: "wa-77", data: { id: "wa-77", file: { name: "voice note.ogg", kind: "audio", mime: "audio/ogg", size: 9000 } } };
  assert.deepEqual(files.filesOf(chat).map((f) => [f.key, f.kind]), [["wa-77", "audio"]], "a chat message's one file, by the message");
  // The shape any later source uses.
  const later = { source: "connected:notes", external_id: "n1", data: { files: [{ key: "doc-3", name: "Plan.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 30000 }] } };
  assert.deepEqual(files.filesOf(later).map((f) => f.key), ["doc-3"]);
  assert.deepEqual(files.filesOf({ data: { body: "no files" } }), []);
  // A picture set into bulk mail's body is decoration; one attached, or in
  // the person's own mail, is read.
  const banner = (labels, inline) => ({ source: "gmail", external_id: "m2", data: { labels, attachments: [{ filename: "hero.jpg", size: 90000, attachmentId: "b1", inline }] } });
  assert.equal(files.filesOf(banner(["INBOX", "CATEGORY_PROMOTIONS"], true)).length, 0);
  assert.equal(files.filesOf(banner(["INBOX", "CATEGORY_PROMOTIONS"], false)).length, 1);
  assert.equal(files.filesOf(banner(["INBOX", "CATEGORY_PERSONAL"], true)).length, 1);
});

test("a file is read once; one that could not be fetched is tried again, less often, then once a month", () => {
  const now = Date.parse("2026-11-02T12:00:00Z");
  const row = (kept) => ({ source: "gmail", external_id: "m1", data: { attachments: [{ filename: "a.pdf", size: 1000, attachmentId: "a1" }], file_texts: kept } });
  assert.equal(files.unread(row(undefined), now).length, 1, "never read");
  assert.equal(files.unread(row([{ key: "a1", name: "a.pdf", text: "" }]), now).length, 0, "read, and had no words");
  assert.equal(files.unread(row([{ key: "a1", name: "a.pdf", text: null, tries: 1, tried: "2026-11-02T11:00:00Z" }]), now).length, 0, "too soon to try again");
  assert.equal(files.unread(row([{ key: "a1", name: "a.pdf", text: null, tries: 1, tried: "2026-11-02T04:00:00Z" }]), now).length, 1, "due again");
  assert.equal(files.unread(row([{ key: "a1", name: "a.pdf", text: null, tries: 2, tried: "2026-11-02T04:00:00Z" }]), now).length, 0, "the second retry waits twice as long");
  assert.equal(files.unread(row([{ key: "a1", name: "a.pdf", text: null, tries: files.MAX_TRIES, tried: "2026-10-20T00:00:00Z" }]), now).length, 0, "after five tries, not before the month is up");
  assert.equal(files.unread(row([{ key: "a1", name: "a.pdf", text: null, tries: files.MAX_TRIES, tried: "2026-09-20T00:00:00Z" }]), now).length, 1, "and then again");
  assert.equal(files.unread(row([{ key: "a1", name: "a.pdf", text: null, unreadable: true }]), now).length, 0, "a source with no way to fetch it");
  assert.deepEqual(files.textsOf({ file_texts: [{ key: "a1", name: "a.pdf", text: "Total due £35.50" }, { key: "a2", name: "b.pdf", text: null }] }), [{ name: "a.pdf", text: "Total due £35.50" }]);
});

test("a picture described before its colours were checked is read once more, only if what was kept of it names a colour", () => {
  const now = Date.parse("2026-11-06T12:00:00Z");
  const row = (name, kept) => ({ source: "gmail", external_id: "m3", data: { attachments: [{ filename: name, size: 300000, attachmentId: "p1" }], file_texts: [{ key: "p1", name, media: [], ...kept }] } });
  assert.equal(files.unread(row("paddle.jpg", { text: "A green paddle on a blue background." }), now).length, 1, "named a colour before the check");
  assert.equal(files.unread(row("paddle.jpg", { text: "A green paddle on a white background.", read_by: "colours-1" }), now).length, 0, "described since");
  assert.equal(files.unread(row("paddle.jpg", { text: "A paddle leaning on a wall." }), now).length, 0, "no colour said, nothing to change");
  assert.equal(files.unread(row("notes.pdf", { text: "Paint the shed blue." }), now).length, 0, "a document's own words are never touched");
  assert.match(read("lib/item-files.js"), /\.\.\.\(PICTURE\.test\(f\.name\) \|\| PICTURE_MIME\.test\(f\.mime\) \? \{ read_by: PICTURE_READER \} : voiceNote\(f\) \? \{ read_by: VOICE_READER \} : \{\}\) \};/, "what is read now is marked");
});

test("every connection goes through the one step, at the index's one entry", () => {
  const usi = read("lib/services/usi.js");
  assert.match(usi, /async function indexItems\(userId, service, itemType, items, opts = \{\}\) \{\n  if \(!items\?\.length\) return \{ indexed: 0 \};\n  await withRowFiles\(userId, items\);/, "any connection's items");
  assert.doesNotMatch(usi, /readFor\(userId, (rows|dedupedEmails|dedupedEvents)/, "no connection reads its files its own way");
  assert.equal((usi.match(/        rows: \[e\],/g) || []).length, 2, "an email and an event name their own row");
  assert.match(usi, /const fHead = \(`File: \$\{String\(file\.name\)\.slice\(0, 60\)\}\\n` \+ head\)\.slice\(0, 290\);/, "each piece of a file headed by its name and what it came with");
  assert.match(usi, /update\(item\.text \+ \(files\.length \? JSON\.stringify\(files\) : ""\)\)/, "a file read later indexes its item again");
  const wa = read("lib/services/wa-digest.js");
  assert.match(wa, /rows: only \? \[\] : b\.items\.filter\(\(m\) => files\.filesOf\(rowOf\(m\)\)\.length\)\.map\(rowOf\),/, "a chat's day names its messages");
  assert.match(read("lib/services/usi-connector.js"), /\.\.\.\(files \? \{ rows: \[\{ source, external_id: id \}\] \} : \{\}\)/, "a connected app's record names its first passage");
  assert.match(read("lib/mail-attachments.js"), /await files\.readFor\(userId, \[row\]\);/, "the scanners read the same text");
  assert.match(read("lib/services/usi-connector.js"), /if \(require\("\.\.\/item-files"\)\.whenRead\(file\) === "idle"\) \{ files\.push\(file\); parts\.push\(`\[file: \$\{file\.name\}\]`\); \}/, "a connected app's recordings wait like everyone's");
  assert.doesNotMatch(read("lib/services/usi-connector.js"), /exceeds 200,000 characters/, "a long record is indexed whole");
  // Fetching is the attachment tool's own, by source; reading is one reader.
  const access = read("lib/services/data-access.js");
  assert.match(access, /async function attachmentBytes\(userId, params\) \{/);
  assert.match(access, /const got = await attachmentBytes\(userId, params\);/, "the tool and the index fetch alike");
  const itemFiles = read("lib/item-files.js");
  assert.match(itemFiles, /const said = await require\("\.\/voice"\)\.transcribeAudio\(input, \{ userId, here: true \}\)/, "indexing writes voice notes out on this computer");
  assert.match(itemFiles, /const text = \(await require\("\.\/services\/usi"\)\.extractAttachmentText\(bytes, file\.name, \{ maxChars: Infinity \}\)\) \|\| "";/, "whole");
  // Google and Microsoft hand back a file's bytes whole.
  for (const f of ["lib/services/google.js", "lib/services/microsoft.js"]) {
    assert.match(read(f), /resolve\(\{ raw: bytes, _binary: true \}\)/, f);
    assert.doesNotMatch(read(f), /raw: text\.substring\(0, 10000\)/, f);
  }
  const fts = read("migrations/086_fts_item_files.sql");
  assert.match(fts, /CASE WHEN jsonb_typeof\(d->'file_texts'\) = 'array' THEN d->'file_texts'/, "the word search reads every item's files");
  assert.match(fts, /1000000\),/, "and can never make saving an item fail");
  assert.doesNotMatch(read("lib/platforms/whatsapp-linked.js"), /INGEST_TEXT_CAP/, "a long WhatsApp message is kept whole");
});

// The file step with its fetching, reading and database stood in. `db` holds
// data_cache rows by "source/external_id".
function standIns({ fetch, extract = async (b) => b.toString(), voice, hear, canHear = async () => true, describe = async () => null, embedder = "pipeline", embedPicture = async () => [0.123456, -0.5, 0, 0] }) {
  const stub = (rel, exports) => { const id = require.resolve(path.join("..", "lib", rel)); require.cache[id] = { id, filename: id, loaded: true, exports }; };
  const db = new Map();
  const writes = [];
  // Closedhand idle or busy, as the test says; one hearing at a time.
  const quiet = { now: true, hearing: 0, most: 0 };
  let turn = Promise.resolve();
  stub("idle", { during: (fn) => fn(), touch() {}, isIdle: () => quiet.now, LOOK_MS: 5,
    oneAtATime: (fn) => { const run = turn.then(async () => { quiet.hearing++; quiet.most = Math.max(quiet.most, quiet.hearing); try { return await fn(); } finally { quiet.hearing--; } }); turn = run.catch(() => {}); return run; } });
  stub("video", { hearMedia: hear || (async () => ({})), canHear, clock: (t) => Math.floor(t / 60) + ":" + String(Math.round(t % 60)).padStart(2, "0") });
  stub("../user-store", { UserStore: { load: async () => ({}) } });
  stub("storage", { swapToCloudStore: () => {} });
  stub("services/data-access", { attachmentBytes: fetch });
  stub("services/usi", { extractAttachmentText: extract, describeHere: describe });
  // Never the real models: EmbeddingGemma 2 only where a test says so.
  stub("local-models", { embedderSpec: () => ({ runner: embedder }), localEmbedMedia: embedPicture });
  if (voice) stub("voice", { transcribeAudio: voice });
  const query = () => {
    const q = { where: {}, eq: (k, v) => { q.where[k] = v; return q; }, select: () => q,
      update: (v) => { q.set = v; return q; },
      maybeSingle: () => q,
      then: (r) => {
        const key = `${q.where.source}/${q.where.external_id}`;
        if (q.set) { writes.push(q.set); db.set(key, q.set.data); return r({ error: null }); }
        return r({ data: db.has(key) ? { data: db.get(key) } : null, error: null });
      } };
    return q;
  };
  stub("db", { supabase: { from: () => query() } });
  return { db, writes, quiet };
}
const settle = async (until) => { for (let i = 0; i < 300 && !until(); i++) await new Promise((r) => setTimeout(r, 10)); };

test("two readers of one item at once (a sync running long, the sweep after it) fetch its files once", async () => {
  let fetches = 0;
  const { db, writes } = standIns({ fetch: async () => { fetches++; await new Promise((r) => setTimeout(r, 30)); return { buffer: Buffer.from("Total due £35.50"), filename: "INV-2291.pdf" }; } });
  const row = (id = "m-1") => ({ source: "gmail", external_id: id, data: { id, attachments: [{ filename: "INV-2291.pdf", size: 50000, attachmentId: "a0" }] } });
  db.set("gmail/m-1", row().data);
  const [a, b] = [row(), row()];
  await Promise.all([files.readFor("u-1", [a]), files.readFor("u-1", [b])]);
  assert.equal(fetches, 1, "the second waits for the first");
  assert.equal(writes.length, 1);
  assert.equal(b.data.file_texts[0].text, "Total due £35.50", "and gets what it read");
  await files.readFor("u-1", [row()]);
  assert.equal(fetches, 1, "a later reader of the same item finds it read");
  db.set("gmail/m-2", row("m-2").data);
  await files.readFor("u-1", [row("m-2")]);
  assert.equal(fetches, 2, "and another item is not held back");
});

test("a large file is read from disk by a reader of its own, after the rest, and its copy removed", async () => {
  const dl = require("../lib/download-file");
  const fetched = [];
  let onDisk = null;
  const { db } = standIns({
    fetch: async (userId, p) => {
      fetched.push(p.attachment_id);
      if (p.attachment_id !== "big") return { buffer: Buffer.from("Agenda: budget first"), filename: p.filename };
      onDisk = dl.tempPath(p.filename);
      fs.writeFileSync(onDisk, "Chapter 12. The lease runs to 2031.");
      return { path: onDisk, size: 400 * 1024 * 1024, filename: p.filename };
    },
  });
  const row = { source: "gmail", external_id: "m-9", data: { id: "m-9", attachments: [
    { filename: "Scanned lease.pdf", size: 400 * 1024 * 1024, attachmentId: "big" },
    { filename: "Agenda.txt", size: 2000, attachmentId: "small" }] } };
  db.set("gmail/m-9", JSON.parse(JSON.stringify(row.data)));
  await files.readFor("u-1", [row]);
  assert.deepEqual(row.data.file_texts.map((t) => t.key), ["small"], "the small one is read at once, the large one waits");
  for (let i = 0; i < 100 && (db.get("gmail/m-9").file_texts || []).length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  const kept = db.get("gmail/m-9").file_texts;
  assert.deepEqual(kept.map((t) => [t.key, t.text]), [["small", "Agenda: budget first"], ["big", "Chapter 12. The lease runs to 2031."]], "read, and what was read before kept");
  assert.deepEqual(fetched, ["small", "big"]);
  assert.equal(fs.existsSync(onDisk), false, "its copy on disk is removed");
  assert.equal(files.unread({ source: "gmail", external_id: "m-9", data: db.get("gmail/m-9") }).length, 0);
});

test("a large video waits, unfetched and keeping its tries, while nothing here can hear it", async () => {
  let fetches = 0;
  const { db } = standIns({ fetch: async () => { fetches++; return { buffer: Buffer.from("x") }; }, canHear: async () => false });
  const row = { source: "gcal", external_id: "e-4", data: { attachments: [{ title: "Ceremony full.mp4", mimeType: "video/mp4", fileId: "f-77" }] } };
  db.set("gcal/e-4", JSON.parse(JSON.stringify(row.data)));
  await files.readFor("u-1", [row]);
  for (let i = 0; i < 100 && !(db.get("gcal/e-4").file_texts || []).length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetches, 0, "a 600 MB download for nothing, every retry");
  assert.deepEqual(db.get("gcal/e-4").file_texts.map((t) => [t.key, t.text, t.tries]), [["f-77", null, 0]]);
});

test("a recording the voice note reader cannot open (an MP3) is heard as File Search hears it; a file on disk too", async () => {
  const heard = [];
  standIns({
    fetch: async () => ({}),
    voice: async () => { throw new Error("This kind of voice note can't be written out on this computer yet. Type the message instead."); },
    hear: async (a) => { heard.push([a.name, a.video, a.file ? "disk" : "bytes"]); return { said: { lines: [{ start: 0, text: "Welcome to the show." }] } }; },
  });
  const said = "What's said:\n[0:00] Welcome to the show.";
  assert.equal(await files.readBytes(Buffer.from("ID3 not really"), { name: "Episode 4.mp3", mime: "audio/mpeg" }, "u-1"), said, "with its times, as File Search writes it");
  const dl = require("../lib/download-file");
  const onDisk = dl.tempPath("Ceremony.mov");
  fs.writeFileSync(onDisk, Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypqt  "), Buffer.alloc(32)]));
  assert.equal(await files.readBytes({ path: onDisk }, { name: "Ceremony.mov", mime: "" }, "u-1"), said, "known to be a video by its own bytes");
  dl.removeTemp(onDisk);
  assert.deepEqual(heard, [["Episode 4.mp3", false, "bytes"], ["Ceremony.mov", true, "disk"]]);
});

test("a video from a connection gets what File Search's do: what's said with its times, and six moments on screen described by the VLM with their words", async () => {
  const asked = [], described = [];
  standIns({
    fetch: async () => ({}),
    hear: async (a) => { asked.push([a.name, a.video, a.frames]); return { said: { lines: [{ start: 0, text: "Welcome, everyone." }, { start: 75, text: "Cut the ribbon." }] }, frames: [{ time: 12, jpeg: Buffer.from("frame one") }, { time: 80, jpeg: Buffer.from("frame two") }] }; },
    describe: async (images, opts) => { described.push([Buffer.from(images[0].base64, "base64").toString(), opts.background]); return described.length === 1 ? "A stage with a red ribbon across it." : "People clapping beside a cut ribbon."; },
  });
  const reader = require("../lib/file-reader");
  const realOcr = reader.ocrImage;
  reader.ocrImage = async (jpeg) => (String(jpeg) === "frame one" ? "GRAND OPENING" : null);
  try {
    assert.equal(await files.readBytes(Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypqt  "), Buffer.alloc(32)]), { name: "Opening.mov", mime: "video/quicktime" }, "u-1"),
      "What's said:\n[0:00] Welcome, everyone.\n[1:15] Cut the ribbon.\n\nWhat's on screen:\n[0:12] (on screen) A stage with a red ribbon across it.\nWords on screen: GRAND OPENING\n[1:20] (on screen) People clapping beside a cut ribbon.");
  } finally { reader.ocrImage = realOcr; }
  assert.deepEqual(asked, [["Opening.mov", true, 6]], "six frames, as File Search takes");
  assert.deepEqual(described, [["frame one", true], ["frame two", true]], "each described in the background");
});

// A JPEG's first bytes, so the one reader knows it for a picture.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60 * 1024, 1)]);

// A PNG's first bytes, enough to say its size in pixels.
const png = (w, h) => { const b = Buffer.alloc(4096, 7); Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(b, 0); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };

test("a small picture is read only when its pixels make it more than a logo: a strip holding a list is read, a signature logo is not", async () => {
  const read = [];
  standIns({ fetch: async () => ({}), extract: async (b) => { read.push(b.readUInt32BE(16)); return "Caps x4, Tote bag x1"; } });
  assert.equal(await files.readBytes(png(1152, 67), { name: "image001.png", mime: "image/png", size: 17384, small: true }, "u-1"), "Caps x4, Tote bag x1");
  assert.equal(await files.readBytes(png(397, 49), { name: "image002.png", mime: "image/png", size: 17387, small: true }, "u-1"), "", "a logo, kept as read with nothing in it");
  assert.equal(await files.readBytes(png(300, 120), { name: "photo.png", mime: "image/png", size: 90000 }, "u-1"), "Caps x4, Tote bag x1", "a picture that is not small in bytes is read as before");
  assert.deepEqual(read, [1152, 300]);
  assert.equal(files.DECORATION_PX, 400);
});

test("a record says which of its files hold no reading, with the call that opens each", () => {
  const { filesNotRead } = require("../lib/task-retrieval");
  const row = { source: "gmail_work", external_id: "x-1", data: { id: "msg-1", attachments: [
    { filename: "image001.png", mimeType: "image/png", size: 17384, attachmentId: "att-list", inline: true },
    { filename: "image002.png", mimeType: "image/png", size: 2995, attachmentId: "att-logo", inline: true },
    { filename: "Order.pdf", mimeType: "application/pdf", size: 31400, attachmentId: "att-pdf" }],
    file_texts: [{ key: "att-logo", name: "image002.png", text: "" }, { key: "att-pdf", name: "Order.pdf", text: "Order 4471" }] } };
  assert.deepEqual(filesNotRead(row), [{ source: "gmail_work", message_id: "msg-1", attachment_id: "att-list", filename: "image001.png" }],
    "a logo read as nothing and a read PDF are not listed; the picture never read is");
  const chat = { source: "whatsapp", external_id: "wa-9", data: { id: "wa-9", file: { name: "photo.jpg", mime: "image/jpeg", size: 200000 } } };
  assert.deepEqual(filesNotRead(chat), [{ source: "whatsapp", message_id: "wa-9", attachment_id: "file", filename: "photo.jpg" }], "a chat message's file opens as \"file\"");
  assert.match(read("lib/task-retrieval.js"), /files_not_read: notRead, files_note: FILES_NOTE/);
});

test("a picture from a connection keeps a vector of what it shows, as File Search's do; a voice note keeps its words; without EmbeddingGemma 2 no vector is kept", async () => {
  const embedded = [];
  standIns({ fetch: async () => ({}), extract: async () => "LARKSPUR BAKERY. A bakery front on a narrow street.", embedder: "eg2",
    embedPicture: async (kind, bytes) => { embedded.push([kind, bytes.length]); return [0.123456, -0.5, 0, 0]; },
    voice: async () => "call me back" });
  const media = [];
  assert.equal(await files.readBytes(JPEG, { name: "Shopfront.jpg", mime: "image/jpeg" }, "u-1", media), "LARKSPUR BAKERY. A bakery front on a narrow street.");
  assert.deepEqual(media, [{ modality: "image", vector: [0.123456, -0.5, 0, 0], label: "(picture) LARKSPUR BAKERY. A bakery front on a narrow street." }]);
  assert.deepEqual(embedded, [["image", JPEG.length]]);
  const note = [];
  assert.equal(await files.readBytes(Buffer.from("OggS voice"), { name: "voice.ogg", mime: "audio/ogg" }, "u-1", note), "call me back");
  assert.deepEqual(note, [], "a voice note keeps its words only");
  standIns({ fetch: async () => ({}), extract: async () => "LARKSPUR BAKERY", embedPicture: async () => { throw new Error("not this embedder"); } });
  const none = [];
  await files.readBytes(JPEG, { name: "Shopfront.jpg", mime: "image/jpeg" }, "u-1", none);
  assert.deepEqual(none, [], "only EmbeddingGemma 2 embeds a picture");
});

test("a video from a connection keeps its frames and its stretches of sound as vectors, labelled as File Search labels them", async () => {
  const asked = [];
  standIns({ fetch: async () => ({}), embedder: "eg2",
    hear: async (a) => { asked.push(a.vectors); return { said: { lines: [{ start: 0, text: "Welcome, everyone." }, { start: 75, text: "Cut the ribbon." }] },
      frames: [{ time: 12, jpeg: Buffer.from("frame one"), vector: [0.1, 0.2] }], sound: [{ start: 0, end: 30, vector: [0.3] }, { start: 60, end: 90, vector: [0.4] }] }; },
    describe: async () => "A stage with a red ribbon across it." });
  const reader = require("../lib/file-reader");
  const realOcr = reader.ocrImage;
  reader.ocrImage = async () => null;
  const media = [];
  try { await files.readBytes(Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypqt  "), Buffer.alloc(32)]), { name: "Opening.mov", mime: "video/quicktime" }, "u-1", media); }
  finally { reader.ocrImage = realOcr; }
  assert.deepEqual(asked, [true], "heard with its vectors");
  assert.deepEqual(media, [
    { modality: "frame", time: 12, vector: [0.1, 0.2], label: "[0:12] (on screen) A stage with a red ribbon across it." },
    { modality: "sound", start: 0, end: 30, vector: [0.3], label: "[0:00–0:30] (sound) Welcome, everyone." },
    { modality: "sound", start: 60, end: 90, vector: [0.4], label: "[1:00–1:30] (sound) Cut the ribbon." },
  ]);
});

test("a picture read before its vectors were kept is read once more, and never again for it", async () => {
  let fetches = 0;
  const { db } = standIns({ embedder: "eg2", extract: async () => "LARKSPUR BAKERY",
    fetch: async () => { fetches++; return { buffer: JPEG, filename: "Shopfront.jpg" }; } });
  const data = { id: "m-7", attachments: [{ filename: "Shopfront.jpg", mimeType: "image/jpeg", size: 60 * 1024, attachmentId: "p1" }],
    file_texts: [{ key: "p1", name: "Shopfront.jpg", text: "LARKSPUR BAKERY" }] };
  db.set("gmail/m-7", data);
  const row = () => ({ source: "gmail", external_id: "m-7", data: JSON.parse(JSON.stringify(db.get("gmail/m-7"))) });
  assert.equal(files.unread(row()).length, 1, "read before vectors were kept");
  await files.readFor("u-1", [row()]);
  const kept = db.get("gmail/m-7").file_texts[0];
  assert.deepEqual(kept.media, [{ modality: "image", vector: [0.1235, -0.5], label: "(picture) LARKSPUR BAKERY" }], "four decimals, no trailing zeros");
  assert.deepEqual(files.textsOf(db.get("gmail/m-7"))[0].media, kept.media, "and the index is given them");
  await files.readFor("u-1", [row()]);
  assert.equal(fetches, 1, "never read again for it");
  db.set("gmail/m-8", { ...data, id: "m-8" });
  standIns({ fetch: async () => { fetches++; return {}; } });
  assert.equal(files.unread({ source: "gmail", external_id: "m-8", data: { ...data, id: "m-8" } }).length, 0, "nor read again where no vector can be made");
  const doc = { id: "m-9", attachments: [{ filename: "Plan.pdf", size: 9000, attachmentId: "d1" }], file_texts: [{ key: "d1", name: "Plan.pdf", text: "The plan" }] };
  standIns({ embedder: "eg2", fetch: async () => ({}) });
  assert.equal(files.unread({ source: "gmail", external_id: "m-9", data: doc }).length, 0, "a document is not read again");
});

test("recordings and videos wait while Closedhand is busy, then are heard newest first, one at a time; a large document does not wait", async () => {
  const order = [];
  const { db, quiet } = standIns({
    fetch: async (userId, p) => { order.push(p.attachment_id); return { buffer: Buffer.from(p.attachment_id === "scan" ? "Lease to 2031" : "x"), filename: p.filename }; },
    hear: async (a) => { await new Promise((r) => setTimeout(r, 20)); return { said: { lines: [{ start: 0, text: `said in ${a.name}` }] } }; },
  });
  quiet.now = false;
  const mail = (id, date, att) => ({ source: "outlook", external_id: id, data: { id, date, attachments: [att] } });
  const rows = [
    mail("o-1", "2026-03-02T10:00:00Z", { filename: "Board call.m4a", mimeType: "audio/mp4", size: 40 * 1024 * 1024, attachmentId: "older" }),
    mail("o-2", "2026-10-30T10:00:00Z", { filename: "Site walk.mov", mimeType: "video/quicktime", size: 140 * 1024 * 1024, attachmentId: "newer" }),
    mail("o-3", "2026-06-01T10:00:00Z", { filename: "Scanned lease.pdf", mimeType: "application/pdf", size: 60 * 1024 * 1024, attachmentId: "scan" }),
  ];
  for (const r of rows) db.set(`outlook/${r.external_id}`, JSON.parse(JSON.stringify(r.data)));
  await files.readFor("u-1", rows);
  await settle(() => order.includes("scan"));
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(order, ["scan"], "the document is read; nothing is heard while Closedhand is busy");
  quiet.now = true;
  await settle(() => order.length === 3 && (db.get("outlook/o-1").file_texts || []).length);
  assert.deepEqual(order, ["scan", "newer", "older"], "newest first");
  assert.equal(quiet.most, 1, "one hearing at a time");
  assert.equal(db.get("outlook/o-2").file_texts[0].text, "What's said: [0:00] said in Site walk.mov");
});

// A file WhatsApp no longer keeps is asked of the person's phone, once
// (lib/whatsapp-files.js fetchFile). Baileys' own download error carries its
// code in output.statusCode, where Baileys never looked, so the phone was
// never asked. The errors here have that shape; the files are invented.
test("a WhatsApp file WhatsApp no longer keeps is asked of the phone once; the phone's not found is for good", async () => {
  const wa = require("../lib/whatsapp-files");
  const gone = (code) => Object.assign(new Error("Failed to fetch stream from https://mmg.whatsapp.net/v/t62.7119-24/made-up?oh=x"), { output: { statusCode: code } });
  const msg = { key: { id: "MADEUP1" }, message: { documentMessage: { url: "https://mmg.whatsapp.net/old" } } };
  for (const code of [403, 404, 410]) {
    const asked = [];
    const got = await wa.fetchFile(msg, {
      download: async (m) => { if (m === msg) throw gone(code); return Buffer.from("Quote for the kitchen"); },
      resend: async (m) => { asked.push(m.key.id); return { ...m, message: { documentMessage: { url: "https://mmg.whatsapp.net/new" } } }; },
    });
    assert.equal(got.toString(), "Quote for the kitchen", `${code}: fetched from where the phone put it`);
    assert.deepEqual(asked, ["MADEUP1"], `${code}: the phone asked once`);
  }
  let asked = 0;
  await assert.rejects(wa.fetchFile(msg, { download: async () => { throw gone(500); }, resend: async () => { asked++; } }), /Failed to fetch/);
  assert.equal(asked, 0, "WhatsApp failing for a moment is not the phone's to fix");
  const notFound = Object.assign(new Error("Media re-upload failed by device (NOT_FOUND)"), { output: { statusCode: 404 } });
  await assert.rejects(wa.fetchFile(msg, { download: async () => { throw gone(410); }, resend: async () => { throw notFound; } }),
    (e) => e.lasting === true && e.phone === true && /no longer has this file/.test(e.message));
  const offline = await wa.fetchFile(msg, { download: async () => { throw gone(410); }, resend: () => new Promise(() => {}), waitMs: 20 }).catch((e) => e);
  assert.match(offline.message, /did not answer/);
  assert.equal(offline.lasting, undefined, "a phone that is off is asked again on a later try");
  const failed = await wa.fetchFile(msg, { download: async () => { throw gone(410); }, resend: async () => { throw Object.assign(new Error("Media re-upload failed by device (GENERAL_ERROR)"), { output: { statusCode: 418 } }); } }).catch((e) => e);
  assert.match(failed.message, /could not send the file again \(Media re-upload failed by device \(GENERAL_ERROR\)\)/);
  assert.equal(failed.lasting, undefined);

  const linked = read("lib/platforms/whatsapp-linked.js");
  assert.match(linked, /return require\("\.\.\/whatsapp-files"\)\.fetchFile\(msg, \{ download: \(m\) => downloadMediaMessage\(m, "buffer", \{\}\), resend \}\);/, "every WhatsApp file goes this way");
  assert.match(linked, /if \(_resending\.has\(key\?\.id\)\) continue;/, "what the phone sends back is not stored as an edit");
  assert.match(read("lib/services/data-access.js"), /return \{ error: `Could not open it: \$\{e\.message\}`, \.\.\.\(e\.lasting \? \{ lasting: true \} : \{\}\) \};/);
});

// Opened: what the phone said, as it said it; WhatsApp's own failure by its
// code, never the file's address. The kept reference is WhatsApp's own
// format, so this needs Baileys (not installed for every CI step).
test("a WhatsApp file that can't be fetched is said as the phone or WhatsApp said it", async (t) => {
  try { require("@whiskeysockets/baileys"); } catch { return t.skip("Baileys is not installed here"); }
  const wa = require("../lib/whatsapp-files");
  const gone = (code) => Object.assign(new Error("Failed to fetch stream from https://mmg.whatsapp.net/v/t62.7119-24/made-up?oh=x"), { output: { statusCode: code } });
  const notFound = Object.assign(new Error("Media re-upload failed by device (NOT_FOUND)"), { output: { statusCode: 404 } });
  const store = require.resolve("../user-store");
  const had = require.cache[store];
  const ref = wa.encodeRef({ remoteJid: "447700900456@s.whatsapp.net", id: "MADEUP1" }, "documentMessage", { url: "https://mmg.whatsapp.net/old", mimetype: "application/pdf", fileName: "Kitchen quote.pdf" });
  require.cache[store] = { id: store, filename: store, loaded: true, exports: { downloadFile: async () => Buffer.from(ref) } };
  try {
    await assert.rejects(wa.open("u-1", "wa-MADEUP1", async () => { throw notFound; }), (e) => e.message === "WhatsApp could not send the file (Media re-upload failed by device (NOT_FOUND))" && !e.lasting, "an error the phone step didn't phrase is said as WhatsApp's");
    const phoneSaid = Object.assign(new Error("The person's phone no longer has this file, so WhatsApp can't send it again"), { phone: true, lasting: true });
    await assert.rejects(wa.open("u-1", "wa-MADEUP1", async () => { throw phoneSaid; }), (e) => e === phoneSaid);
    const cdn = await wa.open("u-1", "wa-MADEUP1", async () => { throw gone(502); }).catch((e) => e);
    assert.equal(cdn.message, "WhatsApp could not send the file (HTTP 502)");
  } finally { if (had) require.cache[store] = had; else delete require.cache[store]; }
});

test("files that could not be read are said once per source in a pass, counted by why; one gone for good is never fetched again", async () => {
  let fetches = 0;
  const { db } = standIns({ fetch: async (userId, p) => {
    fetches++;
    if (p.attachment_id === "wa-3") return { error: "Could not open it: The person's phone no longer has this file, so WhatsApp can't send it again", lasting: true };
    return { error: "Could not open it: The person's phone did not answer when asked to send the file again. It may be off or offline" };
  } });
  const rows = ["wa-1", "wa-2", "wa-3"].map((id) => ({ source: "whatsapp", external_id: id, data: { id, file: { name: "photo.jpg", kind: "image", mime: "image/jpeg", size: 90000 } } }));
  for (const r of rows) db.set(`whatsapp/${r.external_id}`, JSON.parse(JSON.stringify(r.data)));
  const said = [];
  const log = console.log;
  console.log = (...a) => said.push(a.join(" "));
  try { await files.readFor("u-1", rows); } finally { console.log = log; }
  assert.deepEqual(said, ["[item-files] whatsapp: 3 files not read: 2 Could not open it: The person's phone did not answer when asked to send the file again. It may be off or offline; 1 Could not open it: The person's phone no longer has this file, so WhatsApp can't send it again (not tried again)"]);
  assert.deepEqual(db.get("whatsapp/wa-3").file_texts.map((t) => [t.text, t.unreadable]), [[null, true]]);
  assert.equal(db.get("whatsapp/wa-1").file_texts[0].tries, 1, "the rest wait and are tried again");
  assert.equal(files.unread({ source: "whatsapp", external_id: "wa-3", data: db.get("whatsapp/wa-3") }, Date.now() + 365 * 86400000).length, 0, "never again");
  assert.equal(fetches, 3);
});

test("the WhatsApp digest picks the days by when their messages were sent, so the history saved at linking is not digested as new", () => {
  const wa = read("lib/services/wa-digest.js");
  assert.match(wa, /\.eq\("type", "message"\)\n\s*\.gte\("received_at", cutoff\)/);
  assert.doesNotMatch(wa, /synced_at/);
  assert.match(read("lib/services/data-sync.js"), /received_at: \(\(\) => \{\n\s*if \(!item\.date\) return null;/, "when it was sent, from the message's own date");
});

test("a voice note heard before voice notes were heard whole is heard once more", () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const row = (name, mime, kept) => ({ source: "whatsapp_linked", external_id: "w1", data: { files: [{ key: "v1", name, mime, size: 90000, kind: "audio" }], file_texts: [{ key: "v1", name, media: [], ...kept }] } });
  assert.equal(files.unread(row("voice.ogg", "audio/ogg; codecs=opus", { text: "Sorry for the wait, the parcel went out on Monday." }), now).length, 1, "heard by halves");
  assert.equal(files.unread(row("voice.ogg", "audio/ogg; codecs=opus", { text: "" }), now).length, 1, "nothing heard, by halves");
  assert.equal(files.unread(row("note.oga", "", { text: "Back by six." }), now).length, 1, "Telegram's");
  assert.equal(files.unread(row("voice.ogg", "audio/ogg; codecs=opus", { text: "Back by six.", read_by: "whole-1" }), now).length, 0, "heard whole since");
  assert.equal(files.unread(row("talk.mp3", "audio/mpeg", { text: "Welcome to the show." }), now).length, 0, "other recordings were always heard whole");
});

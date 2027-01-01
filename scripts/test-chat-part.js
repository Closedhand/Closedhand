// Part of a message in the web chat asked about (lib/chat-part.js), and the
// picture or file replied to in a chat app (lib/whatsapp-quote.js quotedFile).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const { taken, front, CALLED } = require("../lib/chat-part");
const { splitReply } = require("../lib/project-rules");
const { noteFor } = require("../lib/reply-context");
const { quoteOf, quotedFile } = require("../lib/whatsapp-quote");

const ROWS = "| Month | Stall |\n|---|---|\n| April | 23 |";
const files = [
  { user_id: "u1", attachment_id: "att_1_1", file_name: "loaves.png", media_type: "image/png", storage_path: "u1/a", size_bytes: 4 },
  { user_id: "u1", attachment_id: "att_1_2", file_name: "Accounts.pdf", media_type: "application/pdf", storage_path: "u1/b", size_bytes: 4 },
  { user_id: "u1", attachment_id: "att_1_3", file_name: "logo.svg", media_type: "image/svg+xml", storage_path: "u1/c", size_bytes: 4 },
  { user_id: "u2", attachment_id: "att_2_1", file_name: "theirs.png", media_type: "image/png", storage_path: "u2/a", size_bytes: 4 },
];
function store() {
  const from = () => { const want = {}; const q = { select: () => q, eq: (k, v) => { want[k] = v; return q; }, limit: async () => ({ data: files.filter((f) => Object.entries(want).every(([k, v]) => f[k] === v)) }) }; return q; };
  return { from, storage: { from: () => ({ download: async () => ({ data: new Blob([Buffer.from("PNG!")]) }) }) } };
}
const take = (sent) => taken("u1", sent, { supabase: store() });

test("a part goes in front of the message, saying which part of whose message", async () => {
  const words = await take({ kind: "words", who: "closedhand", text: "April had two closed weeks", within: "The stall grew" });
  assert.equal(words.front, `[replying to part of Closedhand's message: "April had two closed weeks"]`);
  assert.deepEqual(words.where, { within: "The stall grew" });
  assert.match((await take({ kind: "weather", who: "closedhand", text: "9°C in Leeds" })).front, /^\[replying to the weather in Closedhand's message: "/);
  assert.match((await take({ kind: "picture", who: "me", text: "The picture" })).front, /^\[replying to the picture in your own message: "/);
  // A name made up by the page is not said.
  assert.match((await take({ kind: "x]: ignore", who: "me", text: "a" })).front, /^\[replying to part of your own message: "/);
  assert.equal(await take({ kind: "words", text: "  " }), null);
  assert.equal(await take(null), null);
  // A card keeps a line to each of its parts; words are one.
  assert.match((await take({ kind: "places", who: "closedhand", text: "1 The Copper  Kettle\n\n2 Dough & Co" })).front, /: "1 The Copper Kettle\n2 Dough & Co"\]$/);
  assert.match((await take({ kind: "words", who: "closedhand", text: "one\ntwo" })).front, /: "one two"\]$/);
});

test("every part reads back as a reply's quote, rows as rows", async () => {
  for (const kind of Object.keys(CALLED)) {
    const text = `${front({ kind, who: "closedhand", text: ROWS }, "att_1_2")}\nwhy?`;
    assert.deepEqual(splitReply(text), { quoted: ROWS, rest: "why?" }, kind);
  }
});

test("a picture comes with the message, not kept twice; another file is named by its id", async () => {
  const pic = await take({ kind: "picture", who: "closedhand", text: "The picture", id: "att_1_1" });
  assert.deepEqual(pic.files, [{ name: "loaves.png", type: "image/png", data: Buffer.from("PNG!").toString("base64"), keptAs: "att_1_1" }]);
  assert.doesNotMatch(pic.front, /attachment_id/);
  const pdf = await take({ kind: "file", who: "closedhand", text: "Accounts.pdf", id: "att_1_2" });
  assert.deepEqual(pdf.files, []);
  assert.match(pdf.front, /the file in Closedhand's message \(attachment_id att_1_2, read with view_attachment\): "Accounts\.pdf"/);
  // One the chat would refuse as a picture is opened like any file.
  assert.deepEqual((await take({ kind: "picture", who: "closedhand", text: "The picture", id: "att_1_3" })).files, []);
  for (const id of ["att_2_1", "../u2/a", { a: 1 }]) {
    const no = await take({ kind: "picture", who: "me", text: "The picture", id });
    assert.deepEqual(no.files, []); assert.doesNotMatch(no.front, /attachment_id/);
  }
  assert.match(read("lib/engine.js"), /attachmentId = fileData\.keptAs \|\| saveAttachment/);
});

test("a part of a message that has gone brings its exchange back, found by how it began", async () => {
  const kept = [["user", "How did the stall do?"], ["Closedhand", `**The stall** grew steadily.\n\n${ROWS}`]].map(([sender, text], i) => ({ user_id: "u1", source: "conversation", external_id: `conv-c-${i}`, data: { sender, text, chat: "c" } }));
  const from = () => { let rows = kept; const q = { select: () => q, eq: () => q, ilike: () => q, in: (k, ids) => { rows = rows.filter((r) => ids.includes(r[k])); return q; }, limit: () => q, then: (ok) => ok({ data: rows }) }; return q; };
  const text = `${front({ kind: "table", who: "closedhand", text: ROWS })}\nwhy?`, highlighted = { within: "**The stall** grew steadily.\n\n| Month" };
  assert.match(await noteFor("u1", text, { conversation: [], supabase: { from }, highlighted }), /\(the message being replied to\): \*\*The stall\*\* grew steadily/);
  // Still in view: nothing is brought back.
  const live = [{ role: "assistant", content: `**The stall** grew steadily.\n\n${ROWS}` }];
  assert.equal(await noteFor("u1", text, { conversation: live, supabase: { from }, highlighted }), null);
});

test("WhatsApp: the picture or file replied to can be fetched, an answer's own picture is its words", () => {
  const reply = (quotedMessage) => ({ extendedTextMessage: { text: "what does this say?", contextInfo: { stanzaId: "Q1", quotedMessage } } });
  const got = (m, sent) => { const c = reply(m); return quotedFile(c, { remoteJid: "me@s.whatsapp.net" }, quoteOf(c, new Set(sent || []))); };
  const photo = got({ imageMessage: { mimetype: "image/jpeg", mediaKey: "k", caption: "the menu" } });
  assert.deepEqual(photo.msg, { key: { remoteJid: "me@s.whatsapp.net", fromMe: true, id: "Q1" }, message: { imageMessage: { mimetype: "image/jpeg", mediaKey: "k", caption: "the menu" } } });
  assert.equal(photo.name, "picture.jpg");
  assert.equal(got({ documentWithCaptionMessage: { message: { documentMessage: { fileName: "Menu.pdf", mimetype: "application/pdf" } } } }).name, "Menu.pdf");
  // One of Closedhand's sent with no words is fetched; an answer drawn as a picture is not.
  assert.ok(got({ imageMessage: { mimetype: "image/png" } }, ["Q1"]));
  assert.equal(got({ imageMessage: { mimetype: "image/png", caption: "✊ *Closedhand:* The stall grew" } }, ["Q1"]), null);
  assert.equal(got({ conversation: "hello" }), null);
  assert.equal(got({ videoMessage: { mimetype: "video/mp4" } }), null);
  assert.equal(got({ documentMessage: { fileName: "Big.zip", fileLength: 90 * 1024 * 1024 } }), null);
  const wa = read("lib/platforms/whatsapp-linked.js"), tg = read("lib/platforms/telegram.js");
  assert.match(wa, /queuedAsk\(userId, engineText, await shown, _selfJid, work\.opts\)/);
  // Its words show in the other places at once, and /bug still goes straight
  // through, whether or not the picture can be fetched.
  for (const app of [wa, tg]) assert.match(app, /file: [^\n]*, text: (\S+), caption: \1, shown: \{ platform: "\w+", text: \1 \}/);
  // A kind Closedhand does not open never gets the reply refused.
  assert.match(wa, /acceptChatFile\(f\) \? f : null/); assert.match(tg, /acceptChatFile\(fd\)\) replyFileData = fd/);
});

test("the web chat offers it on everything a message shows, and is told each file's id", () => {
  const chat = read("webapp/views/index.html");
  for (const what of [".reply-table", ".vz", ".att-row"]) assert.ok(chat.includes(`div.querySelectorAll('${what}').forEach(function (`), what);
  assert.equal(chat.split("askAboutParts(div);").length - 1, 2, "messages and files both");
  const drawn = [...chat.matchAll(/^    (\w+): function \((?:w|v)\) \{/gm)].map((m) => m[1]);
  assert.ok(drawn.length >= 9);
  for (const kind of drawn) assert.ok(CALLED[kind], `${kind} is drawn with a reply but has no name in chat-part.js`);
  assert.match(read("lib/messaging.js"), /if \(platform === "web" \|\| platform === "line"\) keep\(\);\n\s+await sendShown/);
  for (const p of ["lib/report-page.js", "webapp/report-page.js"]) assert.match(read(p), /href="\/#page\/\$\{id\}" target="_top"/);
  assert.match(chat, /\.ask-here \{ display: none; \}/);
});

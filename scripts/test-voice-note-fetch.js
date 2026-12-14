// A voice note opened from a chat is written out on the computer and kept as
// a file too, with its id, sent or saved like any other. Given back as words
// alone, it left nothing to work with, and the file was hunted for with
// shell commands on the person's Mac. Invented data only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const stub = (rel, exports) => { const id = require.resolve(path.join("..", "lib", rel)); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const sent = [];
const saved = [];
let hear = async () => "Running ten minutes late, start without me.";
stub("services/google", { isGoogleConnected: () => false, googleApiRequest: async () => ({}), serviceKeyForSourceTag: () => null });
stub("services/microsoft", { isMicrosoftConnected: () => false, microsoftApiRequest: async () => ({}), msServiceKeyForSourceTag: () => null });
stub("services/gws", { isGwsAvailable: () => false, gwsCommand: async () => ({}) });
stub("services/drive", { uploadToDrive: async () => ({ id: "d1", webViewLink: "https://drive.example/d1" }) });
stub("services/data-sync", { queryCacheEmails: async () => [], queryCacheCalendar: async () => [] });
stub("../user-store", { supabase: {} });
stub("messaging", { sendDocument: async (...a) => { sent.push(a); } });
stub("attachments", { saveAttachment: (userId, file) => { saved.push(file); return `att_${saved.length}`; } });
stub("platforms/whatsapp-linked", { downloadChatFile: async () => Buffer.from("OggS voice") });
stub("whatsapp-files", { open: async () => ({ buffer: Buffer.from("OggS voice"), name: "voice note.ogg", mime: "audio/ogg", kind: "audio" }) });
const { heardContent } = require("../lib/voice");
stub("voice", { transcribeAudio: (...a) => hear(...a), heardContent });
const { fetchAttachment } = require("../lib/services/data-access");
const ask = (extra = {}) => fetchAttachment("u1", { source: "whatsapp", message_id: "wa-7F2C", attachment_id: "file", filename: "voice note.ogg", _chatId: "c1", ...extra });

test("a voice note comes back written out, with its file kept and its id", async () => {
  const got = await ask();
  assert.equal(got.text_content, "Voice note, written out on this computer. If you give an overview rather than its words, end by offering the full transcript. Its words: Running ten minutes late, start without me.");
  assert.equal(got.attachment_id, "att_1");
  assert.equal(saved[0].fileName, "voice note.ogg");
  assert.equal(sent.length, 0, "opening it is for Closedhand to read");
});

test("asked for, the voice note itself is sent too", async () => {
  const got = await ask({ send_to_user: true });
  assert.equal(got.action, "sent_to_chat");
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1].toString(), "OggS voice");
  assert.match(got.text_content, /^Voice note, written out on this computer\. .* Its words: Running ten minutes late/);
});

test("one that can't be written out says why, and the file is still there", async () => {
  hear = async () => { throw new Error("This kind of voice note can't be written out on this computer yet."); };
  const got = await ask();
  assert.equal(got.text_content, undefined);
  assert.match(got.note, /^Its words could not be written out on this computer \(This kind of voice note can't be written out on this computer yet\.\)\. Say so; the file is kept as att_\d+\.$/);
  hear = async () => "";
  assert.match((await ask()).note, /\(no words were heard\)/);
});

test("a note's words are remembered for the hour, so its full transcript is not written out again", async () => {
  for (const k of Object.keys(require.cache)) if (/lib[\\/](voice|voice-connections|services[\\/]listen|speech[\\/]audio)\.js$/.test(k)) delete require.cache[k];
  let writes = 0;
  const lib = (rel) => require.resolve(path.join("..", "lib", rel));
  require.cache[lib("voice-connections")] = { id: "vc", loaded: true, exports: { hear: async () => null } };
  require.cache[lib("speech/audio")] = { id: "sa", loaded: true, exports: { oggOpusSamples: () => new Float32Array(16000) } };
  require.cache[lib("services/listen")] = { id: "sl", loaded: true, exports: { wavSamples: () => null, transcribe: async () => { writes++; return { text: "Back by six." }; } } };
  const voice = require("../lib/voice");
  const note = Buffer.from("OggS an invented note");
  assert.equal(await voice.transcribeAudio(note, { userId: "u1" }), "Back by six.");
  assert.equal(await voice.transcribeAudio(note, { userId: "u1" }), "Back by six.");
  assert.equal(writes, 1, "written out once");
  await voice.transcribeAudio(note, { userId: "u1", here: true });
  assert.equal(writes, 2, "the index's own reading is kept apart");
  await voice.transcribeAudio(Buffer.from("OggS another note"), { userId: "u1" });
  assert.equal(writes, 3);
});

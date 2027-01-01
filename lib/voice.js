// lib/voice.js: voice to text, for voice notes from chat apps and the web
// chat's mic (lib/dictation.js).
//
// A service the person connected and made Closedhand's voice writes it out
// first (lib/voice-connections.js). Otherwise, or when that fails, it is
// written out on the computer running Closedhand by the built-in speech to
// text (lib/services/listen.js), which costs nothing and never leaves the
// computer. That reads Ogg Opus (WhatsApp, Telegram), 16 kHz mono WAV
// (the web chat's mic) and M4A (LINE). opts.userId names the person outside a chat turn;
// opts.here keeps it on the computer, as indexing does (lib/item-files.js).
//
// What a note said is remembered, in memory only, for an hour: asked for its
// full transcript after an overview, it is not written out a second time.
// Remembered apart by opts.here, so the index never takes words a connected
// service wrote.
const KEEP_MS = 60 * 60 * 1000, KEEP_MOST = 20;
const _said = new Map(); // "here|any:" + sha256 of the bytes -> { text, at }
async function transcribeAudio(buffer, opts = {}) {
  const key = (opts.here ? "here:" : "any:") + require("crypto").createHash("sha256").update(buffer).digest("hex");
  const known = _said.get(key);
  if (known && Date.now() - known.at < KEEP_MS) return known.text;
  const text = await writeOut(buffer, opts);
  if (text) {
    _said.delete(key); _said.set(key, { text, at: Date.now() });
    while (_said.size > KEEP_MOST) _said.delete(_said.keys().next().value);
  }
  return text;
}
async function writeOut(buffer, opts) {
  const userId = (opts && typeof opts === "object" && opts.userId) || require("./context").activeUserId;
  const heard = opts.here ? null : await require("./voice-connections").hear(buffer, { userId }).catch(() => null);
  if (heard) return heard;
  const kind = buffer.subarray(0, 4).toString("ascii");
  const listen = require("./services/listen");
  const samples = kind === "OggS" ? require("./speech/audio").oggOpusSamples(buffer)
    : kind === "RIFF" ? listen.wavSamples(buffer)
    // Anything else (LINE's M4A) is made out by the Mac, or by the sandbox computer.
    : await require("./video").macSound(buffer, "note.m4a");
  if (!samples) {
    const { said } = await require("./video").hearMedia({ userId, buffer, name: "note.m4a" });
    return (said?.lines || []).map((l) => l.text || "").join(" ").replace(/\s+/g, " ").trim();
  }
  return String((await listen.transcribe(samples, { timestamps: false })).text || "").trim();
}

// A voice note's words as the LLM reads them when it opens one: an overview
// of them ends by offering the full transcript.
const heardContent = (text) => `Voice note, written out on this computer. If you give an overview rather than its words, end by offering the full transcript. Its words: ${text}`;

module.exports = { transcribeAudio, heardContent };

// What reaches WhatsApp and Telegram, sent through the real senders to a chat
// that only writes down what it was given: an answer's picture, options to
// pick from, a contact, and what is left when a picture can't go. Invented
// people and numbers.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("node:module");
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sends-"));
process.on("exit", () => fs.rmSync(process.env.STORAGE_DIR, { recursive: true, force: true }));

// The module as it is, with a way to its insides. Null where the bot's own
// packages are not installed (CI's unit job).
function insides(file, names, extra = "") {
  const at = path.join(__dirname, "..", file);
  const m = new Module(at, module);
  m.filename = at; m.paths = Module._nodeModulePaths(path.dirname(at));
  try { m._compile(`${fs.readFileSync(at, "utf8")}\n;module.exports.__in = { ${names} ${extra} };`, at); }
  catch (e) { if (e.code === "MODULE_NOT_FOUND" && !/['"]\.{0,2}\//.test(e.message)) return null; throw e; }
  return m.exports.__in;
}
const ctx = require("../lib/context");
const PNG = Buffer.from("png");
const ROBIN = { type: "contact", name: "Robin Vale", tel: "+447700900123" };
const telegram = insides("lib/platforms/telegram.js", "sendReply");
const wa = insides("lib/platforms/whatsapp-linked.js", "atWork, sendLinkedReply, sendLinkedAlbum,", 'link(sock) { _sock = sock; _open = true; _selfJid = "self@s.whatsapp.net"; _ownerUserId = "u1"; }');

test("Telegram: the picture goes with its words, taking the place of what was streamed, and options are buttons", { skip: !telegram }, async () => {
  const log = [];
  const raw = { sendMessage: async (c, t, o) => { log.push(["text", t, o?.reply_markup?.inline_keyboard?.flat().map((b) => b.text)]); return { message_id: log.length }; },
    editMessageText: async (t) => { log.push(["edit", t]); }, deleteMessage: async (c, id) => { log.push(["gone", id]); },
    sendPhoto: async (c, p, o) => { if (raw.down) throw new Error("too big"); log.push(["photo", o.caption, o.reply_markup?.inline_keyboard?.flat().map((b) => b.text)]); return { message_id: log.length }; },
    sendContact: async (c, tel, name) => { log.push(["contact", tel, name]); } };
  ctx.bot = require("../lib/telegram-in-app").telegramInApp(raw);
  const reply = "Porto is **14°C**. Want me to check Sunday too?", stream = { chatId: 1, messageId: 77 };
  await telegram.sendReply(1, reply, { messages: [{ text: reply, png: PNG }], stream });
  assert.deepEqual(log.splice(0), [["gone", 77], ["photo", "Porto is <b>14°C</b>. Want me to check Sunday too?", ["Yes"]]]);
  raw.down = true;
  await telegram.sendReply(1, reply, { messages: [{ text: "", png: PNG }, { text: reply }] });
  assert.deepEqual(log.splice(0), [["text", "Porto is <b>14°C</b>. Want me to check Sunday too?", ["Yes"]]], "its words, once");
  await telegram.sendReply(1, "Which slot?", { choices: ["Friday 9 am", "Friday 2 pm"], stream: null });
  assert.deepEqual(log.splice(0), [["text", "Which slot?", ["Friday 9 am", "Friday 2 pm"]]]);
  await telegram.sendReply(1, "Robin is on 07700 900123.", { cards: [ROBIN], stream });
  assert.deepEqual(log.splice(0), [["edit", "Robin is on 07700 900123."], ["contact", ROBIN.tel, "Robin Vale"]]);
});

test("WhatsApp: the picture has the words under it, or follows them where they were already showing", { skip: !wa }, async () => {
  const log = [];
  let n = 0, down = false;
  wa.link({ sendPresenceUpdate: async () => {}, sendMessage: async (jid, p) => {
    if (p.react) return {};
    if (p.image && down) throw new Error("no upload");
    const what = p.delete ? ["gone"] : p.edit ? ["edit", p.text] : p.image ? ["picture", p.caption] : p.poll ? ["poll", p.poll.name, p.poll.values] : p.event ? ["event", p.event.name] : p.contacts ? ["contact", p.contacts.displayName] : p.album ? ["album", p.album.expectedImageCount] : ["text", p.text];
    if (p.albumParentKey) what.push("in", p.albumParentKey.id);
    log.push(what.filter((x) => x !== undefined));
    return { key: { id: `W${++n}`, fromMe: true, remoteJid: jid } };
  } });
  const flat = () => log.splice(0).map((m) => m.map((x) => (typeof x === "string" ? x.replace(/^[^\n]*✊[^\n]*\n+/u, "") : x)));
  const answer = "Porto is **14°C**.";
  const turn = (over) => { const w = wa.atWork({ id: "Q1" }); for (const [k, v] of Object.entries(over)) w.opts[k](v); return w; };
  await turn({ onPicture: [{ text: answer, png: PNG }], onCards: [{ type: "event", title: "Dinner", start: new Date(Date.now() + 864e5) }, ROBIN] }).reply(answer);
  let sent = flat();
  assert.deepEqual(sent.map((m) => m[0]), ["picture", "event", "contact"]);
  assert.match(sent[0][1], /Porto is \*14°C\*\.$/);
  down = true;
  await turn({ onPicture: [{ text: answer, png: PNG }] }).reply(answer);
  sent = flat();
  assert.deepEqual(sent.map((m) => m[0]), ["text"], "the words when it can't go");
  down = false;
  const w = turn({ onPicture: [{ text: answer, png: PNG }] });
  w.opts.onStreamToken("Porto is 14 degrees and the rain clears by the evening, so it stays mild. ");
  await new Promise((r) => setTimeout(r, 4000));
  await w.reply(answer);
  sent = flat();
  assert.deepEqual(sent.slice(-2).map((m) => m.length), [2, 1], "the words stay, the picture under them has none");
  assert.deepEqual(sent.slice(-2).map((m) => m[0]), ["edit", "picture"]);
  down = true;
  const again = turn({ onPicture: [{ text: answer, png: PNG }] });
  again.opts.onStreamToken("Porto is 14 degrees and the rain clears by the evening, so it stays mild. ");
  await new Promise((r) => setTimeout(r, 4000));
  await again.reply(answer);
  sent = flat();
  assert.equal(sent.at(-1)[0], "edit", "words already showing are not said twice");
  down = false;
  await turn({ onChoices: ["Friday 9 am", "Friday 2 pm"] }).reply("Which slot?");
  sent = flat();
  assert.equal(sent.at(-1)[0], "poll");
  assert.ok(!sent.some((m) => m[0] === "text" && !m[1].trim()), "nothing empty goes");
  await wa.sendLinkedAlbum("self@s.whatsapp.net", ["a", "b"].map((filename) => ({ filename, mimeType: "image/png", buffer: PNG })));
  sent = flat();
  assert.deepEqual(sent.map((m) => m[0]), ["album", "picture", "picture"]);
  assert.equal(sent[1][2], sent[2][2]);
});

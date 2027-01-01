// Telegram: a reply shows as it is written in Telegram's own draft
// (sendMessageDraft), a message put right is read again, and one refused for
// coming too fast is sent once Telegram allows it. A pretend bot that only
// writes down what it was given.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { EventEmitter } = require("node:events");
const Module = require("node:module");
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "telegram-chat-"));
process.on("exit", () => fs.rmSync(process.env.STORAGE_DIR, { recursive: true, force: true }));
const asked = [];
const swap = { "../engine": { queuedAsk: async (u, t) => { asked.push(t); return "Done."; }, ask: async () => "Done." }, "../access": { checkSenderAccess: async () => ({ allowed: true }) },
  "../../user-store": { UserStore: { load: async () => ({}) }, getUserByPlatform: async () => ({ id: "u1" }) }, "../storage": { saveStore() {}, cleanupUserContext() {}, swapToCloudStore() { ctx.store = { facts: { _onboarded: "1" } }; } },
  "../workspace-cache": { maybeRefreshOnSessionStart() {} }, "../telegram-name": { showName() {} }, "../telegram-shortcuts": { startShortcuts() {}, keepShortcuts() {} }, "../task-line": { below: async () => {} } };
const at = path.join(__dirname, "../lib/platforms/telegram.js"), load = Module._load;
Module._load = function (request, parent, ...rest) { return parent?.filename === at && swap[request] ? swap[request] : load.call(this, request, parent, ...rest); };
const m = new Module(at, module);
m.filename = at; m.paths = Module._nodeModulePaths(path.dirname(at));
m._compile(`${fs.readFileSync(at, "utf8")}\n;module.exports.__in = { createTelegramStatusOpts, setup };`, at);
const telegram = m.exports.__in, ctx = require("../lib/context");

function bot() {
  const b = Object.assign(new EventEmitter(), { log: [], sendMessage: async (c, t) => { if (b.fast) { b.fast = false; throw Object.assign(new Error("429"), { response: { body: { parameters: { retry_after: 0.05 } } } }); } b.log.push(["sent", t]); return { message_id: b.log.length }; },
    editMessageText: async () => {}, deleteMessage: async () => {}, sendChatAction: async () => {}, setMessageReaction: async () => {},
    _request: async (method, { form }) => { if (/<b>/.test(form.text) && b.fussy) throw new Error("can't parse entities"); b.log.push([method, form.draft_id, form.text]); } });
  ctx.bot = require("../lib/telegram-in-app").telegramInApp(b);
  return b;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("a reply shows as it is written, in one draft that never outlives it", async () => {
  const b = bot(), turn = telegram.createTelegramStatusOpts(7, null);
  turn.opts.onStreamToken("Short.");
  await wait(600);
  assert.deepEqual(b.log, [], "a short reply just arrives");
  turn.opts.onStreamToken(" The **museum** opens at ten and the last boat back is at six.");
  await wait(600);
  turn.opts.onStreamToken(" Bring a coat.");
  await wait(600);
  const [one, two] = b.log.splice(0);
  assert.match(one[2], /^Short\. The <b>museum<\/b> .* six\. …$/);
  assert.match(two[2], /Bring a coat\. …$/);
  assert.equal(one[1], two[1], "the same draft changes in place");
  assert.ok(Number.isInteger(one[1]) && one[1] > 0);
  turn.opts.onStreamReset();
  await wait(20);
  assert.equal(b.log.splice(0)[0][2], "", "not the reply after all: Thinking… again");
  turn.opts.onStreamToken("The museum is shut on Mondays, so go on Tuesday instead, early.");
  await turn.cleanup();
  await wait(600);
  assert.deepEqual(b.log, [], "nothing shows once the reply is going out");
  b.fussy = true;
  await ctx.bot.showDraft(7, 3, "**bold**");
  assert.deepEqual(b.log.splice(0), [["sendMessageDraft", 3, "**bold**"]], "plain where Telegram can't read the formatting");
});

test("the last message put right is read again; a preview arriving, or an older one, is not", async () => {
  const b = bot();
  telegram.setup();
  const msg = (id, text, more) => ({ message_id: id, text, date: 1800000000, from: { id: 5 }, chat: { id: 7, type: "private" }, ...more });
  b.emit("message", msg(1, "Table at 7"), {});
  await wait(50);
  b.emit("message", msg(2, "See https://museum.example"), {});
  await wait(50);
  b.emit("edited_message", msg(2, "See https://museum.example", { edit_date: 1800000001 }));
  b.emit("edited_message", msg(1, "Table at 8", { edit_date: 1800000002 }));
  await wait(50);
  assert.deepEqual(asked.splice(0), ["Table at 7", "See https://museum.example"]);
  b.emit("edited_message", msg(2, "See https://gallery.example", { edit_date: 1800000003 }));
  await wait(50);
  assert.deepEqual(asked.splice(0), ["(My last message should say:) See https://gallery.example"]);
  b.log.length = 0;
  b.emit("message", { ...msg(3), text: undefined, voice: { file_id: "v", file_size: 30 * 1024 * 1024 } }, {});
  await wait(50);
  assert.match(b.log[0][1], /up to 20 MB/);
});

test("too many at once waits as long as Telegram says, then goes", async () => {
  const b = bot();
  telegram.setup();
  b.fast = true;
  await ctx.bot.sendMessage(7, "Hello");
  assert.deepEqual(b.log, [["sent", "Hello"]]);
});

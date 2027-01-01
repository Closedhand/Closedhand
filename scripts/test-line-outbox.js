// LINE answers for nothing within a minute of what the person did, once, and
// counts everything else towards the account's free messages for the month
// (lib/line-outbox.js). A pretend LINE that keeps those rules, and a clock
// moved by hand. Invented messages.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { create, STILL, STILL_ASK, SHOW, WAITED, NONE_LEFT, lowLine } = require("../lib/line-outbox");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "line-outbox-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));

let files = 0;
function world({ limit = 200, used = 0, file = path.join(dir, `${++files}.json`) } = {}) {
  const w = { t: Date.parse("2027-02-10T09:00:00Z"), log: [], used, limit, file, tokens: new Map(), timers: new Set(), n: 0 };
  const refuse = (status, message) => { throw Object.assign(new Error(`LINE: ${message}`), { status }); };
  const show = (messages) => messages.map((m) => m.text || m.type);
  const check = (messages) => { assert.ok(messages.length >= 1 && messages.length <= 5, "one to five at a time");
    messages.slice(0, -1).forEach((m) => assert.equal(m.quickReply, undefined, "buttons only show on the last")); };
  const api = {
    reply: async (token, messages) => {
      check(messages);
      const until = w.tokens.get(token);
      if (!(until > w.t)) refuse(400, "Invalid reply token");
      w.tokens.delete(token);
      w.log.push(["free", ...show(messages)]); w.last = messages;
      return { sentMessages: messages.map(() => ({ id: String(++w.n) })) };
    },
    push: async (to, messages) => {
      check(messages);
      if (w.limit !== null && w.used >= w.limit) refuse(429, "You have reached your monthly limit.");
      w.used++; w.log.push(["counted", ...show(messages)]); w.last = messages;
      return { sentMessages: messages.map(() => ({ id: String(++w.n) })) };
    },
    loading: async () => { w.dots = (w.dots || 0) + 1; },
    month: async () => { if (w.down) refuse(0, "down"); return { limit: w.limit, used: w.used }; },
  };
  const timers = { setTimeout: (fn, ms) => { const t = { at: w.t + ms, fn }; w.timers.add(t); return t; }, clearTimeout: (t) => w.timers.delete(t) };
  w.box = create({ api, file, say: async (t) => t, now: () => w.t, timers });
  w.token = () => { const t = `r${++w.n}`; w.tokens.set(t, w.t + 60000); w.box.heard("U1", t); };
  w.pass = async (seconds) => {
    const end = w.t + seconds * 1000;
    for (;;) {
      const next = [...w.timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      w.timers.delete(next); w.t = Math.max(w.t, next.at); next.fn();
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    }
    w.t = end;
  };
  w.said = () => w.log.splice(0);
  return w;
}
const text = (t) => ({ type: "text", text: t });

test("a quick answer goes free, with everything sent while it was worked on", async () => {
  const w = world();
  w.token();
  const over = w.box.working("U1");
  await w.box.send("U1", [text("Looking.")]);
  assert.deepEqual(w.said(), [], "it waits for the answer");
  await w.box.send("U1", [text("Friday, 9 am.")]);
  await w.pass(12);
  await over();
  assert.deepEqual(w.said(), [["free", "Looking.", "Friday, 9 am."]]);
  await w.pass(120);
  assert.deepEqual(w.said(), [], "nothing more is said");
  assert.equal(w.used, 0);
  assert.equal(w.timers.size, 0);
});

test("a slow answer is said to be coming before the minute is up, with a button that brings it free", async () => {
  const w = world({ used: 150 }); // past half: what is left is for reminders
  w.token();
  const over = w.box.working("U1");
  await w.pass(70);
  assert.deepEqual(w.said(), [["free", STILL_ASK]]);
  assert.equal(w.last[0].quickReply.items[0].action.data, "line:show");
  assert.equal(w.last[0].quickReply.items[0].action.label, SHOW);
  await w.box.send("U1", [text("Here it is.")]);
  await over();
  assert.deepEqual(w.said(), [], "kept for the button");
  w.token();
  assert.equal(await w.box.show("U1"), true);
  assert.deepEqual(w.said(), [["free", "Here it is."]], "no word of the month running out: it did not");
  w.token();
  assert.equal(await w.box.show("U1"), false, "nothing else waits");
  assert.equal(w.used, 150);
});

test("with plenty of the month left a slow answer sends itself, and a press before it is ready starts a new minute", async () => {
  const w = world({ used: 3 });
  w.token();
  let over = w.box.working("U1");
  await w.pass(70);
  assert.deepEqual(w.said(), [["free", STILL]]);
  await w.box.send("U1", [text("Done.")]);
  await over();
  assert.deepEqual(w.said(), [["counted", "Done."]]);
  assert.equal(w.used, 4);
  w.token();
  over = w.box.working("U1");
  await w.pass(50);
  w.said();
  w.token();
  assert.equal(await w.box.show("U1"), true, "still being worked on");
  await w.pass(20);
  await w.box.send("U1", [text("Now done.")]);
  await over();
  assert.deepEqual(w.said(), [["free", "Now done."]]);
});

test("a second message while one is answered has a minute of its own, so only the newest is held", async () => {
  const w = world();
  w.token();
  const first = w.box.working("U1");
  await w.pass(30);
  w.token();
  const second = w.box.working("U1");
  await w.pass(15);
  assert.deepEqual(w.said(), [], "the later one still has time");
  await first();
  await w.box.send("U1", [text("Both answered.")]);
  await second();
  assert.deepEqual(w.said(), [["free", "Both answered."]]);
});

test("reminders count, are warned of as they run low, and with none left wait and say why, free", async () => {
  const w = world({ used: 158 });
  await w.box.send("U1", [text("Dentist at 9.")]);
  assert.deepEqual(w.said(), [["counted", "Dentist at 9."]]);
  await w.pass(11 * 60);
  await w.box.send("U1", [text("Bins tonight.")]);
  await w.box.send("U1", [text("Call Robin.")]);
  assert.deepEqual(w.said(), [["counted", "Bins tonight."], ["counted", "Call Robin.", lowLine(39)]], "said at a fifth left");
  await w.box.send("U1", [text("Water the plants.")]);
  assert.deepEqual(w.said(), [["counted", "Water the plants."]], "and only once");
  w.used = 199;
  await w.pass(11 * 60);
  await w.box.send("U1", [text("Train at 7.")]);
  assert.deepEqual(w.said(), [["counted", "Train at 7.", NONE_LEFT]]);
  await w.box.send("U1", [text("Parcel today.")]);
  await w.box.send("U1", [text("Rent is due.")]);
  assert.deepEqual(w.said(), []);
  // Closedhand starts again meanwhile: what waits is on disk, for its owner's eyes only.
  assert.equal(fs.statSync(w.file).mode & 0o777, 0o600);
  const later = world({ used: 200, file: w.file });
  later.t = w.t + 3600 * 1000;
  later.token();
  const over = later.box.working("U1");
  await later.box.send("U1", [text("Hello.")]);
  await over();
  assert.deepEqual(later.said(), [["free", WAITED, "Parcel today.", "Rent is due.", "Hello."]]);
  later.token();
  await later.box.send("U1", [text("Again.")]);
  assert.deepEqual(later.said(), [["free", "Again."]], "said once");
  later.t = Date.parse("2027-03-01T09:00:00+09:00"); later.used = 0; // LINE's month is Japan's
  await later.box.send("U1", [text("A new month.")]);
  assert.deepEqual(later.said(), [["counted", "A new month."]]);
});

test("LINE saying the month is used up, when its count said otherwise, keeps the message", async () => {
  const w = world({ used: 10 });
  await w.box.month();
  w.used = 200;
  await w.box.send("U1", [text("Swimming at 4.")]);
  assert.deepEqual(w.said(), []);
  w.token();
  await w.box.send("U1", [text("Hi.")]);
  assert.deepEqual(w.said(), [["free", WAITED, "Swimming at 4.", "Hi."]]);
});

test("a plan without a limit, or a count that can't be read, never holds anything back", async () => {
  for (const w of [world({ limit: null, used: 9000 }), Object.assign(world(), { down: true })]) {
    w.token();
    const over = w.box.working("U1");
    await w.pass(70);
    assert.deepEqual(w.said(), [["free", STILL]]);
    await w.box.send("U1", [text("Ready.")]);
    await over();
    assert.deepEqual(w.said(), [["counted", "Ready."]]);
  }
});

test("many messages go in as few sendings as they fit, in order, nothing lost", async () => {
  const w = world();
  const pic = { type: "image" };
  const list = [text("1"), text("2"), pic, text("3"), text("4"), text("5"), text("6")];
  list[0].quickReply = { items: [{ type: "action", action: { type: "postback", label: "Yes", data: "tap:x:0" } }] };
  await w.box.send("U1", list);
  const [one, ...more] = w.said();
  assert.deepEqual(more, []);
  assert.equal(one.slice(1).join("\n\n").replace("image", "I"), "1\n\n2\n\nI\n\n3\n\n4\n\n5\n\n6");
  assert.equal(w.last.at(-1).quickReply.items.length, 1, "its button moved to the last");
  await w.box.send("U1", [text("a".repeat(4000)), text("b".repeat(4000)), text("c".repeat(4000)), pic, pic, pic]);
  assert.deepEqual(w.said().map((s) => s.length - 1), [5, 1]);
  assert.ok(list[0].quickReply, "what was given is not changed");
});

test("a wrong message is an error, not a reason to spend the month on it", async () => {
  const w = world();
  const real = w.box;
  const bad = create({ api: { reply: async () => { throw Object.assign(new Error("LINE: messages[0].text: May not be empty"), { status: 400 }); }, push: async () => assert.fail("not tried"), loading: async () => {}, month: async () => ({ limit: 200, used: 0 }) },
    file: path.join(dir, "bad.json"), say: async (t) => t });
  bad.heard("U1", "r");
  await assert.rejects(bad.send("U1", [text("")]), /May not be empty/);
  assert.ok(real);
});

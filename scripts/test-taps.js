// Answering with a tap (lib/taps.js): a 👍 in WhatsApp or a Yes button in
// Telegram on a message that ends on one clear offer, and options to pick from.
// A tap says what typing it as a reply to that message would, lasts across a
// restart, counts once, and never answers a card waiting beside it.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "taps-"));
process.on("exit", () => fs.rmSync(process.env.STORAGE_DIR, { recursive: true, force: true }));
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const fresh = () => { delete require.cache[require.resolve("../lib/taps")]; return require("../lib/taps"); };
const taps = fresh();

test("only one clear offer at the very end takes a tap", () => {
  assert.equal(taps.offerIn("It’s at seven. Want me to add it to your calendar?"), "Want me to add it to your calendar?");
  assert.equal(taps.offerIn("First part.\n\n[[next]]\n\nWould you like me to email Robin?"), "Would you like me to email Robin?");
  assert.equal(taps.offerIn("Shall I chase the florist?"), "Shall I chase the florist?");
  assert.equal(taps.offerIn("Done.\n\n**Want me to chase Dana?**"), "Want me to chase Dana?", "in bold");
  for (const none of ["Want me to book the 7 pm or the 8 pm?", "What time suits you?", "Want me to? It’s easy.", "Done.", "",
    "**Send this?**\n\nReply \"yes\" to send it, or \"no\" to leave it.", "Want me to add it? …"]) assert.equal(taps.offerIn(none), null, none);
});

test("a tap counts once, across a restart, and an old offer is over", () => {
  const [[yes]] = taps.buttons("Want me to add it to your calendar?");
  assert.equal(yes.text, "Yes");
  const id = yes.callback_data.split(":")[1];
  assert.ok(Buffer.byteLength(yes.callback_data) <= 64, "Telegram's limit");
  const after = fresh();
  assert.match(after.tapped(id, 0).says, /^\[replying to Closedhand's message: "Want me to add it to your calendar\?"\]\nyes$/);
  assert.equal(after.tapped(id, 0), null, "once");
  after.keep("old", { options: [{ label: "Yes", says: "yes" }], offer: "Want me to?", at: Date.now() - after.OFFER_MS - 1 });
  assert.equal(after.tapped("old", 0), null);
  assert.equal(fs.statSync(path.join(process.env.STORAGE_DIR, "chat-taps.json")).mode & 0o777, 0o600, "a poll's secret is in it");
});

test("options are a button each and say themselves; a waiting card has yes and no while it waits", () => {
  const rows = taps.buttons("Which slot?", { choices: ["Friday 9 am", "Friday 2 pm"] });
  assert.deepEqual(rows.map((r) => r.map((b) => b.text)), [["Friday 9 am"], ["Friday 2 pm"]]);
  assert.equal(taps.tapped(rows[0][0].callback_data.split(":")[1], 1).says, "Friday 2 pm");
  const card = { id: "c1", card: "**Send this to Dana?**\n\nThe rye is ready." };
  const [row] = taps.buttons("**Send this to Dana?**", { waiting: card });
  assert.deepEqual(row.map((b) => b.text), ["Yes", "No"]);
  assert.equal(taps.tapped(row[0].callback_data.split(":")[1], 0, { isOpen: () => false }), null, "answered already");
});

test("a payment and trusting a site never get a tap", () => {
  const oq = require("../lib/open-questions");
  const ctx = {}, ask = (title) => `${title}\n\nReply "yes" to go ahead, or "no" to leave it.`;
  oq.add(ctx, "u1", { card: "**Pay £40 to Larkford Rowing?**", spend: true });
  oq.add(ctx, "u1", { card: "**Let this reach heron.example?**", outbound: true });
  const send = oq.add(ctx, "u1", { card: "**Send this to Dana?**" });
  assert.equal(oq.waitingIn(ctx, "u1", ask("**Pay £40 to Larkford Rowing?**")), null);
  assert.equal(oq.waitingIn(ctx, "u1", ask("**Let this reach heron.example?**")), null);
  assert.equal(oq.waitingIn(ctx, "u1", ask("**Send this to Dana?**")), send);
  assert.equal(oq.waitingIn(ctx, "u1", "**Send this to Dana?**"), null, "not the message asking");
});

test("a yes to another offer never answers the card waiting beside it", () => {
  const Module = require("node:module"), load = Module._load;
  const ctx = { openQuestions: {} };
  Module._load = function (name, ...rest) {
    if (name === "./context") return ctx;
    try { return load.call(this, name, ...rest); } catch (e) { if (e.code === "MODULE_NOT_FOUND" && !name.startsWith(".")) return {}; throw e; }
  };
  try {
    const { routeAnswer } = require("../lib/confirmation");
    const card = require("../lib/open-questions").add(ctx, "u1", { card: "**Send this to Dana?**\n\nThe rye is ready.", platform: "whatsapp_linked", chatId: "c" });
    const route = (text) => routeAnswer("u1", "c", text, "whatsapp_linked").targets;
    assert.deepEqual(route("yes"), [card]);
    assert.deepEqual(route(taps.asReply(card.card)), [card]);
    assert.deepEqual(route(taps.asReply("Want me to add it to your calendar?")), []);
  } finally { Module._load = load; }
});

test("both apps take a tap as a turn of the chat's own", () => {
  const wa = read("lib/platforms/whatsapp-linked.js"), tg = read("lib/platforms/telegram.js");
  assert.match(wa, /!\(await yesFromCard\(m\.reactionMessage\.key\)\) && !\(await sendFromCard\(m\.reactionMessage\.key\)\)\) await yesFromOffer\(m\.reactionMessage\.key\);/);
  assert.match(wa, /else await answerAs\(key, taps\.asReply\(tap\.offer\)\);/);
  assert.match(tg, /if \(picked\) await onMessage\(\{ message_id: card\.message_id, from: q\.from, chat: card\.chat,[^\n]*text: picked\.says \}\);/);
  assert.match(tg, /checkSenderAccess\("telegram", q\.from\.id\.toString\(\), null\);\n\s*if \(!verdict\.allowed \|\| !m\[1\]\) return/);
});

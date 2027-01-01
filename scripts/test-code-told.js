// Closedhand Code's news in the chat, and where an answer to it goes
// (lib/code-told.js): a yes or no to the job, other words to the job when they
// are for it, everything else to the chat as ever.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const at = (f) => path.join(__dirname, "..", f);
const stub = (f, exports) => { const id = require.resolve(at(f)); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const talk = [];
stub("lib/storage.js", { saveStore() {} });
stub("lib/conversation.js", { getConversation: () => talk });
// Both need the packages, which GitHub's checks run without.
stub("lib/tools/handlers.js", {});
stub("lib/mcp.js", {});
const told = require(at("lib/code-told.js")), ctx = require(at("lib/context.js")), open = require(at("lib/open-questions.js"));
const ME = "user-1";
const PUSH = { what: "asks", kind: "permission", id: "per_1", session: "ses_1", project: "Shop", title: "Add a basket", action: "shell", resources: ["git push origin main"] };
const two = (a, b) => [a, b].map((v) => ({ value: v, label: v, description: "" }));
const PLAN = { what: "asks", kind: "form", id: "frm_1", session: "ses_1", project: "Shop", plan: true, text: "1. Add a page.", fields: [{ key: "q0", ask: "Go ahead?", type: "string", own: true, options: two("進める", "まだ") }] };
const COLOUR = { ...PLAN, plan: false, text: "", fields: [{ ...PLAN.fields[0], ask: "Which colour?", options: two("Red", "Blue") }] };
const DONE = { what: "finished", session: "ses_1", project: "Shop", title: "Add a basket", text: "The basket works. Shall I push it?" };
let asked;
const send = async (body) => { asked.push(body); return { passed: true }; };
const say = async (news, o = {}) => {
  const got = await told.tell(ME, news, { load: async () => ({}), db: { from: () => ({ select: () => ({ eq: async () => ({ data: [{ platform: "telegram", platform_user_id: "7" }] }) }) }) },
    proactive: { introduced: () => o.introduced !== false, deliverUnprompted: async (_u, _s, _l, textFor, how) => { assert.equal(how.theirs, true); if (o.nowhere) return false; talk.push({ role: "assistant", content: textFor() }); return true; } } });
  return got;
};
beforeEach(() => { talk.length = 0; asked = []; ctx.openQuestions = {}; told.forget(ME); });

test("a command waits as a card like any other, and its buttons find it", async () => {
  assert.equal(await say(PUSH), true);
  const text = talk[0].content;
  assert.match(text, /^\*\*Closedhand Code is waiting in Shop\*\*\nThis is for "Add a basket"\.\nYour yes is needed to run this command:\n\n```\ngit push origin main\n```\n\nReply "yes" to let it, or "no" to stop it\.$/);
  assert.equal(open.waitingIn(ctx, ME, text).kind, "code");
  assert.deepEqual(await told.pass(open.of(ctx, ME)[0].code, true, "", send), "OK, Closedhand Code is going ahead.");
  assert.deepEqual(asked, [{ session: "ses_1", kind: "permission", id: "per_1", yes: true, text: "" }]);
  told.over(ME, ["per_1"]);
  assert.deepEqual(open.of(ctx, ME), [], "answered elsewhere, no card is left");
});

test("no card is left when it reached nobody", async () => {
  assert.deepEqual([await say(PUSH, { nowhere: true }), await say(PUSH, { introduced: false }), open.of(ctx, ME)], [false, false, []]);
});

test("a yes to a plan is its first answer and a no its second, whatever language they are in", async () => {
  await say(PLAN);
  const { code } = open.of(ctx, ME)[0];
  await told.pass(code, true, "", send); await told.pass(code, false, "", send);
  assert.deepEqual(asked.map((a) => a.answer), [{ q0: "進める" }, { q0: "まだ" }]);
  assert.equal(await told.takes(ME, "use less red", { about: async () => true, send }), "Passed on to Closedhand Code.");
  assert.deepEqual(asked[2].answer, { q0: "use less red" });
  assert.deepEqual(open.of(ctx, ME), []);
});

test("a question is answered by its number, its words or their own, with no LLM for the first two", async () => {
  const never = async () => assert.fail("not asked");
  for (const [words, want] of [["2", "Blue"], ["red", "Red"]]) { await say(COLOUR); await told.takes(ME, words, { about: never, send }); assert.deepEqual(asked.at(-1).answer, { q0: want }); }
  await say(COLOUR); await told.takes(ME, "a dark green", { about: async () => true, send });
  assert.deepEqual(asked.at(-1).answer, { q0: "a dark green" });
});

test("several questions take a number each, in order, or one reply in their own words for all", async () => {
  const both = { ...COLOUR, fields: [COLOUR.fields[0], { ...COLOUR.fields[0], key: "q1", ask: "Which pages?", type: "multiselect", options: two("Home", "Shop") }] };
  const never = async () => assert.fail("not asked");
  await say(both); assert.match(talk[0].content, /1\. Red\n2\. Blue\n\nWhich pages\?\n1\. Home\n2\. Shop\n\nReply with a number for each, in order, or in your own words\.$/);
  await told.takes(ME, "2, 1", { about: never, send });
  await say(both); await told.takes(ME, "blue, on both pages", { about: async () => true, send });
  await say({ ...both, fields: [both.fields[1]] }); await told.takes(ME, "1 and 2", { about: never, send });
  assert.deepEqual(asked.map((a) => a.answer), [{ q0: "Blue", q1: ["Home"] }, { q0: "blue, on both pages", q1: ["blue, on both pages"] }, { q1: ["Home", "Shop"] }]);
  await say({ ...COLOUR, fields: [{ ...COLOUR.fields[0], own: false }] });
  assert.equal(await told.takes(ME, "green", { about: async () => true, send }), "Reply with the number of your answer.");
  assert.equal(asked.length, 3, "nothing that can't be picked is passed on");
  await say({ ...COLOUR, fields: [{ ...COLOUR.fields[0], type: "external" }] });
  assert.match(talk.at(-1).content, /Answer in Closedhand Code on your Mac\.$/);
});

test("a yes to what a finished job asks goes to the job, and other talk stays in the chat", async () => {
  await say(DONE);
  assert.equal(await told.takes(ME, "what's the weather tomorrow?", { about: async () => false, send }), null);
  assert.deepEqual(asked, []);
  await told.takes(ME, "yes", { about: async () => true, send });
  assert.deepEqual(asked, [{ session: "ses_1", kind: "message", text: "yes" }]);
  assert.deepEqual(talk.slice(-2).map((m) => m.content), ["yes", "Passed on to Closedhand Code."]);
});

test("later in the talk only a reply to the message itself goes to the job", async () => {
  await say(DONE);
  const text = talk[0].content;
  talk.push({ role: "user", content: "hi" }, { role: "assistant", content: "Hello!" });
  assert.equal(await told.takes(ME, "yes", { about: async () => assert.fail("not asked"), send }), null);
  await told.takes(ME, `[replying to Closedhand's message: "${text.slice(0, 60)}"]\npush it`, { send });
  assert.deepEqual(asked, [{ session: "ses_1", kind: "message", text: "push it" }]);
});

test("a slip for yes, a command and nothing at all are never taken as an answer", async () => {
  await say(PUSH);
  for (const words of ["tes", "/clear", "  "]) assert.equal(await told.takes(ME, words, { about: async () => true, send }), null);
  assert.deepEqual(asked, []);
});

test("what could not be passed on says so", async () => {
  const entry = { news: PUSH };
  assert.equal(await told.pass(entry, true, "", async () => ({ passed: false })), "Closedhand Code isn't waiting for that any more.");
  assert.equal(await told.pass(entry, true, "", async () => ({ error: "Answer on your Mac instead." })), "Closedhand Code didn't get that: Answer on your Mac instead.");
});

test("the yes, the no and everything else go through the chat's own answers", async () => {
  const { handleConfirmation, routeAnswer, dropPending } = require(at("lib/confirmation.js"));
  stub("lib/dashboard-call.js", { dashboardCall: async (_m, where, body) => { assert.equal(where, "/api/closedhand-code/reply"); asked.push(body); return { passed: true }; } });
  await say(PUSH);
  assert.equal(await handleConfirmation(ME, "7", "No", { platform: "telegram" }), "OK, Closedhand Code won't.");
  assert.equal(asked[0].yes, false);
  await say(PUSH);
  assert.equal(await dropPending(ME, "moved_on", { platform: "telegram", chatId: "7" }), null, "another message leaves it waiting");
  assert.equal(open.of(ctx, ME).length, 1);
  assert.equal(routeAnswer(ME, "7", "yes", "telegram").targets.length, 0, "a yes after that is the chat's");
  assert.equal(routeAnswer(ME, "7", `[replying to Closedhand's message: "${talk.at(-1).content.slice(0, 60)}"]\nyes`, "telegram").targets.length, 1, "but not one to the card itself");
});

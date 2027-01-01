// When Closedhand Code's news goes to the person's chat app
// (webapp/code-watch.js): a job that ended or needs them while they are away,
// and never one they are watching.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createCodeWatch } = require("../webapp/code-watch");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function setUp(t, o = {}) {
  const sessions = { ses_1: { id: "ses_1", title: "Add a basket", location: { directory: "/Users/sam/Shop" }, time: { busy: 1, idle: 2 } }, ...o.sessions };
  const open = { permission: [], form: [] }, news = [], over = [], s = { touched: 1e9, front: null, covered: false, ...o.state };
  const watch = createCodeWatch({ times: { finish: 20, ask: 30, again: 15, away: 90, unanswered: 150 }, untouched: async () => s.touched, inFront: () => s.front, inTerminal: async () => !!s.terminal, covered: async () => s.covered,
    tell: async (n) => { news.push(n); return s.reaches !== false; }, over: (ids) => over.push(...ids),
    ask: async (_, where) => {
      const [, id, what] = /^\/api\/session\/(\w+)(?:\/(\w+))?$/.exec(where);
      return { data: !what ? sessions[id] : what === "message" ? o.messages || [{ type: "idle" }, { type: "assistant", content: [{ type: "text", text: "The basket works." }] }, { type: "user", text: "Add a basket" }, { type: "assistant", content: [{ type: "text", text: "older" }] }] : open[what].filter((q) => q.sessionID === id) };
    } });
  t.after(() => watch.stop());
  const ends = (how = "succeeded", data = {}) => { watch.on({ type: "session.execution.started", data: { sessionID: "ses_1" } }); watch.on({ type: "session.execution." + how, data: { sessionID: "ses_1", ...data } }); };
  const asks = (q) => { open.permission.push(q); watch.on({ type: "permission.asked", data: q }); };
  return { watch, sessions, open, news, over, s, ends, asks };
}
const PUSH = { id: "per_1", sessionID: "ses_1", action: "shell", resources: ["git push"] };

test("a job that ends while they are away is told once, with what it said last", async (t) => {
  const c = setUp(t);
  c.ends();
  await pause(70);
  assert.deepEqual(c.news, [{ what: "finished", session: "ses_1", project: "Shop", title: "Add a basket", text: "The basket works." }]);
});

test("one that failed says why, and one they stopped says nothing", async (t) => {
  const c = setUp(t), d = setUp(t);
  c.ends("failed", { error: { type: "provider", message: "This month is used up." } });
  d.ends("interrupted");
  await pause(70);
  assert.deepEqual([c.news[0].what, c.news[0].error, d.news], ["stopped", "This month is used up.", []]);
});

test("watched to its end, it is no news; with the page behind another window or the Mac left alone, it is", async (t) => {
  const seen = { ses_1: { id: "ses_1", location: { directory: "/a/Shop" }, time: { busy: 1, idle: 2, viewed: 2 } } };
  const there = setUp(t, { sessions: seen, state: { touched: 0, front: true } }), behind = setUp(t, { sessions: seen, state: { touched: 0, front: false } }), left = setUp(t, { sessions: seen, state: { touched: 1e9, front: true } });
  const terminal = setUp(t, { state: { touched: 0, terminal: true } });
  for (const c of [there, behind, left, terminal]) c.ends();
  await pause(120);
  assert.deepEqual([there.news.length, behind.news.length, left.news.length, terminal.news.length], [0, 1, 1, 0]);
});

test("what they answered already is not said again above the next question", async (t) => {
  const say = (text) => ({ type: "assistant", content: [...(text ? [{ type: "text", text }] : []), { type: "tool", name: "question" }] });
  const c = setUp(t, { messages: [say(""), say("The plan."), { type: "user", text: "Add a basket" }] }), d = setUp(t, { messages: [say("The plan."), { type: "user", text: "Add a basket" }] });
  for (const x of [c, d]) x.ends();
  await pause(50);
  assert.deepEqual([c.news[0].text, d.news[0].text], ["", "The plan."]);
});

test("nothing for a helper's own end, a job at work again, or one its helper still works for", async (t) => {
  const helper = { id: "ses_2", parentID: "ses_1", location: { directory: "/a/Shop" }, time: { busy: 1, idle: 2 } };
  const c = setUp(t, { sessions: { ses_2: helper } });
  c.watch.on({ type: "session.execution.started", data: { sessionID: "ses_2" } });
  c.ends();
  await pause(50);
  assert.deepEqual(c.news, [], "its helper is still at it");
  c.watch.on({ type: "session.execution.succeeded", data: { sessionID: "ses_2" } });
  await pause(50);
  assert.deepEqual(c.news, []);
  c.ends(); c.watch.on({ type: "session.execution.started", data: { sessionID: "ses_1" } });
  await pause(50);
  assert.deepEqual(c.news, [], "at work again");
});

test("a command that waits is told, can be answered for a day, and is over once answered anywhere", async (t) => {
  const c = setUp(t);
  c.asks(PUSH);
  assert.equal(c.watch.waits(), false);
  await pause(80);
  assert.deepEqual(c.news, [{ what: "asks", kind: "permission", id: "per_1", session: "ses_1", project: "Shop", title: "Add a basket", action: "shell", resources: ["git push"] }]);
  assert.equal(c.watch.waits(), true);
  c.watch.on({ type: "permission.replied", data: { sessionID: "ses_1", requestID: "per_1" } });
  assert.deepEqual([c.over, c.watch.waits()], [["per_1"], false]);
});

test("answered on the Mac first, it is never told; someone using the Mac is given time to read", async (t) => {
  const c = setUp(t), d = setUp(t, { state: { touched: 0, front: true } });
  c.asks(PUSH); c.open.permission.length = 0;
  d.asks(PUSH);
  await pause(90);
  assert.deepEqual([c.news, d.news], [[], []]);
  await pause(140);
  assert.equal(d.news.length, 1, "left waiting long enough, they are told all the same");
});

test("a plan's question carries the plan, and a phone OpenCode tells itself is not told twice", async (t) => {
  const o = { sessions: { ses_1: { id: "ses_1", agent: "Plan", title: "Basket", location: { directory: "/a/Shop" } } } }, c = setUp(t, o), d = setUp(t, { ...o, state: { covered: true } });
  const form = { id: "frm_1", sessionID: "ses_1", fields: [{ key: "q0", title: "Plan", description: "Go ahead?", type: "string", custom: true, options: [{ value: "Go ahead", label: "Go ahead" }, { value: "Not yet", label: "Not yet" }] }] };
  for (const x of [c, d]) { x.open.form.push(form); x.watch.on({ type: "form.created", data: { form } }); }
  await pause(80);
  assert.equal(c.news[0].plan, true);
  assert.equal(c.news[0].text, "The basket works.");
  assert.deepEqual(c.news[0].fields, [{ key: "q0", ask: "Go ahead?", type: "string", own: true, options: [{ value: "Go ahead", label: "Go ahead", description: "" }, { value: "Not yet", label: "Not yet", description: "" }] }]);
  assert.deepEqual(d.news, []);
  const choice = { ...form, id: "frm_2", fields: [{ ...form.fields[0], title: "Colour", description: "Red or blue?" }] };
  c.open.form.push(choice); c.watch.on({ type: "form.created", data: { form: choice } });
  await pause(80);
  assert.equal(c.news[1].plan, false, "a choice of two on the way to a plan is not the plan");
  c.watch.on({ type: "form.replied", data: { id: "frm_1", sessionID: "ses_1", answer: { q0: "Go ahead" } } });
  assert.equal(c.watch.answered("ses_1").said, "Go ahead");
  assert.deepEqual(c.over, ["frm_1"]);
});

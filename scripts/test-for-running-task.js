// A message about a task still running goes to that task, and a task dropped at
// its question says what it had already done. Both on invented people: a
// message once went to a second task while the first finished what it
// corrected, and the second said nothing had changed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const fake = (rel, exports) => { const p = path.join(root, "lib", rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };

let tasks = [], answer = "1", asked = [], noted = [], note = { success: true };
fake("agents-store.js", { getActiveTasks: async () => tasks });
fake("llm.js", { getInternalClient: () => ({ model: "m", client: {} }) });
fake("task-model.js", { modelCall: async (_, p) => { asked.push(p.messages[0].content); if (answer === "down") throw new Error("provider down"); return { content: [{ type: "text", text: answer }] }; } });
fake("tools/handlers.js", { handleInternalTool: async (name, input) => { noted.push([name, input]); return note; } });
const f = require("../lib/for-running-task");
const who = { userId: "u1", store: {}, lastAssistant: "On it." };

test("only running tasks are weighed, and nothing is asked when there are none", async () => {
  tasks = [{ id: "done", status: "completed", goal: "Find a dentist" }, { id: "asks", status: "awaiting_confirmation", goal: "Send the note" }];
  assert.equal(await f.taskFor({ ...who, userMessage: "make it five people" }), null);
  assert.equal(asked.length, 0, "a message with no task running waits for nothing");
  tasks.push({ id: "a", status: "running", goal: "Move the table at The Heron to 18:30" }, { id: "b", status: "pending", goal: "Compare broadband" });
  assert.equal((await f.taskFor({ ...who, userMessage: "18:30 is too early, what else is there?" })).id, "a");
  assert.match(asked.at(-1), /1\. Move the table at The Heron to 18:30\n2\. Compare broadband/);
  assert.doesNotMatch(asked.at(-1), /dentist|Send the note/);
});

test("no, no answer or a number that is not there leaves the message to the chat", async () => {
  const warn = console.warn; console.warn = () => {};
  try { for (answer of ["0", "7", "", "neither", "down"]) assert.equal(await f.taskFor({ ...who, userMessage: "what's the weather" }), null, answer); }
  finally { console.warn = warn; answer = "1"; }
});

test("the task is told in the person's words; one that finished meanwhile leaves it to the chat", async () => {
  assert.match(await f.passOn("u1", { id: "a" }, "18:30 is too early"), /^Got it\./);
  assert.deepEqual(noted, [["agent_note", { _userId: "u1", task_id: "a", note: "18:30 is too early" }]]);
  note = { error: "That task is no longer running." };
  assert.equal(await f.passOn("u1", { id: "a" }, "18:30 is too early"), null);
});

test("the chat asks before anything new starts, and says so in the conversation", () => {
  const engine = read("lib/engine.js");
  const at = engine.indexOf("const forTask = fileData ? null : await (early ? early.taskFor :");
  assert.ok(at > 0 && at < engine.indexOf("waitMet = THOUGHT; continue;"), "before the hand-over to a new task");
  assert.match(engine.slice(at, at + 700), /if \(passed\) \{[\s\S]*conversation\.push\(\{ role: "assistant", content: passed \}\);[\s\S]*return passed;/);
  assert.match(read("lib/agents.js"), /Do not go on with a step it makes wrong; when it leaves something for them to choose, change nothing more and give them the choices as your answer\./);
});

test("a task dropped at its question leaves what it had done with the reply", () => {
  const src = read("lib/confirmation.js"), from = src.indexOf("function leftBehind(q)"), box = {};
  vm.runInNewContext(src.slice(from, src.indexOf("\n}\n", from) + 3) + "this.leftBehind = leftBehind;", box);
  const said = box.leftBehind({ isAgent: true, goal: "Move the table at The Heron to 18:30", messages: [
    { role: "assistant", content: [{ type: "tool_use", id: "1", name: "sandbox_browse", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: '{"outline":"You have changed your booking: Thursday 14 January at 18:30"}' }] }] });
  assert.match(said, /THE TASK BEHIND IT STOPPED THERE: "Move the table at The Heron to 18:30"/);
  assert.match(said, /never call something unchanged without looking/);
  assert.match(said, /<quoted>\n[^]*You have changed your booking: Thursday 14 January at 18:30/);
  assert.equal(box.leftBehind({ goal: "x", messages: [] }), "", "the chat's own card has no task behind it");
  assert.match(src, /\+ cards\.map\(leftBehind\)\.join\(""\);/);
});

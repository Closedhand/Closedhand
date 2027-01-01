// A connected app that does not say what its tools do: a look-up runs without
// a question, whatever it is called, and anything else still asks first.
// Run: node --test scripts/test-looks-only.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const asked = [];
let answer = "";
const realLoad = Module._load;
Module._load = function (id, ...rest) {
  if (id === "./llm") return { getInternalClient: () => ({ client: {}, model: "m" }) };
  if (id === "./task-model") return { modelCall: async (_c, params) => { asked.push(params); if (answer instanceof Error) throw answer; return { content: [{ type: "text", text: answer }] }; } };
  return realLoad.call(this, id, ...rest);
};
const mcp = require("../lib/mcp-client");
const looks = require("../lib/looks-only");

// Tools as lib/user-mcp.js keeps them: under the name the LLM is given.
const asKept = (tools) => mcp.modelToolNames("garden", tools).map((name, i) => ({ ...tools[i], originalName: tools[i].name, name }));

test("a tool is judged by the app's own name for it, not the one the LLM is given", () => {
  const [get, list, send, make] = asKept([{ name: "get_event" }, { name: "listFiles" }, { name: "send_mail" }, { name: "create_event" }]);
  assert.match(get.name, /^umcp_garden_/);
  assert.deepStrictEqual([get, list, send, make].map(mcp.isDestructive), [false, false, true, true]);
});

test("a look-up with an unusual name stops asking once its description is read, and the rest go on asking", async () => {
  const tools = asKept([
    { name: "what_needs_watering", description: "Which plants are due" }, { name: "water_plant", description: "Logs a watering" },
    { name: "get_plants" }, { name: "send_reminder", description: "Only looks" },
    { name: "tidy", description: "Only looks", annotations: { readOnlyHint: false } }, { name: "prune", annotations: { destructiveHint: true } },
  ]);
  assert.equal(mcp.isDestructive(tools[0]), true, "asks until it is known");
  asked.length = 0; answer = "1: looks\n2: changes";
  await looks.mark(tools, { userId: "u" });
  assert.equal(asked.length, 1);
  const sent = asked[0].messages[0].content;
  assert.match(sent, /^1\. what_needs_watering: Which plants are due\n2\. water_plant: Logs a watering$/, "only the ones nothing else settles are put to the LLM");
  assert.deepStrictEqual(tools.map(mcp.isDestructive), [false, true, false, true, true, true]);
  // Opened again: known already.
  const again = asKept([{ name: "what_needs_watering", description: "Which plants are due" }]);
  await looks.mark(again, { userId: "u" });
  assert.equal(asked.length, 1);
  assert.equal(mcp.isDestructive(again[0]), false);
  // Its description changed: read afresh.
  answer = "1: changes";
  const changed = asKept([{ name: "what_needs_watering", description: "Waters whatever is due" }]);
  await looks.mark(changed, { userId: "u" });
  assert.equal(asked.length, 2);
  assert.equal(mcp.isDestructive(changed[0]), true);
});

test("an answer that is not plain, or no answer, leaves the tool asking", async () => {
  for (const [n, a] of ["All of them", "1: looks? No, it can change things", "2: looks", "1: looks\n2: looks", "", new Error("busy")].entries()) {
    answer = a;
    const tools = asKept([{ name: `what_owed_${n}`, description: "Who owes what" }]);
    const quiet = console.error; console.error = () => {};
    await looks.mark(tools, { userId: "u" });
    console.error = quiet;
    assert.equal(mcp.isDestructive(tools[0]), true, String(a));
    assert.equal(tools[0].looksOnly, undefined, "and is looked at again next time");
  }
  assert.deepStrictEqual(looks.verdicts("1: looks\n2. Changes.\n\n3: looks\n", 3), [true, false, true]);
});

test("the check runs behind the turn, never in front of it", () => {
  const src = fs.readFileSync(path.join(__dirname, "../lib/user-mcp.js"), "utf8");
  assert.match(src, /\n {2}sortTools\(userId\);\n {2}return cachedTools\(userId\);\n\}/);
  assert.match(src, /\n {2}require\("\.\/looks-only"\)\.mark\(tools, \{ userId \}\)\.finally/);
});

// Taking back one of a project's instructions, or ticking off something
// listed as open, from chat (lib/tools/handlers.js project_update), as the
// project's page lets them. Invented data.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const project = { id: "p1", emoji: "🏡", name: "House move", status: "active", instructions: "Keep the van under 900\nUse the Leeds address", state: { open: ["Book the van", "Tell the bank"] }, context: [] };
let patched = null;
const stub = (rel, exports) => { const key = require.resolve(rel); require.cache[key] = { id: key, filename: key, loaded: true, exports }; };
stub("../lib/projects", {
  find: async () => project, turnOf: () => null, warm: async () => [project],
  update: async (userId, id, patch) => { patched = patch; return { project }; },
});
const Module = require("node:module");
const load = Module._load;
const empty = new Proxy(function () {}, { get: (t, k) => (k === "__esModule" ? false : empty), apply: () => empty, construct: () => empty });
Module._load = function (req) {
  try { return load.apply(this, arguments); } catch (e) {
    if (e.code === "MODULE_NOT_FOUND" && !/^[./]/.test(req)) return empty;
    throw e;
  }
};
const { handleInternalTool } = require("../lib/tools/handlers");
const tool = (input) => handleInternalTool("project_update", { _userId: "user-1", project: "House move", ...input });

test("an instruction is taken back by its words, and an open item ticked off", async () => {
  patched = null;
  assert.ok(!(await tool({ remove_instruction: "Use the Leeds address." })).error, "its words with a full stop still match");
  assert.equal(patched.remove_instruction, "Use the Leeds address");
  patched = null;
  assert.ok(!(await tool({ remove_instruction: "leeds" })).error);
  assert.equal(patched.remove_instruction, "Use the Leeds address");
  patched = null;
  assert.ok(!(await tool({ close_open: "book the van" })).error);
  assert.equal(patched.close_open, "Book the van");
});

test("words that match nothing, or more than one line, change nothing and say what there is", async () => {
  patched = null;
  const none = await tool({ remove_instruction: "budget" });
  assert.match(none.error, /No one instruction/);
  assert.deepEqual(none.instructions, ["Keep the van under 900", "Use the Leeds address"]);
  const two = await tool({ close_open: "the" });
  assert.match(two.error, /Nothing open/);
  assert.equal(patched, null);
});

test("the project record drops exactly that line", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../lib/projects.js"), "utf8");
  assert.match(src, /patch\.remove_instruction\) set\.instructions = lines/);
  assert.match(src, /patch\.close_open\) set\.state = /);
});

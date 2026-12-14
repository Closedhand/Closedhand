// A change to a page is an edit of that page: only the changed text is sent,
// all or nothing, and reading the page brings the tool that edits it.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { applyEdits, READ_NOTE } = require("../lib/page-edits");

const PAGE = "| Date | Flight | From | To |\n|---|---|---|---|\n| 14 Jan | SA101 | London | Lisbon |\n| 9 May | SA220 | London | Porto |";

test("an edit adds a row where it belongs and leaves the rest as it was", () => {
  const out = applyEdits(PAGE, [{ old_text: "| 14 Jan | SA101 | London | Lisbon |\n", new_text: "| 14 Jan | SA101 | London | Lisbon |\n| 3 Mar | SA123 | Leeds | Oslo |\n" }]);
  assert.equal(out.content, "| Date | Flight | From | To |\n|---|---|---|---|\n| 14 Jan | SA101 | London | Lisbon |\n| 3 Mar | SA123 | Leeds | Oslo |\n| 9 May | SA220 | London | Porto |");
});

test("edits apply in order, and an empty new_text removes", () => {
  const out = applyEdits(PAGE, [{ old_text: "SA220", new_text: "SA221" }, { old_text: "| 14 Jan | SA101 | London | Lisbon |\n", new_text: "" }]);
  assert.equal(out.content, "| Date | Flight | From | To |\n|---|---|---|---|\n| 9 May | SA221 | London | Porto |");
});

test("text not on the page, or on it twice, changes nothing and says how to fix it", () => {
  assert.match(applyEdits(PAGE, [{ old_text: "SA999", new_text: "x" }]).error, /not on the page\. Copy it exactly from agent_report_read\. Nothing was changed\./);
  assert.match(applyEdits(PAGE, [{ old_text: "London", new_text: "Paris" }]).error, /more than once\. Include more of the text around it/);
  const second = applyEdits(PAGE, [{ old_text: "SA220", new_text: "SA221" }, { old_text: "SA999", new_text: "x" }]);
  assert.match(second.error, /^Edit 2: /, "says which edit");
  assert.equal(second.content, undefined, "the first edit is not kept on its own");
  assert.match(applyEdits(PAGE, [{ old_text: "", new_text: "x" }]).error, /has no old_text/);
});

test("the update tool takes edits, saves only once all apply, and keeps the whole-page way", () => {
  const defs = read("lib/tools/definitions.js");
  const tool = defs.slice(defs.indexOf('name: "agent_report_update"'), defs.indexOf("// --- Automations ---"));
  assert.match(tool, /edits: \{ type: "array"/);
  assert.match(tool, /new_content: \{ type: "string"/);
  assert.doesNotMatch(tool, /required: \["new_content"\]/, "a change to part of it sends no whole page");
  assert.match(tool, /Pass edits for a change to part of it/);
  const body = read("lib/tools/handlers.js");
  const update = body.slice(body.indexOf('case "agent_report_update": {'), body.indexOf("// --- Automations ---", body.indexOf('case "agent_report_update": {')));
  assert.match(update, /require\("\.\.\/page-edits"\)\.applyEdits\(before, toolInput\.edits\)/);
  assert.ok(update.indexOf("if (revised.error) return { error: revised.error };") < update.indexOf('.from("reports")\n          .update('), "an edit that cannot apply saves nothing");
});

test("a page read says to change it now with what the chat holds, and offer any wider check after", () => {
  assert.match(READ_NOTE, /edit it now \(agent_report_update with edits\) using what this conversation already holds/);
  assert.match(READ_NOTE, /offer to check; do not check now/);
  assert.match(read("lib/tools/handlers.js"), /content: report\.content, answer: run\?\.result \|\| undefined, to_change_it: require\("\.\.\/page-edits"\)\.READ_NOTE \}/);
});

test("reading a page brings the tool that changes it, in chat and in a background task", () => {
  const { INTERNAL_TOOLS } = require("../lib/tools/definitions");
  const def = (n) => INTERNAL_TOOLS.find((t) => t.name === n);
  assert.deepEqual(def("agent_report_read").comesWith, ["agent_report_update"]);
  assert.deepEqual(def("agent_report_update").comesWith, ["agent_report_read"]);
  for (const t of INTERNAL_TOOLS) for (const n of t.comesWith || []) assert.ok(def(n), `${t.name} comes with ${n}, which exists`);
  assert.match(read("lib/engine.js"), /INTERNAL_TOOLS\.find\(\(t\) => t\.name === result\.name\)\?\.comesWith\) \|\| \[\]\) loadedTools\.add\(also\);/);
  const { announceReached } = require("../lib/announced-tools");
  const defOf = (n) => (def(n) ? { name: n, description: "", input_schema: {} } : null);
  const out = announceReached([
    { role: "assistant", content: [{ type: "tool_use", name: "get_tool_details", input: { tool_name: "agent_report_read" } }] },
    { role: "user", content: [{ type: "tool_result" }] },
  ], [{ name: "get_tool_details" }], defOf);
  const added = out[2].content.map((b) => b.tool.definition.name).sort();
  assert.deepEqual(added, ["agent_report_read", "agent_report_update"]);
});

test("a message about a page loads the page tools with the first call", () => {
  assert.match(read("lib/engine.js"), /words: \/\\b\(agents\?\|tasks\?\|reports\?\|pages\?\|findings/);
});

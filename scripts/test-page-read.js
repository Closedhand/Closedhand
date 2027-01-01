// Closedhand reads and changes its own pages through the real tool: reading one
// gave back another tool's answer, never the page, so a page was "redone" from
// memory and went back to an old version of itself (2026-12-21). Invented pages.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const page = { id: "p1", user_id: "u1", task_id: null, title: "Allotment form", content: "Name: Sam\nPlot: to confirm", updated_at: "2026-12-01T00:00:00Z" };
const table = () => {
  let change = null;
  const q = { select: () => q, eq: () => q, not: () => q, order: () => q, limit: () => q, update: (v) => { change = v; return q; },
    then: (ok, no) => Promise.resolve().then(() => { if (change) Object.assign(page, change); return { data: change ? null : [{ ...page }], error: null }; }).then(ok, no) };
  return q;
};
const stub = (rel, exports) => { const key = require.resolve(rel); require.cache[key] = { id: key, filename: key, loaded: true, exports }; };
stub("../user-store", { supabase: { from: table }, UserStore: {} });
stub("../lib/dashboard-links", { reportUrl: async () => "https://example.test/page/p1" });
stub("../lib/term-meanings", { withMeanings: async (text) => text });
const load = Module._load;
const empty = new Proxy(function () {}, { get: (t, k) => (k === "__esModule" ? false : empty), apply: () => empty, construct: () => empty });
Module._load = function (req) {
  try { return load.apply(this, arguments); } catch (e) { if (e.code === "MODULE_NOT_FOUND" && !/^[./]/.test(req)) return empty; throw e; }
};
const { handleInternalTool } = require("../lib/tools/handlers");
const use = (name, input) => handleInternalTool(name, { _userId: "u1", _platform: "web", report_id: "p1", ...input });

test("reading a page gives the page", async () => {
  const read = await use("agent_report_read");
  assert.equal(read.content, "Name: Sam\nPlot: to confirm");
  assert.equal(read.title, "Allotment form");
  assert.equal(read.approved, undefined, "never another tool's answer");
});

test("a page is written whole only once it has been read as it stands", async () => {
  page.content = "Name: Sam\nPlot: 10 rods"; // changed since, on its own page
  const refused = await use("agent_report_update", { new_content: "Name: Sam\nPlot: ?\nPhone: 555" });
  assert.match(refused.error, /had not been read as it stands now/);
  assert.equal(refused.content, "Name: Sam\nPlot: 10 rods", "with the page, to change it from");
  assert.equal(page.content, "Name: Sam\nPlot: 10 rods", "and nothing lost");
  const edited = await use("agent_report_update", { edits: [{ old_text: "10 rods", new_text: "12 rods" }] });
  assert.equal(edited.error, undefined); assert.equal(page.content, "Name: Sam\nPlot: 12 rods");
  await use("agent_report_update", { new_content: "Name: Sam Fixture\nPlot: 12 rods" });
  assert.equal(page.content, "Name: Sam Fixture\nPlot: 12 rods", "known, it can be");
});

test("each tool has code of its own: none falls into one that never names it", () => {
  const src = fs.readFileSync(path.join(__dirname, "../lib/tools/handlers.js"), "utf8");
  const at = src.indexOf('case "agent_report_read":');
  assert.match(src.slice(at, at + 80), /case "agent_report_read":\n\s*case "agent_report_update": \{/);
  const approve = src.indexOf('case "plan_changes": {');
  assert.doesNotMatch(src.slice(src.lastIndexOf("}\n", approve), approve), /case "/, "nothing else is answered with a plan's yes");
});

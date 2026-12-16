// Deleting a page or a goal from chat (lib/tools/handlers.js page_delete and
// goal_delete), as the page's own Delete and the dashboard's do, against an
// in-memory database. Chat could make both but delete neither, so a person
// asking was sent to the dashboard. Invented data.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const tables = { reports: [], datasets: [], goals: [] };
const removed = [];
function query(table) {
  const where = [];
  let del = false;
  const rows = () => tables[table].filter((r) => where.every(([k, v]) => r[k] === v));
  const q = {
    select() { return q; },
    delete() { del = true; return q; },
    eq(k, v) { where.push([k, v]); return q; },
    then(ok, bad) {
      const hit = rows();
      if (del) tables[table] = tables[table].filter((r) => !hit.includes(r));
      return Promise.resolve({ data: del ? null : hit.map((r) => ({ ...r })), error: null }).then(ok, bad);
    },
  };
  return q;
}
const supabase = { from: query, storage: { from: () => ({ remove: async (keys) => { removed.push(...keys); return { error: null }; } }) } };
const stub = (rel, exports) => { const key = require.resolve(rel); require.cache[key] = { id: key, filename: key, loaded: true, exports }; };
stub("../user-store", { supabase });
stub("../lib/db", { supabase });
// CI's checks install no packages: one the handlers load stands in as an
// empty stub, as nothing here uses it.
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
const tool = (name, input) => handleInternalTool(name, { _userId: "user-1", ...input });
const ID = (n) => `${n}0000000-0000-4000-8000-000000000000`;

test("a page asked about by its title is deleted, with the pictures kept on it, and only that person's", async () => {
  tables.reports = [
    { id: ID(1), user_id: "user-1", title: "Lisbon trip plan", content: "Day one\n\n![](map.png)", dataset_id: null, created_at: "2026-12-01" },
    { id: ID(2), user_id: "user-1", title: "Garden budget", content: "x", dataset_id: null, created_at: "2026-12-02" },
    { id: ID(3), user_id: "user-2", title: "Lisbon trip plan", content: "theirs", dataset_id: null, created_at: "2026-12-03" },
  ];
  removed.length = 0;
  const gone = await tool("page_delete", { title: "lisbon trip plan" });
  assert.equal(gone.success, true, gone.error);
  assert.deepEqual(tables.reports.map((r) => r.id), [ID(2), ID(3)], "another person's page of the same name stays");
  assert.deepEqual(removed, [require("../lib/page-media").partKey("user-1", ID(1), "map.png")]);
  assert.match((await tool("page_delete", { title: "Lisbon" })).error, /No page is called/);
});

test("a page named by its link must carry the title the person confirmed", async () => {
  tables.reports = [{ id: ID(4), user_id: "user-1", title: "Garden budget", content: "x", dataset_id: null }];
  assert.match((await tool("page_delete", { page: `https://example.test/page/${ID(4)}`, title: "Lisbon trip plan" })).error, /called "Garden budget"/);
  assert.equal(tables.reports.length, 1);
  assert.equal((await tool("page_delete", { page: `https://example.test/page/${ID(4)}`, title: "Garden budget" })).success, true);
  assert.equal(tables.reports.length, 0);
});

test("two pages of one title are asked about, and a table's page goes with its table", async () => {
  tables.reports = [
    { id: ID(5), user_id: "user-1", title: "Weekly notes", content: "a", dataset_id: null, created_at: "2026-12-01" },
    { id: ID(6), user_id: "user-1", title: "Weekly notes", content: "b", dataset_id: null, created_at: "2026-12-08" },
    { id: ID(7), user_id: "user-1", title: "Reading list", content: "", dataset_id: "ds-1" },
  ];
  tables.datasets = [{ id: "ds-1", user_id: "user-1" }];
  const two = await tool("page_delete", { title: "Weekly notes" });
  assert.match(two.error, /2 pages are called/);
  assert.equal(two.pages.length, 2);
  assert.equal(tables.reports.length, 3);
  assert.equal((await tool("page_delete", { title: "Reading list" })).success, true);
  assert.equal(tables.datasets.length, 0, "the table goes; its page goes with it in the database");
});

test("a goal is deleted by its id when the title matches; its project is untouched", async () => {
  tables.goals = [
    { id: "abcd1234-0000-4000-8000-000000000000", user_id: "user-1", project_id: "p1", title: "Run 5k under 30 minutes" },
    { id: "beef5678-0000-4000-8000-000000000000", user_id: "user-1", project_id: "p1", title: "Learn Portuguese" },
  ];
  assert.match((await tool("goal_delete", { id: "abcd1234", title: "Learn Portuguese" })).error, /That goal is "Run 5k/);
  const gone = await tool("goal_delete", { id: "abcd1234", title: "Run 5k under 30 minutes" });
  assert.equal(gone.success, true, gone.error);
  assert.deepEqual(tables.goals.map((g) => g.title), ["Learn Portuguese"]);
  assert.match((await tool("goal_delete", { id: "abcd1234", title: "Run 5k under 30 minutes" })).error, /No goal/);
});

test("both deletes are asked about first and never run unattended", () => {
  const fs = require("node:fs"), path = require("node:path");
  const { ACTIONS_NEEDING_CONFIRMATION } = require("../lib/confirmation");
  const card = require("../lib/confirm-card");
  for (const n of ["page_delete", "goal_delete"]) {
    assert.ok(ACTIONS_NEEDING_CONFIRMATION.includes(n), n);
    for (const file of ["lib/agents.js", "lib/pulse.js"]) assert.match(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), new RegExp(`"${n}"`), file);
  }
  assert.match(card.taskChangeCard("page_delete", { title: "Garden budget" }), /Delete the page "Garden budget"/);
  assert.match(card.taskChangeCard("goal_delete", { title: "Learn Portuguese" }), /Delete the goal "Learn Portuguese"/);
});

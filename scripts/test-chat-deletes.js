// Deleting a page or a goal from chat (lib/tools/handlers.js page_delete and
// goal_delete), as the page's own Delete and the dashboard's do, against an
// in-memory database. Chat could make both but delete neither, so a person
// asking was sent to the dashboard. Invented data.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const tables = { goal_events: [], reports: [], datasets: [], goals: [], data_vectors: [], attachments: [], user_mcps: [], data_cache: [], bookings: [], schedules: [] };
const removed = [];
function query(table) {
  const where = [];
  let del = false, patch = null, one = false;
  const rows = () => tables[table].filter((r) => where.every((f) => f(r)));
  const q = {
    select() { return q; }, order() { return q; }, limit() { return q; },
    delete() { del = true; return q; },
    update(p) { patch = p; return q; },
    insert(row) { tables[table].push(...[].concat(row)); return q; },
    eq(k, v) { where.push((r) => r[k] === v); return q; },
    in(k, vs) { where.push((r) => vs.includes(r[k])); return q; },
    maybeSingle() { one = true; return q; }, single() { one = true; return q; },
    then(ok, bad) {
      const hit = rows();
      if (del) tables[table] = tables[table].filter((r) => !hit.includes(r));
      if (patch) for (const r of hit) Object.assign(r, patch);
      const data = del ? null : one ? (hit[0] ? { ...hit[0] } : null) : hit.map((r) => ({ ...r }));
      return Promise.resolve({ data, error: null }).then(ok, bad);
    },
  };
  return q;
}
const supabase = { from: query, storage: { from: () => ({ remove: async (keys) => { removed.push(...keys); return { error: null }; } }) } };
const stub = (rel, exports) => { const key = require.resolve(rel); require.cache[key] = { id: key, filename: key, loaded: true, exports }; };
stub("../user-store", { supabase });
stub("../lib/db", { supabase });
stub("../lib/storage", { saveStore() {}, swapToCloudStore() {}, syncAdapterBack() {}, cleanupUserContext() {} });
const ctx = require("../lib/context");
ctx.store = { facts: {}, attachments: {}, conversations: {}, userRules: [] };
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

test("a Context Note is deleted by its title; a title that fits several is asked about", async () => {
  tables.data_vectors = [
    { id: 1, user_id: "user-1", service: "memory", item_type: "conversation_summary", source_metadata: { title: "Planning the Lisbon trip", date: "3 Dec" } },
    { id: 2, user_id: "user-1", service: "memory", item_type: "conversation_summary", source_metadata: { title: "Garden budget", date: "4 Dec" } },
    { id: 3, user_id: "user-1", service: "memory", item_type: "conversation_summary", source_metadata: { title: "Garden budget again", date: "5 Dec" } },
  ];
  assert.match((await tool("delete_fact", { context_note: "garden" })).error, /2 Context Notes match/);
  assert.equal((await tool("delete_fact", { context_note: "Planning the Lisbon trip" })).success, true);
  assert.deepEqual(tables.data_vectors.map((r) => r.id), [2, 3]);
});

test("a file kept from a chat is deleted by its name, from the database and from this computer", async () => {
  tables.attachments = [{ attachment_id: "att_1", user_id: "user-1", file_name: "lease.pdf", storage_path: "user-1/att_1.pdf" }];
  ctx.store.attachments["user-1"] = [{ id: "att_1", fileName: "lease.pdf", filePath: "/nonexistent/att_1.pdf" }];
  removed.length = 0;
  assert.match((await tool("file_delete", { id: "att_1", name: "invoice.pdf" })).error, /called "lease.pdf"/);
  assert.equal((await tool("file_delete", { name: "lease.pdf" })).success, true);
  assert.equal(tables.attachments.length, 0);
  assert.deepEqual(removed, ["user-1/att_1.pdf"]);
  assert.equal(ctx.store.attachments["user-1"].length, 0);
});

test("a connection they added themselves is removed by its name, with what was synced from it", async () => {
  tables.user_mcps = [{ id: "m1", user_id: "user-1", name: "Field Notes" }];
  tables.data_cache = [{ user_id: "user-1", source: "mcp:m1" }, { user_id: "user-1", source: "gmail" }];
  assert.equal((await tool("disconnect_service", { service: "field notes" })).success, true);
  assert.equal(tables.user_mcps.length, 0);
  assert.deepEqual(tables.data_cache.map((r) => r.source), ["gmail"]);
  assert.match((await tool("disconnect_service", { service: "Nope" })).error, /Unknown service/);
});

test("a flight or booking comes off Upcoming and goes back, its reminder with it", async () => {
  const flight = { flightNumber: "XY 123", departure: { dateTime: "2027-01-10T09:00:00Z" } };
  ctx.store.facts = { "flight-XY123-2027-01-10": { value: JSON.stringify(flight) } };
  tables.schedules = [{ id: "s1", user_id: "user-1", enabled: true, event_at: "2027-01-10T09:00:00.000Z" }];
  assert.equal((await tool("booking_update", { id: "XY123", action: "take_off" })).success, true);
  const off = JSON.parse(ctx.store.facts["flight-XY123-2027-01-10"].value);
  assert.equal(off.supersededBy, "removed");
  assert.equal(tables.schedules[0].enabled, false, "its reminder pauses");
  assert.equal((await tool("booking_update", { id: "XY 123", action: "put_back" })).success, true);
  assert.equal(JSON.parse(ctx.store.facts["flight-XY123-2027-01-10"].value).supersededBy, undefined);
  assert.equal(tables.schedules[0].enabled, true, "and comes back with it");

  tables.bookings = [{ id: "b1", user_id: "user-1", title: "Dinner at Harbour Kitchen", status: "confirmed", starts_at: "2027-01-12T19:00:00Z", details: {} }];
  assert.equal((await tool("booking_update", { id: "b1", action: "take_off" })).success, true);
  assert.equal(tables.bookings[0].status, "cancelled");
  assert.equal(tables.bookings[0].details.cancelled.by, "you");
  assert.equal((await tool("booking_update", { id: "b1", action: "put_back" })).success, true);
  assert.equal(tables.bookings[0].status, "confirmed");
});

test("a goal's step done by mistake goes back to do", async () => {
  tables.goals = [{ id: "cafe0001-0000-4000-8000-000000000000", user_id: "user-1", title: "Learn Portuguese", plan: [{ id: "s1", text: "Book a tutor", status: "done", done_at: "2026-12-01" }] }];
  tables.goal_events = [];
  ctx.activeUserId = "user-1";
  const done = await tool("goal_progress", { id: "cafe0001", action: "step_reopen", step: "tutor" });
  assert.ok(!done.error, done.error);
  assert.equal(tables.goals[0].plan[0].status, "todo");
});

test("settings chat can change, and asking before sending is only ever turned on from chat", () => {
  const def = require("../lib/tools/definitions").INTERNAL_TOOLS.find((t) => t.name === "update_settings");
  for (const k of ["quiet_hours", "temperature_unit", "image_generation", "images_from_provider", "confirm_sends"]) assert.ok(def.input_schema.properties[k], k);
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../lib/tools/handlers.js"), "utf8");
  assert.match(src, /toolInput\.confirm_sends === true\) \{ cur\.require_send_confirmation = true/);
  assert.doesNotMatch(src, /require_send_confirmation = false/);
});

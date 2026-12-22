// Changing and deleting a routine from chat (lib/tools/handlers.js
// automation_update and automation_delete), against an in-memory routine
// store. Asked to make a routine quiet until it found what it watched for,
// Closedhand once made a second routine and left the first paused for the
// person to delete, as chat could not change or delete one. Invented data.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const rows = new Map();
let next = 0;
const store = {
  async createAutomation(userId, config) {
    if ([...rows.values()].some((r) => r.user_id === userId && r.name === config.name)) throw new Error("duplicate key");
    const row = { id: "r" + ++next, user_id: userId, status: "active", ...config };
    rows.set(row.id, row);
    return row;
  },
  async updateAutomation(id, userId, updates) {
    const row = rows.get(id);
    if (!row || row.user_id !== userId) throw new Error("not found");
    Object.assign(row, updates);
    return row;
  },
  async deleteAutomation(id, userId) { const row = rows.get(id); if (!row || row.user_id !== userId) return false; rows.delete(id); return true; },
  async getAutomationByName(userId, name) { return [...rows.values()].find((r) => r.user_id === userId && r.name === String(name).trim().toLowerCase()) || null; },
  async listAutomations(userId) { return [...rows.values()].filter((r) => r.user_id === userId); },
};
const stub = (rel, exports) => { const key = require.resolve(rel); require.cache[key] = { id: key, filename: key, loaded: true, exports }; };
stub("../lib/automations-store", store);
stub("../lib/projects", { turnOf: () => null, warm: async () => [], find: async () => null });
// CI's checks install no packages: one the handlers load (node-cron and the
// like) stands in as an empty stub, as nothing here uses it.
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
const only = () => [...rows.values()].filter((r) => r.user_id === "user-1");

test("asked to change a routine, Closedhand changes that one routine and keeps where it reports and that it is paused", async () => {
  rows.clear();
  const made = await tool("automation_create", { name: "forum-thread-watch", trigger_type: "scheduled", cron_expression: "*/30 7-23 * * *",
    human_schedule: "Every 30 minutes, 7am to 11:30pm", prompt: "Check the forum. Reply 'not up yet' if the weekly thread is not there.", _chatId: "chat-9" });
  assert.equal(made.success, true);
  await tool("automation_pause", { name: "forum-thread-watch" });
  const changed = await tool("automation_update", { name: "forum-thread-watch", prompt: "Check the forum. Say nothing unless the weekly thread is up; then send its link." });
  assert.equal(changed.success, true, changed.error);
  assert.match(changed.message, /changed: task/);
  assert.equal(only().length, 1, "one routine, not a second beside it");
  const [row] = only();
  assert.match(row.task_prompt, /Say nothing unless/);
  assert.equal(row.trigger_cron, "*/30 7-23 * * *", "the schedule stays");
  assert.equal(row.status, "paused", "still paused");
  assert.equal(row.chat_id, "chat-9", "its results still go to the same chat");
});

test("a new schedule needs its timetable, and a rename keeps the routine", async () => {
  rows.clear();
  await tool("automation_create", { name: "morning-brief", trigger_type: "scheduled", cron_expression: "0 8 * * *", human_schedule: "Every day at 8am", prompt: "Brief me." });
  assert.match((await tool("automation_update", { name: "morning-brief", human_schedule: "Every day at 7am" })).error, /cron_expression/);
  const moved = await tool("automation_update", { name: "morning-brief", human_schedule: "Every day at 7am", cron_expression: "0 7 * * *", new_name: "early-brief" });
  assert.equal(moved.success, true, moved.error);
  assert.match(moved.message, /now called 'early-brief'/);
  assert.deepEqual(only().map((r) => [r.name, r.trigger_cron, r.task_prompt]), [["early-brief", "0 7 * * *", "Brief me."]]);
  assert.match((await tool("automation_update", { name: "morning-brief", prompt: "x" })).error, /No routine called/);
  assert.match((await tool("automation_update", { name: "early-brief" })).error, /Say what to change/);
});

test("a watch that waits for something new looks again from now; one given new words keeps its place", async () => {
  rows.clear();
  await tool("automation_create", { name: "parcel-watch", trigger_type: "event", event_source: "email", event_condition: "Northwind's email saying order 4471 has shipped", watch_words: ["4471"], prompt: "Tell me it shipped." });
  const row = only()[0];
  Object.assign(row, { watched_until: "2026-12-01T00:00:00.000Z", watch_seen: ["m1"] });
  await tool("automation_update", { name: "parcel-watch", prompt: "Tell me it shipped, with the tracking link." });
  assert.equal(row.watched_until, "2026-12-01T00:00:00.000Z", "a new task alone keeps where the watch is");
  await tool("automation_update", { name: "parcel-watch", event_condition: "Northwind's email saying order 4472 has shipped", watch_words: ["4472"] });
  assert.notEqual(row.watched_until, "2026-12-01T00:00:00.000Z");
  assert.deepEqual(row.watch_seen, []);
  assert.deepEqual(row.watch_words, ["4472"]);
});

test("deleting a routine removes it, and is asked about first like every other delete", async () => {
  rows.clear();
  await tool("automation_create", { name: "old-watch", trigger_type: "manual", prompt: "x" });
  const gone = await tool("automation_delete", { name: "old-watch" });
  assert.equal(gone.success, true);
  assert.equal(only().length, 0);
  assert.match((await tool("automation_delete", { name: "old-watch" })).error, /No routine called/);
  const { ACTIONS_NEEDING_CONFIRMATION } = require("../lib/confirmation");
  assert.ok(ACTIONS_NEEDING_CONFIRMATION.includes("automation_delete"));
  assert.ok(!ACTIONS_NEEDING_CONFIRMATION.includes("automation_update"), "a change the person asked for is made, not asked about again");
});

test("chat has every power over routines the Agents tab has, and a background run only those it asks about", () => {
  const names = require("../lib/tools/definitions").INTERNAL_TOOLS.map((t) => t.name);
  for (const n of ["automation_create", "automation_update", "automation_pause", "automation_resume", "automation_delete", "automation_list", "automation_run"]) assert.ok(names.includes(n), n);
  const src = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  assert.match(src("lib/pulse.js"), /"automation_create", "automation_update", "automation_delete", "automation_pause", "automation_resume"/);
  // A task makes or changes one through sendGate.lastingAsk (test-routine-asks.js).
  assert.match(src("lib/agents.js"), /const EXCLUDED_TOOLS = new Set\(\[[^\]]*"automation_delete"/);
  const gate = require("../lib/send-gate");
  for (const n of ["automation_update", "automation_pause", "automation_resume"]) assert.ok(gate.lastingCard(n, { name: "x" }), n);
  assert.match(require("../lib/confirm-card").taskChangeCard("automation_delete", { name: "old-watch" }), /Delete the routine "Old watch"/);
});

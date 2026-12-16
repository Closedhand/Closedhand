// What only the dashboard's own code can do, asked from chat: File Search's
// folders, skills, usage, a connection's jobs, the spending rules and light or
// dark go through the dashboard's routes (lib/dashboard-call.js), and messages
// or a project's conversation are deleted by the bot, which holds the live
// conversation. Against an in-memory database and a stand-in dashboard.
// Invented data.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const tables = { data_vectors: [], attachments: [], user_mcps: [], profiles: [], assistant_email_accounts: [], conversation_threads: [], data_cache: [] };
function query(table) {
  const where = [];
  let del = false, one = false, patch = null;
  const rows = () => tables[table].filter((r) => where.every((f) => f(r)));
  const q = {
    select() { return q; }, order() { return q; }, limit() { return q; },
    delete() { del = true; return q; },
    update(p) { patch = p; return q; },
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
const supabase = { from: query, rpc: async () => ({ data: {}, error: null }), storage: { from: () => ({ remove: async () => ({ error: null }) }) } };
const stub = (rel, exports) => { const key = require.resolve(rel); require.cache[key] = { id: key, filename: key, loaded: true, exports }; };
stub("../user-store", { supabase });
stub("../lib/db", { supabase });
stub("../lib/storage", { saveStore() {}, swapToCloudStore() {}, syncAdapterBack() {}, cleanupUserContext() {} });

// The dashboard, as the bot reaches it: each call recorded, answered from `answers`.
const calls = [];
let answers = {};
stub("../lib/dashboard-call", {
  dashboardBase: () => "http://dashboard.test",
  dashboardCall: async (method, p, body) => { calls.push([method, p, body]); const a = answers[`${method} ${p.split("?")[0]}`]; return typeof a === "function" ? a(body) : a || { success: true }; },
});
const PROJECT = { id: "proj-1", name: "Garden", emoji: "🌱" };
stub("../lib/projects", { find: async (uid, ref) => (String(ref).toLowerCase().includes("garden") ? PROJECT : null) });

const ctx = require("../lib/context");
ctx.store = { facts: {}, attachments: {}, conversations: {}, userRules: [] };
ctx.activeUserId = "user-1";
const Module = require("node:module");
const load = Module._load;
const empty = new Proxy(function () {}, { get: (t, k) => (k === "__esModule" ? false : empty), apply: () => empty, construct: () => empty });
Module._load = function (req) {
  try { return load.apply(this, arguments); } catch (e) {
    if (e.code === "MODULE_NOT_FOUND" && !/^[./]/.test(req)) return empty;
    throw e;
  }
};
const handlers = require("../lib/tools/handlers");
const tool = (name, input) => handlers.handleInternalTool(name, { _userId: "user-1", ...input });
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("the dashboard lets the bot call only the routes chat needs, with the relay secret, and not through the personal URL", () => {
  const server = read("webapp/server.js");
  for (const route of ["settings\\\\/appearance", "rag\\\\/sources", "skills\\\\/install", "usage\\\\/summary", "settings\\\\/spend-limits"]) assert.match(server, new RegExp(route), route);
  assert.match(server, /function askedByChat\(req\) \{\n\s*return FROM_CHAT\.some\(\(\[method, path\]\) => method === req\.method && path\.test\(req\.path\)\) && fromTheBot\(req\);/);
  assert.match(server, /try \{\n\s*if \(askedByChat\(req\)\) return next\(\);/);
  assert.match(server, /async function requireSetupAccess\(req, res\) \{\n\s*if \(askedByChat\(req\)\) return true;/);
  assert.match(server, /function fromTheBot\(req\) \{[\s\S]{0,200}viaTunnel\(req\)\) return false;/, "never over the personal URL");
  assert.match(read("docker-compose.yml"), /WEBAPP_INTERNAL_URL: http:\/\/webapp:3000/, "in Docker the dashboard is its own container");
});

test("the bot's call carries the relay secret, goes to the dashboard's own address and says plainly when it fails", async () => {
  const key = require.resolve("../lib/dashboard-call"), standIn = require.cache[key];
  delete require.cache[key];
  const real = require("../lib/dashboard-call");
  require.cache[key] = standIn;
  const was = { fetch: global.fetch, env: { ...process.env } };
  const seen = [];
  global.fetch = async (url, opts) => { seen.push([url, opts]); return { ok: false, status: 400, json: async () => ({ error: "That's already in File Search." }) }; };
  process.env.WEBAPP_INTERNAL_URL = "http://webapp:3000/"; process.env.BRIDGE_RELAY_SECRET = "relay-secret-test";
  try {
    const r = await real.dashboardCall("POST", "/api/rag/sources", { origin: "bridge", path: "/Users/sam/Notes" });
    assert.equal(seen[0][0], "http://webapp:3000/api/rag/sources");
    assert.equal(seen[0][1].headers["x-bridge-relay"], "relay-secret-test");
    assert.equal(r.error, "That's already in File Search.");
    global.fetch = async () => { throw new Error("ECONNREFUSED"); };
    assert.match((await real.dashboardCall("GET", "/api/skills")).error, /Could not reach the dashboard/);
  } finally { global.fetch = was.fetch; process.env = was.env; }
});

test("File Search's folders are listed, added, indexed again and removed by their path", async () => {
  answers = { "GET /api/rag/sources": [{ id: "src-1", origin: "bridge", path: "/Users/sam/Documents/Recipes", status: "indexed", unreadable: ["scan.heic"] }, { id: "src-2", origin: "gdrive", path: "Tax 2026", status: "indexed" }] };
  calls.length = 0;
  const listed = await tool("file_search_folders", { action: "list" });
  assert.deepEqual(listed.folders[0], { id: "src-1", where: "Mac", path: "/Users/sam/Documents/Recipes", status: "indexed", could_not_read: ["scan.heic"] });
  assert.equal((await tool("file_search_folders", { action: "add", origin: "bridge", path: "/Users/sam/Notes" })).success, true);
  assert.deepEqual(calls.at(-1), ["POST", "/api/rag/sources", { origin: "bridge", path: "/Users/sam/Notes" }]);
  assert.equal((await tool("file_search_folders", { action: "reindex", path: "recipes" })).success, true);
  assert.deepEqual(calls.at(-1).slice(0, 2), ["POST", "/api/rag/sources/src-1/reindex"]);
  assert.equal((await tool("file_search_folders", { action: "remove", path: "Tax 2026" })).success, true);
  assert.deepEqual(calls.at(-1).slice(0, 2), ["DELETE", "/api/rag/sources/src-2"]);
  const none = await tool("file_search_folders", { action: "remove", path: "Holidays" });
  assert.match(none.error, /No File Search folder/);
  assert.equal(none.folders.length, 2, "the folders there are shown, to ask which");
});

test("a skill is installed only past the safety scan, its warnings put to the person, and removed by name", async () => {
  answers = { "POST /api/skills/install": (b) => (b.accept_warnings ? { success: true, skill: { name: "meal-planner" } } : { needs_confirmation: true, scan: { summary: "Asks to read files", findings: ["reads ~/"] } }) };
  const warned = await tool("skill_manage", { action: "install", url: "https://example.test/meal-planner.md" });
  assert.equal(warned.installed, false);
  assert.equal(warned.scan, "Asks to read files");
  assert.equal((await tool("skill_manage", { action: "install", url: "https://example.test/meal-planner.md", accept_warnings: true })).success, true);
  answers["POST /api/skills/install"] = { blocked: true, scan: { summary: "Sends your data away" } };
  assert.match((await tool("skill_manage", { action: "install", url: "https://example.test/bad.md" })).error, /refused/);
  answers["GET /api/skills"] = [{ id: "sk-1", name: "meal-planner", description: "Plans meals" }];
  assert.equal((await tool("skill_manage", { action: "remove", name: "Meal-Planner" })).success, true);
  assert.deepEqual(calls.at(-1).slice(0, 2), ["DELETE", "/api/skills/sk-1"]);
  assert.deepEqual((await tool("skill_manage", { action: "remove", name: "garden" })).skills, ["meal-planner"]);
});

test("usage names the uncensored LLM without a cost, and prices the person's own LLM provider as the dashboard does", async () => {
  ctx.activeUserStore = { profile: { settings: { included_ai: { name: "DeepSeek V4.1 Flash Abliterated" } } } };
  answers = { "GET /api/usage/summary": { days: 7, rows: [
    { model: "managed", feature: "chat", calls: 40, tokens_in: 90000, tokens_out: 9000 },
    { model: "own-model-1", feature: "chat", calls: 10, tokens_in: 1000000, tokens_out: 100000, tokens_cached: 0, costed_calls: 0, cost_usd: 0 },
  ], prices: { "own-model-1": { in: 1, out: 4 } }, listed: {} } };
  const u = await tool("usage_summary", { days: 7 });
  const ours = u.models.find((m) => m.model === "DeepSeek V4.1 Flash Abliterated");
  assert.equal(ours.calls, 40);
  assert.equal("cost_usd" in ours, false, "never a cost for the uncensored LLM");
  assert.equal(u.models.find((m) => m.model === "own-model-1").cost_usd, 1.4);
  assert.equal(u.calls_by_feature.chat, 50);
  ctx.activeUserStore = null;
});

test("a connection's job is switched only when it can do it, and the jobs it can do are said otherwise", async () => {
  tables.user_mcps = [{ id: "mcp-1", user_id: "user-1", name: "Weather Box", caps: { jobs: { weather: { on: false } } } }];
  answers = {};
  assert.equal((await tool("connection_job", { connection: "weather box", job: "weather", on: true })).success, true);
  assert.deepEqual(calls.at(-1), ["POST", "/api/mcps/mcp-1/job", { job: "weather", on: true }]);
  assert.deepEqual((await tool("connection_job", { connection: "Weather Box", job: "voice", on: true })).jobs_it_can_do, ["weather"]);
});

test("the spending rules tighten from chat; loosening is sent to the dashboard's password", async () => {
  tables.profiles = [{ id: "user-1", settings: { spend_limits: { per_purchase: 100, always_ask: true } } }];
  answers = { "POST /api/settings/spend-limits": (b) => (b.per_purchase > 100 ? { error: "Enter your dashboard password to let Closedhand spend more freely.", status: 403 } : { success: true, limits: b }) };
  const tighter = await tool("spend_limits", { per_purchase: 40 });
  assert.equal(tighter.spending_rules.per_purchase, 40);
  assert.equal(tighter.spending_rules.always_ask, true, "what was not asked about stays");
  assert.match((await tool("spend_limits", { per_purchase: 500 })).error, /on the dashboard with the wallet password/);
});

test("light or dark is set through the dashboard, which serves the pages", async () => {
  answers = {};
  tables.profiles = [{ id: "user-1", settings: {} }];
  const r = await tool("update_settings", { appearance: "dark" });
  assert.ok(!r.error, r.error);
  assert.ok(calls.some((c) => c[0] === "POST" && c[1] === "/api/settings/appearance" && c[2].pick === "dark"));
  assert.ok(r.changed.includes("appearance: dark"), JSON.stringify(r));
});

test("messages are deleted from the live conversation and from recall; the asking message stays, and vague words are asked about", async () => {
  ctx.activeThreadId = "thread-1";
  ctx.store.conversations["user-1"] = [
    { role: "user", content: "My door code is 4417" },
    { role: "assistant", content: "Noted, the door code is 4417." },
    { role: "user", content: "What's on tomorrow?" },
    { role: "assistant", content: "Dentist at 10." },
    { role: "user", content: "Forget what I said about the door code 4417" },
  ];
  const r = await tool("forget_messages", { quotes: ["door code is 4417"] });
  assert.equal(r.success, true, r.error);
  assert.deepEqual(ctx.store.conversations["user-1"].map((m) => m.content), ["What's on tomorrow?", "Dentist at 10.", "Forget what I said about the door code 4417"]);
  assert.match((await tool("forget_messages", { quotes: ["passport"] })).error, /No earlier message/);
  ctx.store.conversations["user-1"] = [1, 2, 3, 4].map((n) => ({ role: "user", content: `okay ${n}` })).concat([{ role: "user", content: "forget the oks" }]);
  assert.match((await tool("forget_messages", { quotes: ["okay"] })).error, /Quote more/);
  assert.equal(ctx.store.conversations["user-1"].length, 5);
});

test("a project's conversation is deleted only on a yes, never the one being had, and the project stays", async () => {
  tables.conversation_threads = [{ id: "thread-9", user_id: "user-1", project_id: "proj-1" }];
  assert.match((await tool("project_update", { project: "garden", delete_conversation: true })).error, /yes in chat first/);
  const asked = { _userId: "user-1", project: "garden", delete_conversation: true };
  handlers.saidYes(asked);
  ctx.activeThreadId = "thread-9";
  assert.match((await handlers.handleInternalTool("project_update", asked)).error, /conversation this is/);
  ctx.activeThreadId = "thread-1";
  const again = { ...asked }; handlers.saidYes(again);
  assert.equal((await handlers.handleInternalTool("project_update", again)).success, true);
  assert.equal(tables.conversation_threads.length, 0);
  const card = await handlers.projectDeleteQuestion("user-1", { project: "garden", delete_conversation: true });
  assert.match(JSON.stringify(card), /Delete the conversation in Garden/);
});

test("a routine's results go by email only while Closedhand's own email address is on", async () => {
  tables.assistant_email_accounts = [];
  stub("../lib/automations-store", { getAutomationByName: async () => ({ id: "a-1", name: "weekly-digest", trigger_type: "manual", task_prompt: "Sum up the week", task_model: "default" }), updateAutomation: async () => ({ name: "weekly-digest" }) });
  assert.match((await tool("automation_update", { name: "weekly-digest", reports_to: "email" })).error, /email address, which is off/);
});

test("removing a folder, installing or removing a skill, deleting messages or a conversation are asked first; unattended runs can't", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /block\.name === "file_search_folders" && block\.input\?\.action === "remove"\) needsConfirmation = true/);
  assert.match(engine, /block\.name === "skill_manage" && \(block\.input\?\.action === "install" \|\| block\.input\?\.action === "remove"\)\) needsConfirmation = true/);
  assert.match(engine, /block\.input\?\.delete_conversation === true\)\) needsConfirmation = true/);
  assert.match(read("lib/confirmation.js"), /"forget_messages",/);
  for (const f of ["lib/agents.js", "lib/pulse.js"]) assert.match(read(f), /"file_search_folders", "skill_manage", "connection_job", "spend_limits", "forget_messages",/, f);
  const { setupChangeCard } = require("../lib/confirm-card");
  assert.match(JSON.stringify(setupChangeCard("forget_messages", { quotes: ["door code"] })), /Delete the message with \\"door code\\"/);
});

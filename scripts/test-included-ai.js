// The AI that comes with Closedhand on the person's computer: the key a
// personal URL claim brings is kept sealed and never handed on, it becomes the
// models on the provider closedhand.com names (NEAR AI) unless the person set
// up their own AI account, what is left is what closedhand.com last said, the
// person is told once when most of it is used, and a refusal is said in fixed
// words. Invented keys and people only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm"), fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY || crypto.randomBytes(32).toString("base64");
const root = path.join(__dirname, "..");
const policy = require("../lib/model-policy");
const KEY = "sk-" + "ab".repeat(16);
const NEAR_MODEL = "deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated";
const MODELS = { provider: "near", chat: NEAR_MODEL, background: NEAR_MODEL };
const tick = () => new Promise((r) => setImmediate(r));
async function until(check) { for (let i = 0; i < 50 && !check(); i++) await tick(); }

function load(file, stubs, extra = {}) {
  // Opening a connection ahead of a check (model-wire.js warm) reaches nothing here unless a test watches it.
  stubs = { "./model-wire": { warm: async () => {} }, ...stubs };
  const mod = { exports: {} };
  const sandbox = { module: mod, exports: mod.exports, console: { log() {}, error() {}, warn() {} }, URL, URLSearchParams, Buffer, AbortSignal, Date, JSON, Math, Promise, setTimeout, setInterval, setImmediate,
    process: { env: { PORT: "3000" } }, ...extra,
    require: (name) => { if (name in stubs) return stubs[name]; throw new Error("unexpected require " + name); } };
  vm.runInNewContext(fs.readFileSync(path.join(root, file), "utf8"), sandbox);
  return mod.exports;
}

// The person's settings, changed only the way settings-patch.js changes them.
function settingsStore(initial = {}) {
  const box = { settings: structuredClone(initial) };
  const supabase = { from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { settings: structuredClone(box.settings) } }), maybeSingle: async () => ({ data: { settings: structuredClone(box.settings) } }) }) }) }) };
  const patch = { patchSettings: async (db, id, { set = {}, unset = [] } = {}) => { Object.assign(box.settings, structuredClone(set)); for (const k of unset) delete box.settings[k]; return box.settings; },
    diff: (before, after) => { const set = {}, unset = []; for (const k of Object.keys(after)) if (JSON.stringify(after[k]) !== JSON.stringify(before[k])) set[k] = after[k]; for (const k of Object.keys(before)) if (!(k in after)) unset.push(k); return { set, unset }; } };
  return { box, supabase, patch };
}

test("a claim's AI key is kept by the claim and never handed on", async () => {
  const received = [], values = {};
  const request = async (url) => ({ ok: true, json: async () => ({ state: "pending", url: "https://alex.closedhand.ai", included_ai: { key: KEY, models: MODELS } }) });
  const registration = load("webapp/phone-registration.js", {
    "node:crypto": crypto,
    "./config": { getConf: async (k) => values[k], setConf: async (p) => Object.assign(values, p) },
    "./crypto-tokens": { encryptString: (x) => "enc:v1:" + x, decryptString: (x) => x?.replace(/^enc:v1:/, "") },
    "./included-ai-setup": { receive: async (x) => received.push(x) },
  }, { fetch: request });
  const data = await registration.claim("ABC234");
  assert.equal(data.included_ai, undefined, "the answer carries no key");
  assert.ok(!JSON.stringify(data).includes(KEY));
  assert.deepEqual(received, [{ key: KEY, models: MODELS }]);
  const microsoft = await registration.claimWithSignIn("microsoft", "id-token");
  assert.equal(microsoft.included_ai, undefined);
  assert.equal(received.length, 2);
});

function setup(store, prepare) {
  return load("webapp/included-ai-setup.js", {
    "./db": { supabase: store.supabase }, "./admin": { getAdminUserId: () => "admin" }, "./settings-patch": store.patch, "./model-policy": policy, "crypto": crypto,
    "./model-config": { prepare, withConfig: (settings, config) => ({ ...settings, model_config: policy.sealConfig(config), llm_provider: "custom" }) },
  }, { fetch: async () => ({ ok: false }) });
}
const prepared = (input) => ({ version: 1, connections: { primary: { provider: input.primary.provider, backend: "custom", baseUrl: policy.BASES[input.primary.provider], apiKey: input.primary.apiKey } },
  roles: { chat: { connection: "primary", model: input.model }, background: { connection: "primary", model: input.backgroundModel }, vision: null } });

test("the key becomes the models, sealed, reading images with the same model, support on it too", async () => {
  const store = settingsStore({ preferred_name: "Mira" });
  let asked;
  const ai = setup(store, async (input) => { asked = input; return prepared(input); });
  assert.equal(await ai.receive({ key: KEY, models: MODELS }), true);
  await until(() => store.box.settings.model_config);
  assert.match(store.box.settings.included_api_key, /^enc:v1:/);
  assert.ok(!JSON.stringify(store.box.settings).includes(KEY), "the key is never stored readable");
  assert.equal(store.box.settings.model_config.included, true);
  assert.deepEqual({ provider: asked.primary.provider, model: asked.model, backgroundMode: asked.backgroundMode, visionMode: asked.visionMode }, { provider: "near", model: MODELS.chat, backgroundMode: "same", visionMode: "same" });
  assert.equal(policy.getRole(store.box.settings, "chat").apiKey, KEY, "it opens only where a role is used");
  assert.equal(store.box.settings.preferred_name, "Mira", "nothing else changes");
});

test("pictures and videos go to the chat LLM when it reads them, else to the vision language model on this computer", async () => {
  const run = async ({ reads }) => {
    const store = settingsStore({});
    const tried = [];
    const ai = setup(store, async (input) => {
      tried.push([input.visionMode, input.visionModel || null]);
      const config = prepared(input);
      if (input.visionMode === "same" && reads) config.roles.vision = { connection: "primary", model: input.model };
      return config;
    });
    // A model for pictures named in the plan is not one closedhand.com gives: it is neither used nor kept.
    assert.equal(await ai.receive({ key: KEY, models: { ...MODELS, vision: "vendor/watch-and-hear" } }), true);
    await until(() => store.box.settings.model_config);
    return { tried, store };
  };
  const native = await run({ reads: true });
  assert.deepEqual(native.tried, [["same", null]]);
  assert.equal(policy.getRole(native.store.box.settings, "vision").model, NEAR_MODEL);
  const none = await run({ reads: false });
  assert.deepEqual(none.tried, [["same", null]], "no other model is asked");
  assert.equal(policy.getRole(none.store.box.settings, "vision"), null, "then the vision language model on this computer");
  assert.equal(none.store.box.settings.model_config.included, true, "used without images, never not at all");
  assert.equal(none.store.box.settings.included_ai.error, undefined);
  assert.equal(none.store.box.settings.included_ai.models.vision, undefined);
});

test("a person's own AI account stays; the included key waits beside it", async () => {
  const own = { version: 1, connections: { primary: { provider: "anthropic", backend: "anthropic", baseUrl: "https://api.anthropic.com/v1", apiKey: policy.sealKey("sk-own-key") } }, roles: { chat: { connection: "primary", model: "claude-x" }, background: { connection: "primary", model: "claude-x" }, vision: null } };
  const store = settingsStore({ model_config: own, llm_provider: "anthropic" });
  let checked = false;
  const ai = setup(store, async (input) => { checked = true; return prepared(input); });
  await ai.receive({ key: KEY, models: MODELS });
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(checked, false, "their setup is not even checked against");
  assert.deepEqual(store.box.settings.model_config, own);
  assert.match(store.box.settings.included_api_key, /^enc:v1:/);
  // Asked for, it switches, keeping their own setup, key and all.
  assert.equal(await ai.use(), true);
  assert.equal(store.box.settings.model_config.included, true);
  assert.deepEqual(store.box.settings.own_model_config, own, "nothing they entered is lost");
  assert.ok(!JSON.stringify(policy.publicSettings(store.box.settings)).includes(own.connections.primary.apiKey), "the kept key is never shown");
  // And back, in one step, as it was.
  assert.equal(await ai.useOwn(), true);
  assert.equal(store.box.settings.model_config.included, undefined);
  assert.equal(policy.getRole(store.box.settings, "chat").apiKey, "sk-own-key");
  assert.equal(policy.getRole(store.box.settings, "chat").model, own.roles.chat.model);
  assert.equal(await setup(settingsStore({}), async (input) => prepared(input)).useOwn(), false, "nothing kept: their own is set up in Models");
});

test("a key NEAR has only just made is waited for when it is refused, then checked again", async () => {
  const store = settingsStore({});
  const waited = [];
  let asks = 0;
  const ai = load("webapp/included-ai-setup.js", {
    "./db": { supabase: store.supabase }, "./admin": { getAdminUserId: () => "admin" }, "./settings-patch": store.patch, "./model-policy": policy, "crypto": crypto,
    "./model-config": { prepare: async (input) => { if (++asks === 1) throw Object.assign(new Error("The model provider returned HTTP 401. The provider rejected the API key."), { status: 401 }); return prepared(input); },
      withConfig: (settings, config) => ({ ...settings, model_config: policy.sealConfig(config), llm_provider: "custom" }) },
  }, { fetch: async () => ({ ok: false }), setTimeout: (fn, ms) => { waited.push(ms); return setImmediate(fn); } });
  await ai.receive({ key: KEY, models: MODELS });
  await until(() => store.box.settings.model_config);
  assert.deepEqual(waited, [5000], "five seconds, then checked again");
  assert.equal(store.box.settings.model_config.included, true);
  assert.equal(store.box.settings.included_ai.error, undefined);
  // A key already in use that is refused is not waited for (asked with no
  // kept check, so the key is checked).
  asks = 0;
  waited.length = 0;
  delete store.box.settings.included_ai.checked;
  await assert.rejects(ai.use(), /401/);
  assert.deepEqual(waited, []);
});

test("a check that fails is recorded and tried again, by setup's Try again or the hourly check, until the models are set up", async () => {
  const store = settingsStore({});
  let down = true;
  const ai = setup(store, async (input) => { if (down) throw new Error("The model provider returned HTTP 503."); return prepared(input); });
  await ai.receive({ key: KEY, models: MODELS });
  await until(() => store.box.settings.included_ai?.error);
  assert.match(store.box.settings.included_ai.error, /503/);
  assert.equal(store.box.settings.model_config, undefined);
  assert.equal(ai.setupFailed(store.box.settings), true, "the key is kept, so it is tried again");
  // Still failing: the reason is kept, the plan beside it untouched.
  store.box.settings.included_ai.error = "an older reason";
  await assert.rejects(ai.retry(), /503/);
  assert.match(store.box.settings.included_ai.error, /503/);
  assert.deepEqual(store.box.settings.included_ai.models.chat, MODELS.chat);
  down = false;
  assert.equal(await ai.retry(), true);
  assert.equal(store.box.settings.model_config.included, true);
  assert.equal(store.box.settings.included_ai.error, undefined, "the failure is over");
  assert.equal(ai.setupFailed(store.box.settings), false);
  // Someone who chose their own LLM provider meanwhile is left with it.
  assert.equal(ai.setupFailed({ included_api_key: "x", included_ai: { error: "e" }, model_config: { roles: {} } }), false);
});

test("setup shows a failed check as failed, with Try again, never as a bare choice of LLM provider", () => {
  const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
  const state = read("webapp/setup-state.js"), page = read("webapp/views/setup.html"), server = read("webapp/server.js");
  assert.match(state, /modelIncluded = settings\.included_ai\?\.error \? "failed" : "pending"/);
  assert.match(page, /state\.modelIncluded === "failed"/);
  assert.match(page, /id="model-included-again"[^>]*>Try again</);
  assert.match(page, /fetch\("\/api\/included-ai\/retry"/);
  assert.match(server, /app\.post\("\/api\/included-ai\/retry"[\s\S]{0,120}\.retry\(\)/);
  assert.match(read("webapp/included-ai-setup.js"), /if \(setupFailed\(now\)\) await retry\(\)/, "the hourly check tries again");
});

test("Closedhand's pick is followed: a changed model is switched to and named", async () => {
  const store = settingsStore({});
  let pick = { ...MODELS, name: "DeepSeek V4.1 Flash, uncensored" }, asked = 0;
  const realFetch = global.fetch;
  const ai = load("webapp/included-ai-setup.js", {
    "./db": { supabase: store.supabase }, "./admin": { getAdminUserId: () => "admin" }, "./settings-patch": store.patch, "./model-policy": policy, "crypto": crypto,
    "./model-config": { prepare: async (input) => { asked++; return prepared(input); }, withConfig: (settings, config) => ({ ...settings, model_config: policy.sealConfig(config), llm_provider: "custom" }) },
    "./phone-registration": { includedAiState: async () => ({ models: pick }) },
  }, { fetch: async (url) => { throw new Error("no lookup: closedhand.com names the model, " + url); } });
  await ai.receive({ key: KEY, models: pick });
  await until(() => store.box.settings.model_config);
  assert.equal(store.box.settings.included_ai.name, "DeepSeek V4.1 Flash, uncensored", "the name closedhand.com gives it");
  assert.equal(await ai.refresh(), false, "nothing changed, nothing done");
  pick = { provider: "near", chat: "zai-org/GLM-5.3-Flash", background: "zai-org/GLM-5.3-Flash", name: "GLM 5.3 Flash, uncensored" };
  assert.equal(await ai.refresh(), true);
  assert.equal(store.box.settings.included_ai.name, "GLM 5.3 Flash, uncensored");
  assert.equal(policy.getRole(store.box.settings, "chat").model, "zai-org/GLM-5.3-Flash", "switched over");
  assert.equal(policy.getRole(store.box.settings, "chat").baseUrl, "https://cloud-api.near.ai/v1", "on the provider named");
  assert.equal(asked, 2);
  global.fetch = realFetch;
});

test("only a key, a provider Closedhand knows and a model name are taken", async () => {
  const store = settingsStore({});
  const ai = setup(store, async (input) => prepared(input));
  for (const bad of [null, { key: "sk-ant-x", models: MODELS }, { key: KEY, models: { ...MODELS, chat: "../etc" } }, { key: KEY + "\n", models: MODELS },
    { key: KEY, models: { chat: NEAR_MODEL } }, { key: KEY, models: { ...MODELS, provider: "somewhere-else" } }, { key: KEY, models: { ...MODELS, provider: "toString" } }]) assert.equal(await ai.receive(bad), false);
  assert.deepEqual(store.box.settings, {});
});

test("what is left is what closedhand.com last said: a NEAR key can't read it itself", async () => {
  const included = require("../lib/included-ai");
  const settings = { included_api_key: policy.sealKey(KEY), model_config: { included: true }, included_ai: { usage: { limit: 20, used: 17.5 } } };
  const real = global.fetch;
  global.fetch = async () => { throw new Error("nothing is read with the key"); };
  try {
    assert.deepEqual(await included.credit(settings), { limit: 20, used: 17.5, left: 2.5 });
    assert.equal(await included.credit({ ...settings, included_ai: {} }), null, "unknown, not zero, when nothing was said");
    assert.equal(await included.credit({ ...settings, included_api_key: undefined }), null, "no key, nothing left");
  } finally { global.fetch = real; }
  assert.equal(included.inUse(settings), true);
  assert.equal(included.inUse({ included_api_key: "x", model_config: { roles: {} } }), false, "their own account, not the included one");
  for (const f of ["lib/included-ai.js", "webapp/included-ai.js"]) assert.doesNotMatch(fs.readFileSync(path.join(root, f), "utf8"), /openrouter/i);
});

test("what Closedhand says about Managed Models follows the plan, keeping them first, never money", () => {
  const included = require("../lib/included-ai");
  const link = "https://alex.closedhand.ai/dashboard#settings";
  const first = { name: "first-month", ends_at: "2026-03-21T10:00:00.000Z", email: false };
  assert.equal(included.endingText(first, link, false, "Europe/London"),
    "Your free trial ends on Saturday 21 March. For me to carry on after that, subscribe at closedhand.com/subscribe, or connect your own LLM provider in the dashboard (https://alex.closedhand.ai/dashboard#settings) (free ones work too).");
  assert.match(included.endingText({ ...first, free_days: 14, more_days: 7 }, link, false, "Europe/London"), /^Your free trial ends on [\s\S]*\(free ones work too\)\. Subscribe before then and you get 7 more days free, with nothing charged until those end too\.$/);
  assert.match(included.endingText({ ...first, email: true }, link, false, "Europe/London"), /subscribe at closedhand\.com\/subscribe, which also keeps Closedhand's own email address, or connect/);
  assert.match(included.endingText({ ...first, ends_at: "2026-03-21T23:30:00.000Z" }, link, false, "Asia/Tokyo"), /ends on Sunday 22 March\./, "the day where the person is");
  // With its price, as closedhand.com shows it where they are (2026-12-10).
  assert.match(included.endingText({ ...first, email: true, price: "£6" }, link, false, "Europe/London"), /For me to carry on after that, subscribe for £6 a month at closedhand\.com\/subscribe, which also keeps Closedhand's own email address, or connect/);
  assert.equal(included.nearlyUsedText(first, link, false),
    "You've used most of the fair use of Closedhand Abliterated. To carry on without a break, keep it with a subscription at closedhand.com/subscribe, or connect your own LLM provider in the dashboard (https://alex.closedhand.ai/dashboard#settings) (free ones work too).");
  assert.equal(included.nearlyUsedText({ name: "plus" }, "/dashboard#settings", true),
    "You've used most of this month's fair use of Closedhand Abliterated. To carry on without a break, [carry on to the end of the month](https://closedhand.com/carry-on), or connect your own LLM provider in the [dashboard](/dashboard#settings).");
  assert.doesNotMatch(included.nearlyUsedText({ name: "plus", extended: true }, link, false), /end of the month at/, "never offered twice in a month");
  assert.equal(included.usedUpText(first, link, false, "Europe/London"),
    "You've reached the fair use of Closedhand Abliterated, so I can't reply for now. Keep it with a subscription at closedhand.com/subscribe and I'll carry on, or connect your own LLM provider in the dashboard (https://alex.closedhand.ai/dashboard#settings) (free ones work too).");
  assert.equal(included.usedUpText({ name: "plus", renews_at: "2026-12-15T00:00:00.000Z", fair_use_renews_at: "2026-12-15T00:00:00.000Z" }, link, false, "Europe/London"),
    "You've reached this month's fair use of Closedhand Abliterated, so I can't reply until 15 December. Carry on to the end of the month at closedhand.com/carry-on, or connect your own LLM provider in the dashboard (https://alex.closedhand.ai/dashboard#settings).", "back on the day it renews, not the 1st");
  assert.equal(included.usedUpText({ name: "plus", ends_at: "2026-12-15T00:00:00.000Z", extended: true }, link, false, "Europe/London"),
    "You've reached this month's fair use of Closedhand Abliterated, so I can't reply for now. Connect your own LLM provider in the dashboard (https://alex.closedhand.ai/dashboard#settings) to carry on.", "cancelled, still in its paid month: the same words, with no renewal to name");
  assert.equal(included.usedUpText({ name: "plus", ends_at: "2026-12-15T00:00:00.000Z" }, link, false, "Europe/London"),
    "You've reached this month's fair use of Closedhand Abliterated, so I can't reply for now. Carry on to the end of the month at closedhand.com/carry-on, or connect your own LLM provider in the dashboard (https://alex.closedhand.ai/dashboard#settings).");
  assert.match(included.usedUpText({ name: "plus", renews_at: "2026-12-15T00:00:00.000Z", fair_use_renews_at: "2026-12-15T00:00:00.000Z", extended: true }, link, false, "Europe/London"), /until 15 December\. .* to carry on before then\.$/);
  // Every 6 months: back when this month's fair use renews, months before the subscription does.
  assert.match(included.usedUpText({ name: "plus", every: 6, renews_at: "2027-04-15T00:00:00.000Z", fair_use_renews_at: "2026-12-15T00:00:00.000Z" }, link, false, "Europe/London"), /so I can't reply until 15 December\. Carry on to the end of the month at closedhand\.com\/carry-on/);
  // Paid ahead in crypto: carrying on is offered the same, once a month.
  assert.match(included.usedUpText({ name: "ahead", ends_at: "2027-02-01T00:00:00.000Z", fair_use_renews_at: "2026-12-01T00:00:00.000Z" }, link, false, "Europe/London"), /until 1 December\. Carry on to the end of the month at closedhand\.com\/carry-on/);
  assert.equal(included.nearlyUsedText({ name: "ahead" }, link, false), included.nearlyUsedText({ name: "plus" }, link, false), "the same words for every plan");
  assert.doesNotMatch(included.nearlyUsedText({ name: "ahead", extended: true }, link, false), /end of the month at/);
  assert.match(included.usedUpText({ name: "ended", was: "plus" }, link, false), /^Your subscription has ended, so I can't reply for now\. Subscribe again at closedhand\.com\/subscribe and I'll carry on, or connect your own LLM provider/);
  assert.match(included.usedUpText({ name: "ended", was: "first-month" }, link, false), /^Your free trial has ended, so I can't reply for now\. Subscribe at closedhand\.com\/subscribe and I'll carry on, or connect your own LLM provider/);
  assert.equal(included.usedUpText({ name: "ended" }, link, false), included.usedUpText({ name: "ended", was: "first-month" }, link, false), "unknown: the free days' words");
  assert.equal(included.usedUpText(undefined, link, false), included.usedUpText(first, link, false), "no plan known yet: as free days");
  assert.equal(included.period(first), "first-month:2026-03-21T10:00:00.000Z");
  assert.equal(included.period({ name: "plus", renews_at: "2026-09-15T00:00:00.000Z", fair_use_renews_at: "2026-04-15T00:00:00.000Z" }), "plus:2026-04-15T00:00:00.000Z", "one warning per month of fair use");
  assert.equal(included.period({ name: "plus", fair_use_renews_at: "2026-04-15T00:00:00.000Z", extended: true }), "plus:2026-04-15T00:00:00.000Z:extended");
  assert.equal(included.period({ name: "ahead", ends_at: "2026-09-15T00:00:00.000Z", fair_use_renews_at: "2026-04-15T00:00:00.000Z" }), "ahead:2026-04-15T00:00:00.000Z");
  assert.equal(included.period({ name: "ended" }), null);
  assert.match(included.accountProblemText(402, null, false), /needs payment or more credit.*dashboard's Settings\.$/);
  assert.match(included.accountProblemText(401, null, false), /rejected Closedhand's API key/);
  const all = [included.endingText(first, null, false), included.nearlyUsedText(first, null, false), included.nearlyUsedText({ name: "plus" }, null, false),
    included.usedUpText(first, null, false), included.usedUpText({ name: "plus" }, null, false), included.usedUpText({ name: "ended", was: "plus" }, null, false),
    included.usedUpText({ name: "ended" }, null, false), included.accountProblemText(402, null, false), included.accountProblemText(401, null, false)];
  for (const text of all) assert.doesNotMatch(text, /\bAI\b(?! key)/, "the LLM is the LLM, never 'AI': " + text);
  for (const text of all.slice(0, 7)) assert.doesNotMatch(text, /\$|%|credit|tokens?\b|free until/i, "no money, shares or tokens: " + text);
  // Keeping Managed Models is offered first wherever a message offers both.
  for (const text of all.slice(0, 7)) {
    const own = text.indexOf("your own LLM provider"), plus = text.search(/with a subscription|end of the month|[Ss]ubscribe again|[Pp]ay ahead again/);
    if (own >= 0 && plus >= 0) assert.ok(plus < own, "Managed Models first: " + text);
  }
});

// The bot's half-hourly job (included-credit.js) over a settings store.
function messages(store, usage) {
  const included = require("../lib/included-ai");
  const told = [], notices = [];
  const job = load("lib/included-credit.js", {
    "./included-ai": { ...included, credit: async () => ({ limit: 20, used: usage.now, left: 20 - usage.now }) },
    "./admin": { getAdminUserId: () => "admin" },
    "../user-store": { UserStore: { load: async () => ({ profile: { settings: structuredClone(store.box.settings) } }) } },
    "./connection-alert": {
      notifyAboutAi: async (id, s, textFor) => { told.push(textFor("https://alex.closedhand.ai/dashboard#settings", false)); return true; },
      notifyFromClosedhand: async (id, s, text) => { notices.push(text); return true; },
    },
    "./timezone": { getUserTimezone: () => "Europe/London" },
    "./db": { supabase: store.supabase }, "./settings-patch": store.patch,
  });
  return { job, told, notices };
}

test("the free trial: most of the fair use is said once, and its end once, in its last three days", async () => {
  const ends = new Date(Date.now() + 10 * 86400000).toISOString();
  const store = settingsStore({ included_api_key: policy.sealKey(KEY), model_config: { included: true }, included_ai: { models: MODELS, plan: { name: "first-month", ends_at: ends, email: false }, prices: { plus: "£6" } } });
  const usage = { now: 14 };
  const { job, told } = messages(store, usage);
  assert.equal(await job.check(), 0, "70% used, ten days left: nothing said");
  usage.now = 16.5;
  assert.equal(await job.check(), 1);
  assert.match(told[0], /^You've used most of the fair use of Closedhand Abliterated\./);
  assert.equal(await job.check(), 0, "said once");
  store.box.settings.included_ai.plan.ends_at = new Date(Date.now() + 4 * 86400000).toISOString();
  store.box.settings.included_told.nearly = "first-month:" + store.box.settings.included_ai.plan.ends_at;
  assert.equal(await job.check(), 0, "four days left: not yet");
  store.box.settings.included_ai.plan.ends_at = new Date(Date.now() + 2.5 * 86400000).toISOString();
  store.box.settings.included_told.nearly = "first-month:" + store.box.settings.included_ai.plan.ends_at;
  assert.equal(await job.check(), 1);
  assert.match(told[1], /^Your free trial ends on [A-Z][a-z]+day \d{1,2} [A-Z][a-z]+\. For me to carry on after that, subscribe for £6 a month at /, "with its price");
  assert.equal(await job.check(), 0, "the end is said once");
  assert.equal(told.length, 2);
});

test("a subscription: most of the fair use is said once a month, and again after carrying on", async () => {
  const store = settingsStore({ included_api_key: policy.sealKey(KEY), model_config: { included: true }, included_ai: { models: MODELS, plan: { name: "plus", renews_at: "2026-04-01T00:00:00.000Z", email: true } } });
  const usage = { now: 17 };
  const { job, told } = messages(store, usage);
  assert.equal(await job.check(), 1);
  assert.match(told[0], /^You've used most of this month's fair use of Closedhand Abliterated\. To carry on without a break, carry on to the end of the month at closedhand\.com\/carry-on/);
  assert.equal(await job.check(), 0);
  store.box.settings.included_ai.plan.extended = true;
  assert.equal(await job.check(), 1, "a new ceiling, a new notice");
  assert.doesNotMatch(told[1], /end of the month at/);
  // On their own LLM provider nothing about Managed Models is said.
  store.box.settings.model_config = { included: false };
  store.box.settings.included_told = {};
  assert.equal(await job.check(), 0);
});

test("notices closedhand.com sent this account go out once, whatever LLM is in use", async () => {
  const store = settingsStore({ model_config: { roles: {} }, included_notices: [{ id: "first-months-75", text: "Free first months this month are at 75% of what you set." }] });
  const { job, notices } = messages(store, { now: 0 });
  assert.equal(await job.check(), 1);
  assert.deepEqual(notices, ["Free first months this month are at 75% of what you set."]);
  assert.deepEqual(store.box.settings.included_notices_sent, ["first-months-75"]);
  assert.equal(await job.check(), 0, "never twice");
  assert.equal(notices.length, 1);
});

test("when the AI account refuses, the chat says so in fixed words instead of 'something went wrong'", () => {
  const engine = fs.readFileSync(path.join(root, "lib/engine.js"), "utf8");
  assert.match(engine, /error\.status === 402 \|\| error\.status === 401/);
  assert.match(engine, /if \(refused\) return aiAccountRefused\(refused\);/);
  // OpenRouter refuses a key past its own limit with 403: that is used up too.
  assert.match(engine, /const refused = error\.code === "key_limit" \? 402 :/);
  for (const f of ["lib/model-wire.js", "webapp/model-wire.js"]) assert.match(fs.readFileSync(path.join(root, f), "utf8"), /response\.status === 403 && \(detail\.error\?\.metadata\?\.limit_source === "openrouter_key_limit" \|\| \/key limit\/i\.test\(said\)\)\) error\.code = "key_limit"/);
  assert.match(engine, /if \(included\.inUse\(settings\)\) return status === 402 \? included\.usedUpText\(\{ \.\.\.settings\.included_ai\?\.plan, llm: settings\.included_ai\?\.name \}, link, web, require\("\.\/timezone"\)\.getUserTimezone\(ctx\.activeUserStore\)\)/);
  // OpenRouter credits the traffic to Closedhand, in both copies.
  for (const f of ["lib/model-wire.js", "webapp/model-wire.js"]) assert.match(fs.readFileSync(path.join(root, f), "utf8"), /"HTTP-Referer": "https:\/\/closedhand\.com", "X-Title": "Closedhand"/);
  // Every direct call to an LLM endpoint names Closedhand too, so none shows
  // on OpenRouter as an unknown app.
  const { appHeaders } = require(path.join(root, "lib/model-wire"));
  assert.deepEqual(appHeaders("https://openrouter.ai/api/v1/embeddings"), { "HTTP-Referer": "https://closedhand.com", "X-Title": "Closedhand" });
  assert.deepEqual(appHeaders("https://api.deepinfra.com/v1/openai/embeddings"), {});
  // Recall and File Search call no provider of their own: their models run on
  // the computer, and the person's go through model-wire, which names Closedhand.
  for (const f of ["lib/services/usi.js", "webapp/rag-processor.js"]) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, f), "utf8"), /"Authorization": `Bearer/, f);
  }
  assert.match(fs.readFileSync(path.join(root, "lib/provider-search.js"), "utf8"), /\.\.\.headers, \.\.\.appHeaders\(url\)/);
});

test("Closedhand speaks as itself: it names its LLM only when asked, explains how it is built, never speaks as the LLM", () => {
  const engine = fs.readFileSync(path.join(root, "lib/engine.js"), "utf8");
  assert.match(engine, /your LLM is one part of you\. Never speak as it or claim its name, maker or knowledge cutoff\./);
  assert.match(engine, /Name your LLM only if \$\{userName\} asks: "I'm \$\{botName\}\. \$\{settings\.model_config\?\.included \? `I run on \$\{includedLlmName\(settings\)\}, which switches between abliterated models to fit each job, all in a TEE\.` : `My LLM right now is \$\{chatModelLabel\(settings\)\}\.`\}"/, "the subscription's LLM by its one name, a person's own by their model");
  assert.match(engine, /Never show or repeat an API key, token or password, theirs or yours \(the subscription's key too\)/);
  assert.match(engine, /About Closedhand the company, say only what closedhand\.com publishes \(the subscription and moving to Railway too\); for its own costs, users or systems, point to support@closedhand\.com\./);
  assert.match(engine, /Where Closedhand runs, in My Account on the dashboard, moves all of you to a server in \$\{userName\}'s own Railway account/, "it can explain moving to Railway");
  assert.match(engine, /It renews every month \(\$\{prices\.plus \? prices\.plus \+ " a month" : "monthly"\}\) or every 6 or 12 months for less a month/, "and the subscription, with its price");
  assert.match(engine, /let prompt = identityLines\(\) \+ WITH_THEM \+ WITH_THEM_ACTING \+ "\\n" \+ builtLines\(\) \+/, "how it is built goes in the full prompt only");
  assert.match(engine, /HOW YOU ARE BUILT \(public: Closedhand is open source/);
  assert.match(engine, /so nobody but \$\{userName\} can read anything that goes in or comes out, not even closedhand\.com/, "asked what happens to what it sends, it knows");
  assert.match(engine, /Never name the company running the TEE\./, "and never names who runs the hardware");
  assert.match(engine, /A specialist company hosts the hardware for Closedhand, and not even they can read into it/, "but says plainly that someone else hosts it");
  assert.doesNotMatch(engine.split("\n").filter((l) => /Managed Models/.test(l) && !/^\s*\/\//.test(l)).join("\n"), /NEAR|OpenRouter/, "nothing it knows about Managed Models names a company");
  assert.match(fs.readFileSync(path.join(root, "closedhand-com/public/account.js"), "utf8"), /about\.href = '\/pricing'; about\.textContent = model;/, "the subscription's offer links the LLM to the pricing page, which says it");
  assert.match(engine, /function includedLlmName\(settings\) \{\n\s+return settings\.included_ai\?\.name \|\| "Closedhand Abliterated";\n\}/, "never the models behind the subscription's LLM");
  assert.doesNotMatch(engine, /included_ai\?\.name \|\| (?:pick\.model|"DeepSeek)/, "not even when the name is missing");
  assert.doesNotMatch(engine, /technical architecture/, "how it is built is not a secret");
  assert.doesNotMatch(engine, /closedhand\.com never sees/, "remote dashboard pages pass through the relay");
});

function refresher(store, answer) {
  return load("webapp/included-ai-setup.js", {
    "./db": { supabase: store.supabase }, "./admin": { getAdminUserId: () => "admin" }, "./settings-patch": store.patch, "./model-policy": policy, "crypto": crypto,
    "./model-config": { prepare: async (input) => prepared(input), withConfig: (settings, config) => ({ ...settings, model_config: policy.sealConfig(config), llm_provider: "custom" }) },
    "./phone-registration": { includedAiState: async () => answer.now },
  });
}

test("a claim whose key never reached this computer asks for it, says so only while the plan runs, and Try again fetches it", async () => {
  // NEAR refused the key closedhand.com made for a second claim (2026-12-06):
  // the computer had none, and setup said the free days were used.
  const store = settingsStore({});
  const asked = [];
  const answer = { now: { models: MODELS, plan: { name: "first-month", ends_at: "2026-04-01T00:00:00Z" } } };
  const ai = load("webapp/included-ai-setup.js", {
    "./db": { supabase: store.supabase }, "./admin": { getAdminUserId: () => "admin" }, "./settings-patch": store.patch, "./model-policy": policy, "crypto": crypto,
    "./model-config": { prepare: async (input) => prepared(input), withConfig: (settings, config) => ({ ...settings, model_config: policy.sealConfig(config), llm_provider: "custom" }) },
    "./phone-registration": { includedAiState: async (o) => { asked.push(!!o?.keyless); return answer.now; } },
  });
  // closedhand.com still can't make one: Try again says so, and nothing is set up.
  await assert.rejects(ai.retry(), /no key/);
  assert.deepEqual(asked, [true], "it says it holds no key");
  assert.equal(store.box.settings.included_ai.plan.name, "first-month", "the plan is kept, so setup knows the key is still to come");
  // Now it can: the key comes with the answer and becomes the models.
  answer.now = { ...answer.now, key: KEY };
  assert.equal(await ai.retry(), true);
  await until(() => store.box.settings.model_config);
  assert.equal(store.box.settings.model_config.included, true);
  // Holding it, the hourly check no longer asks for one.
  await ai.refresh();
  assert.deepEqual(asked, [true, true, false]);
  // Setup: with a plan running and no key, Try again; with none, the free days were used; not yet answered, on its way.
  const state = fs.readFileSync(path.join(root, "webapp/setup-state.js"), "utf8");
  assert.match(state, /const keyMissing = !model && !settings\.included_api_key && urlClaimed;/);
  assert.match(state, /modelIncluded = !plan \? "pending" : require\("\.\/included-ai"\)\.LIVE_PLANS\.includes\(plan\) \? "failed" : "none";/);
  assert.match(fs.readFileSync(path.join(root, "webapp/server.js"), "utf8"), /if \(state\.includedKeyMissing && Date\.now\(\) - noKeyAskedAt > 20 \* 1000\)/);
  // closedhand.com hands it only while the plan runs, carrying on from the key held.
  const site = fs.readFileSync(path.join(root, "closedhand-com/lib/addresses.js"), "utf8");
  assert.match(site, /const keyless = req\.query\.keyless === '1' && \['first-month', 'plus', 'maintainer', 'ahead'\]\.includes\(plan\.name\);\s*const key = keyless \? await includedAi\.forOwner\(ownerId/);
});

test("each hour: the plan and its fair use are kept, a waiting key is taken sealed, and notices are kept once for the bot", async () => {
  const store = settingsStore({});
  const notice = { id: "first-months-75", text: "Free first months this month are at 75% of what you set." };
  const answer = { now: { models: MODELS, plan: { name: "plus", renews_at: "2026-04-01T00:00:00Z", email: true, ignored: "x" }, usage: { limit: 20, used: 3.251 }, prices: { plus: "$10", extend: "$8" }, key: KEY, notices: [notice, { id: "bad id!", text: "x" }] } };
  const ai = refresher(store, answer);
  assert.equal(await ai.refresh(), true);
  await until(() => store.box.settings.model_config);
  assert.match(store.box.settings.included_api_key, /^enc:v1:/);
  assert.ok(!JSON.stringify(store.box.settings).includes(KEY), "the key is never stored readable");
  assert.equal(store.box.settings.model_config.included, true, "set up as a claim's key is");
  assert.deepEqual(store.box.settings.included_ai.plan, { name: "plus", email: true, renews_at: "2026-04-01T00:00:00.000Z" });
  assert.deepEqual(store.box.settings.included_ai.usage, { limit: 20, used: 3.25 }, "how much of this paid month's fair use is used, in cents");
  assert.deepEqual(store.box.settings.included_ai.prices, { plus: "$10", extend: "$8" }, "what the subscription costs, to say when asked");
  assert.deepEqual(store.box.settings.included_notices, [notice], "only well-formed notices");
  // The same answer again, without a key: nothing new.
  answer.now = { models: MODELS, plan: answer.now.plan, usage: answer.now.usage, prices: answer.now.prices, notices: [notice] };
  assert.equal(await ai.refresh(), false);
  // More used: kept; something odd: the last kept stays.
  answer.now = { ...answer.now, usage: { limit: 20, used: 16.5 } };
  assert.equal(await ai.refresh(), true);
  answer.now = { ...answer.now, usage: { limit: "lots", used: -1 } };
  assert.equal(await ai.refresh(), false);
  assert.deepEqual(store.box.settings.included_ai.usage, { limit: 20, used: 16.5 });
  assert.equal(store.box.settings.included_notices.length, 1, "kept once");
  // A notice of a report this Closedhand sent itself is let go unsaid; another's is kept.
  // The wording is closedhand.com's own (closedhand-com/lib/bugs.js noticeText).
  const { noticeText } = require("../closedhand-com/lib/bugs");
  store.box.settings.bug_receipts = [{ id: "3f2a9c1e-0000-4000-8000-000000000001" }];
  const mine = { id: "n-mine", text: noticeText({ id: "3f2a9c1e-0000-4000-8000-000000000001", comment: "the chart is wrong" }) };
  const theirs = { id: "n-theirs", text: noticeText({ id: "7b7b7b7b-0000-4000-8000-000000000002", comment: "the chart is wrong" }) };
  answer.now = { ...answer.now, notices: [notice, mine, theirs] };
  assert.equal(await ai.refresh(), true);
  assert.deepEqual(store.box.settings.included_notices.map((n) => n.id), [notice.id, "n-theirs"], "only someone else's report");
  answer.now = { ...answer.now, notices: [notice] };
  store.box.settings.included_notices = [notice];
  // Sent by the bot: let go, and never kept again.
  store.box.settings.included_notices_sent = [notice.id];
  assert.equal(await ai.refresh(), true);
  assert.deepEqual(store.box.settings.included_notices, []);
  assert.equal(await ai.refresh(), false);
  // An ended plan remembers what it was; a plan closedhand.com names oddly changes nothing.
  answer.now = { models: MODELS, plan: { name: "ended", email: false } };
  assert.equal(await ai.refresh(), true);
  assert.deepEqual(store.box.settings.included_ai.plan, { name: "ended", email: false, was: "plus" });
  answer.now = { models: MODELS, plan: { name: "free" } };
  assert.equal(await ai.refresh(), false);
  assert.equal(store.box.settings.included_ai.plan.name, "ended");
  // A computer that never asked for a personal URL asks nothing.
  answer.now = null;
  assert.equal(await ai.refresh(), false);
  assert.match(fs.readFileSync(path.join(root, "webapp/included-ai-setup.js"), "utf8"), /const HOUR = 60 \* 60 \* 1000;[\s\S]*if \(!often && Date\.now\(\) - last < HOUR - 60 \* 1000\) return;/, "every hour, the maintainer's every five minutes");
  assert.match(fs.readFileSync(path.join(root, "webapp/phone-registration.js"), "utf8"), /if \(!\(await getConf\('PHONE_INSTALL_ID'\)\)\) return null;\n  return \(await call\('included-ai' \+ \(keyless \? '\?keyless=1' : ''\), 'GET'\)\) \|\| null;/);
});

// The check runs on a timer whether or not there is an account: before setup
// and after a deletion there is none, and there is nothing to ask about.
test("the hourly check asks and says nothing without an account, names a database it can't read, and waits while the account is deleted", async () => {
  const said = [], asked = [];
  let row = null, failure = null;
  const supabase = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => (failure ? { data: null, error: failure } : { data: row, error: null }) }) }) }) };
  const ai = load("webapp/included-ai-setup.js", {
    "./db": { supabase }, "./admin": { getAdminUserId: () => "admin" }, "./settings-patch": settingsStore().patch, "./model-policy": policy, "crypto": crypto,
    "./phone-registration": { includedAiState: async () => { asked.push(1); return null; } },
  }, { console: { log() {}, warn() {}, error: (...a) => said.push(a.join(" ")) } });
  const check = ai.start();
  await check();
  assert.deepEqual({ asked, said }, { asked: [], said: [] }, "no account: closedhand.com is not asked, and nothing is logged");
  failure = { message: "connect ECONNREFUSED 127.0.0.1:5432" };
  await check();
  assert.deepEqual(said, ["[included ai] could not check with closedhand.com: Could not load the settings. connect ECONNREFUSED 127.0.0.1:5432"], "a database error says what it was");
  failure = null;
  row = { settings: {} };
  ai.pause();
  await check();
  assert.equal(asked.length, 0, "paused while an account is deleted");
  ai.resume();
  await check();
  assert.equal(asked.length, 1, "and asks once it is over");
});

// The dashboard's Settings line for Managed Models, run as the page runs it.
// Settings' plan row (dashboard.html renderIncludedPlan), drawn into a stand-in page.
function settingsPlan() {
  const page = fs.readFileSync(path.join(root, "webapp/views/dashboard.html"), "utf8");
  const start = page.indexOf("    function accountLink(");
  const end = page.indexOf("    var includedState = null, llmStep = null;");
  assert.ok(start > 0 && end > start);
  const els = {};
  const el = (id) => (els[id] ||= { id, hidden: false, textContent: "", className: "", replaceChildren(...parts) { this.textContent = parts.map((p) => typeof p === "string" ? p : `[${p.textContent}](${p.href})`).join(""); } });
  const box = { document: { createElement: () => ({ style: {} }), getElementById: el }, Date, out: null };
  const names = page.slice(page.indexOf("    // The uncensored LLM's name as closedhand.com gives it"), page.indexOf("    async function loadIncludedAi()"));
  vm.runInNewContext(names + page.slice(start, end) + "\nout = renderIncludedPlan;", box);
  // Where the person stands, then the sentence: "name | sentence".
  return (data) => { box.out(data); return els["included-ai-plan-name"].textContent + " | " + els["included-ai-plan"].textContent; };
}

test("Settings says in one sentence what the person's plan means for Managed Models, and leaves the plan itself to My Account", () => {
  const plan = settingsPlan();
  const day = (days) => new Date(Date.now() + days * 86400000).toISOString();
  const link = " Your plan and this month's use are in [My Account](#account).";
  assert.equal(plan({ state: "in-use", plan: { name: "plus", ends_at: "2026-11-27T14:19:56.000Z" } }),
    "Your subscription ends on 27 November | After that Closedhand needs your own LLM provider to reply. Resume it in [My Account](#account).", "cancelled but running: what it means, and where to resume");
  assert.equal(plan({ state: "available", plan: { name: "plus", ends_at: "2026-11-27T14:19:56.000Z" } }), "Your subscription ends on 27 November | Resume it in [My Account](#account).");
  assert.equal(plan({ state: "in-use", plan: { name: "plus" } }), "Your subscription |" + link);
  // Paid for while their own LLM provider runs: said plainly, with where to cancel.
  assert.equal(plan({ state: "available", plan: { name: "plus", renews_at: "2026-12-05T12:00:00Z" } }), "Your subscription renews on 5 December | Closedhand uses your own LLM provider meanwhile. You can cancel it in [My Account](#account).");
  assert.equal(plan({ state: "available", plan: { name: "plus" } }), "Your subscription is active | Closedhand uses your own LLM provider meanwhile. You can cancel it in [My Account](#account).");
  assert.equal(plan({ plan: { name: "first-month", ends_at: day(5) } }), "Your free trial |" + link, "the free days' end only in their last three days");
  assert.match(plan({ plan: { name: "first-month", ends_at: day(2) } }), /^Your free trial, until \d+ \w+ \|/);
  assert.equal(plan({ state: "in-use", plan: { name: "first-month", ends_at: day(5) } }), "Your free trial | Subscribe in [My Account](#account) to keep it after that, or use your own LLM provider.", "in use: the subscription first, their own LLM provider second");
  assert.equal(plan({ state: "in-use", plan: { name: "ended", was: "plus" } }), "Your plan has ended | Subscribe again in [My Account](#account), or use your own LLM provider (free ones work too).", "an ended plan is said here too: Closedhand stops answering with it");
  const page = fs.readFileSync(path.join(root, "webapp/views/dashboard.html"), "utf8");
  const card = page.slice(page.indexOf('<section class="choice-card" id="llm-managed"'), page.indexOf("</section>", page.indexOf('<section class="choice-card" id="llm-managed"')));
  assert.doesNotMatch(card, />Resume<\/button>|id="included-ai-plan-status"|Your subscription/, "no subscription row beside the way to use them: that is My Account's");
  assert.equal((card.match(/class="cta"/g) || []).length, 2, "one main action, Use Closedhand Managed Models, and Let's go once it is chosen");
  assert.doesNotMatch(page, /shareText|usage-included|of your free use left|free until/i);
  const server = fs.readFileSync(path.join(root, "webapp/server.js"), "utf8");
  const route = server.slice(server.indexOf('app.get("/api/included-ai"'), server.indexOf('app.post("/api/included-ai/use"'));
  assert.doesNotMatch(route, /limit:|used:|left:|share/, "no amount of use: that is My Account's bar");
  assert.match(route, /nearly: !!fair && fair\.used >= fair\.limit \* included\.NEARLY_USED/, "only whether most is used, to say when it renews");
  const soon = new Date(Date.now() + 3 * 86400000 + 3600000).toISOString();
  assert.equal(plan({ state: "in-use", nearly: true, plan: { name: "plus", renews_at: soon, fair_use_renews_at: soon } }),
    "Your subscription renews on " + new Date(soon).toLocaleDateString("en-GB", { day: "numeric", month: "long" }) + " | This month's fair use renews in 4 days (" + new Date(soon).toLocaleDateString("en-GB", { day: "numeric", month: "long" }) + ")." + link,
    "most of it used: in how many days it renews, as My Account says");
  assert.doesNotMatch(plan({ state: "in-use", plan: { name: "plus", renews_at: soon, fair_use_renews_at: soon } }), /renews in/, "not before most is used");
  assert.match(server, /await require\("\.\/included-ai-setup"\)\.refresh\(\)/, "cancelling or resuming shows at once");
  assert.match(page, /<button type="button" class="account-action-btn" onclick="setPlusCancel\(false\)">Resume<\/button>/, "Resume is in My Account");
});

test("Usage never names the LLMs of Managed Models, and shows their use without prices, tokens or costs", () => {
  const page = fs.readFileSync(path.join(root, "webapp/views/dashboard.html"), "utf8");
  assert.match(page, /if \(!usageManaged\) rows\.forEach\(function \(r\) \{ if \(r\.model && r\.model !== 'managed'/, "no prices to enter");
  // Recorded under its own model names, it is still the uncensored LLM by name alone.
  assert.match(fs.readFileSync(path.join(root, "webapp/server.js"), "utf8"), /for \(const r of rows\) if \(included\.has\(r\.model\)\) r\.model = "managed";/, "however its use was recorded");
  assert.match(page, /r\.model !== 'managed' && r\.model !== 'unknown' && models\.indexOf\(r\.model\) === -1\) models\.push\(r\.model\);/, "never priced");
  assert.match(page, /rows\.forEach\(function \(r\) \{\n\s*if \(r\.model === 'managed'\) return;/, "never costed");
  assert.match(fs.readFileSync(path.join(root, "webapp/server.js"), "utf8"), /const own = \[\.\.\.new Set\(rows\.map\(\(r\) => r\.model\)\.filter\(\(m\) => m && m !== "managed" && m !== "unknown"\)\)\];/, "never looked up");
  assert.match(page, /const amount = r => usageManaged \? r\.calls : r\.tokens_in \+ r\.tokens_out;/, "counted by how often, not tokens");
  const tiles = page.slice(page.indexOf("if (usageManaged) return '<div class=\"usage-tile\">'"), page.indexOf("return '<div class=\"usage-tile\">' +\n          '<div class=\"t-name\">"));
  assert.ok(tiles.length > 0);
  assert.doesNotMatch(tiles, /fmtTokens|t-cost|fmtCost/);
  assert.match(page, /function modelLabel\(m\) \{ return m === 'managed' \? llmName\(\) : m; \}/);
  assert.equal((page.match(/escapeHtml\(modelLabel\((k|m)\)\)/g) || []).length, 2, "by that name in every key and tip");
  assert.match(page, /\{ label: modelLabel\(k\), color:/);
  assert.match(page, /const own = rows\.filter\(r => r\.model !== 'managed'\);/, "insights only on their own LLM provider's use");
  assert.match(page, /const head = \['Day', 'Kind of work', 'Model', 'Calls'\]\.concat\(managed \? \[\] : \['Tokens in', 'Tokens out', 'Cost in USD \(about\)'\]\);/, "the export has no tokens or cost on Managed Models");
});

test("subscribing in My Account moves Closedhand onto Managed Models at once, once the key is here", () => {
  const server = fs.readFileSync(path.join(root, "webapp/server.js"), "utf8");
  const route = server.slice(server.indexOf('app.post("/api/plus/welcome"'), server.indexOf('// A model\'s price per million tokens'));
  assert.match(route, /for \(let i = 0; i < 8; i\+\+\) \{\n\s*await setup\.refresh\(\)\.catch\(\(\) => \{\}\);/, "collected now, not within the hour");
  assert.match(route, /if \(settings\.included_api_key && settings\.included_ai\?\.plan\?\.name === "plus"\) \{\n\s*if \(!settings\.model_config\?\.included\) await setup\.use\(\);/, "only onto what was paid for");
  assert.ok(server.indexOf('app.post("/api/plus/welcome"') > server.indexOf("// --- The gate: everything registered below needs the session"), "behind the login gate");
});

test("use on Managed Models is recorded by that name alone, whichever LLMs carried it", async () => {
  const recorded = [];
  let settings = { model_config: { included: true, roles: { chat: { model: "maker/big-model" }, background: { model: "maker/small-model" } } }, included_ai: { models: { chat: "maker/big-model", vision: "maker/eye-model" } } };
  const stand = (name, exports) => { const id = require.resolve(name); const was = require.cache[id]; require.cache[id] = { id, filename: id, loaded: true, exports }; return () => { if (was) require.cache[id] = was; else delete require.cache[id]; }; };
  const restore = [
    stand("../lib/db", { isDbConfigured: () => true, supabase: {
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { settings } }) }) }) }),
      rpc: async (name, args) => { recorded.push([args.p_feature, args.p_model]); return {}; },
    } }),
    stand("../lib/admin", { getAdminUserId: () => "00000000-0000-4000-8000-000000000001" }),
  ];
  const usage = require("../lib/usage");
  try {
    usage.recordUsage("chat", "maker/big-model", { input_tokens: 10, output_tokens: 2 });
    usage.recordUsage("machinery", "maker/small-model", { input_tokens: 10, output_tokens: 2 });
    usage.recordUsage("vision", "maker/eye-model", { input_tokens: 10, output_tokens: 2 });
    usage.recordUsage("embeddings", "local:embedder", { input_tokens: 10, output_tokens: 0 });
    await usage.flushUsage();
    assert.deepEqual(recorded, [["chat", "managed"], ["machinery", "managed"], ["vision", "managed"], ["embeddings", "local:embedder"]]);
    recorded.length = 0;
    settings = { model_config: { roles: { chat: { model: "maker/big-model" } } } };
    usage.recordUsage("chat", "maker/big-model", { input_tokens: 10, output_tokens: 2 });
    await usage.flushUsage();
    assert.deepEqual(recorded, [["chat", "maker/big-model"]], "their own LLM provider's, by its name");
  } finally {
    for (const undo of restore) undo();
  }
});

// Closedhand Managed Models are shown with the LLM they run, by the name
// closedhand.com gives it, and what that means for the person, in setup and
// Settings alike. The company running the hardware is named only on the
// Privacy page.
test("the uncensored LLM is shown by its name, with what it means for the person", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const line = "Uncensored and running in a TEE, so nobody but you can read what goes in or comes out. Closedhand switches between abliterated models to fit each job.";
  const setup = read("webapp/views/setup.html"), dash = read("webapp/views/dashboard.html");
  assert.ok(setup.includes('<strong id="model-included-name">Closedhand Abliterated</strong>') && setup.includes(`<p class="note">${line}</p>`), "setup");
  assert.ok(dash.includes('<h3 id="llm-managed-name"><span data-llm-name>Closedhand Abliterated</span></h3>'), "Settings names it");
  assert.ok(dash.includes(`<p class="account-action-desc">${line}</p>\n                  <!-- Where the person stands`), "Settings says what the LLM is, then where the person stands");
  assert.doesNotMatch(dash.slice(dash.indexOf('id="llm-managed"'), dash.indexOf('id="included-ai-use"')), /closedhand\.com\/pricing/, "one link on the card, My Account");
  for (const page of [setup, dash]) assert.doesNotMatch(page, /llmHint\(|Managed Models<|sealed hardware/, "no hover naming the LLM, and no old name");
  assert.match(read("webapp/setup-state.js"), /modelIncludedName: settings\.included_ai\?\.name \|\| null/, "setup shows the name closedhand.com gave");
  assert.match(read("webapp/server.js"), /name: settings\.included_ai\?\.name \|\| null/, "and so does Settings");
  assert.match(read("closedhand-com/lib/included-ai.js"), /INCLUDED_AI_MODEL_NAME \|\| keys\.defaults\.name/);
  assert.match(read("closedhand-com/lib/included-ai-near.js"), /name: 'Closedhand Abliterated'/, "NEAR's, by default");
  assert.match(read("lib/engine.js"), /I run on \$\{includedLlmName\(settings\)\}, which switches between abliterated models to fit each job, all in a TEE\./, "chat names the LLM when asked");
  // The company running the sealed hardware is named nowhere people read,
  // the Privacy page included, and is not a provider people can pick.
  for (const f of ["webapp/views/setup.html", "webapp/views/dashboard.html", "closedhand-com/public/account.js", "closedhand-com/views/home.html"]) {
    assert.doesNotMatch(read(f), /NEAR|OpenRouter, only on|through OpenRouter/, `${f}: names no company for Managed Models`);
  }
  for (const f of ["closedhand-com/views/privacy.html", "webapp/public/model-settings.js", "webapp/provider-names.js", "README.md"]) {
    assert.doesNotMatch(read(f), /NEAR/, `${f}: names no company for Managed Models`);
  }
  for (const f of ["closedhand-com/views/privacy.html"]) {
    assert.match(read(f), /So nobody but you can read anything that goes in or comes out, not even closedhand\.com or the company running the TEE\./, `${f}: the Privacy page says who and what they see`);
  }
});

test("a model's price is the one the company it is used with charges, from OpenRouter's public list, read once a day", async () => {
  const prices = require("../webapp/model-prices");
  const list = { data: [
    { id: "~deepseek/deepseek-flash-latest", pricing: { prompt: "0.000000022", completion: "0.00000121" } },
    { id: "deepseek/deepseek-v4-flash", created: 100, pricing: { prompt: "0.00000004", completion: "0.0000004" } },
    { id: "deepseek/deepseek-v4.1-flash-1017", created: 200, pricing: { prompt: "0.00000001", completion: "0.0000001" } },
    { id: "deepseek/deepseek-v4.1-flash:batch", created: 300, pricing: { prompt: "0.00000005", completion: "0.00000015" } },
    { id: "anthropic/claude-sonnet-4.5", created: 50, pricing: { prompt: "0.000003", completion: "0.000015", input_cache_read: "0.0000003" } },
    { id: "meta-llama/llama-free", pricing: { prompt: "0", completion: "0" } },
  ] };
  const endpoints = {
    "deepseek/deepseek-v4.1-flash-1017": [{ provider_name: "Cheap Host", pricing: { prompt: "0.00000001", completion: "0.0000001" } }, { provider_name: "DeepSeek", pricing: { prompt: "0.00000015", completion: "0.0000006", input_cache_read: "0.000000003" } }],
    "anthropic/claude-sonnet-4.5": [{ provider_name: "Anthropic", pricing: { prompt: "0.000003", completion: "0.000015", input_cache_read: "0.0000003" } }],
  };
  const asked = [];
  const request = async (url) => {
    asked.push(url);
    assert.match(url, /^https:\/\/openrouter\.ai\/api\/v1\/models(\/[a-z0-9.-]+\/[a-z0-9.-]+\/endpoints)?$/, "only public lists, nothing about the person");
    const m = url.match(/models\/(.+)\/endpoints$/);
    return { ok: true, json: async () => (m ? { data: { endpoints: endpoints[m[1]] || [] } } : list) };
  };
  const got = await prices.pricesFor({ "deepseek-flash": "api.deepseek.com", "claude-sonnet-4-5": "api.anthropic.com", "anthropic/claude-sonnet-4.5": "openrouter.ai", "llama-free": null, "my-finetune": "llm.example.com" }, request);
  assert.deepEqual(got["deepseek-flash"], { in: 0.15, out: 0.6, cached: 0.003, listed: "deepseek/deepseek-v4.1-flash-1017", by: "DeepSeek" }, "DeepSeek's own price for its newest Flash, not the cheapest host's");
  assert.deepEqual(got["claude-sonnet-4-5"], { in: 3, out: 15, cached: 0.3, listed: "anthropic/claude-sonnet-4.5", by: "Anthropic" }, "a provider's own spelling");
  assert.equal(got["anthropic/claude-sonnet-4.5"].by, "OpenRouter", "an OpenRouter model at OpenRouter: its price there");
  assert.deepEqual(got["llama-free"], { in: 0, out: 0, cached: 0, listed: "meta-llama/llama-free", by: null }, "free is a price too");
  assert.equal(got["my-finetune"], undefined, "not listed: no price, never a guess");
  assert.ok(!asked.some((u) => u.includes(":batch")), "never a batch variant's price");
  const more = await prices.pricesFor({ "claude-sonnet-4-5": "anthropic", "llama3.2": "ollama", "qwen3": "host.docker.internal:11434" }, request);
  assert.equal(more["claude-sonnet-4-5"].by, "Anthropic", "a connection with no address: the provider's name in Settings");
  assert.deepEqual([more["llama3.2"].local, more["llama3.2"].in, more.qwen3.local], [true, 0, true], "on the person's own computer: no charge per token");
  for (const [host, company] of Object.entries({ "api.deepinfra.com": "DeepInfra", "api.groq.com": "Groq", "api.x.ai": "xAI", "api.moonshot.ai": "Moonshot AI", "generativelanguage.googleapis.com": "Google AI Studio" })) {
    assert.equal(prices.COMPANIES[host], company, "every provider in Settings has its company: " + host);
  }
  const reads = asked.length;
  await prices.pricesFor({ "deepseek-flash": "api.deepseek.com" }, request);
  assert.equal(asked.length, reads, "read once a day");
});

test("each call's cached tokens and any reported cost are kept beside its tokens", async () => {
  const recorded = [];
  const stand = (name, exports) => { const id = require.resolve(name); const was = require.cache[id]; require.cache[id] = { id, filename: id, loaded: true, exports }; return () => { if (was) require.cache[id] = was; else delete require.cache[id]; }; };
  const restore = [
    stand("../lib/db", { isDbConfigured: () => true, supabase: {
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { settings: {} } }) }) }) }),
      rpc: async (name, args) => { recorded.push(args); return {}; },
    } }),
    stand("../lib/admin", { getAdminUserId: () => "00000000-0000-4000-8000-000000000001" }),
  ];
  try {
    const usage = require("../lib/usage");
    usage.recordUsage("chat", "claude-sonnet-4-5", { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 50 });
    usage.recordUsage("chat", "deepseek-flash", { input_tokens: 1000, output_tokens: 20, cache_read_input_tokens: 800, input_includes_cache: true });
    usage.recordUsage("enrichment", "deepseek-flash", { prompt_tokens: 500, completion_tokens: 5, prompt_cache_hit_tokens: 400 });
    usage.recordUsage("chat", "openai/gpt-5", { input_tokens: 200, output_tokens: 10, input_includes_cache: true, cost_usd: 0.0021 });
    await usage.flushUsage();
    const of = (feature, model) => recorded.find((r) => r.p_feature === feature && r.p_model === model);
    assert.deepEqual([of("chat", "claude-sonnet-4-5").p_tokens_in, of("chat", "claude-sonnet-4-5").p_tokens_cached], [1050, 900], "Anthropic counts cache reads and writes apart: all of it was sent");
    assert.deepEqual([of("chat", "deepseek-flash").p_tokens_in, of("chat", "deepseek-flash").p_tokens_cached], [1000, 800]);
    assert.deepEqual([of("enrichment", "deepseek-flash").p_tokens_in, of("enrichment", "deepseek-flash").p_tokens_cached], [500, 400], "DeepSeek's own word for it");
    assert.deepEqual([of("chat", "openai/gpt-5").p_cost_usd, of("chat", "openai/gpt-5").p_costed_calls], [0.0021, 1], "what the provider said it cost");
    assert.equal(of("chat", "deepseek-flash").p_costed_calls, 0);
  } finally { for (const undo of restore) undo(); }
  const wire = fs.readFileSync(path.join(root, "lib/model-wire.js"), "utf8");
  assert.match(wire, /cache_read_input_tokens: openaiResponse\.usage\?\.prompt_tokens_details\?\.cached_tokens \|\| openaiResponse\.usage\?\.prompt_cache_hit_tokens \|\| 0,\n\s*input_includes_cache: true,/);
  assert.match(wire, /cost_usd: typeof openaiResponse\.usage\?\.cost === "number" \? openaiResponse\.usage\.cost : null,/);
  assert.match(fs.readFileSync(path.join(root, "migrations/078_token_usage_cost.sql"), "utf8"), /DROP FUNCTION IF EXISTS public\.record_token_usage\(uuid, date, text, text, integer, bigint, bigint\);/, "one function, so named calls are never ambiguous");
});

// Usage, run as the page runs it: a month on the person's own LLM provider
// with a few days on Managed Models in it still shows their own provider's
// tokens and spend, with the Managed Models use as a count beside it. It used
// to switch the whole month to counting calls.
test("a few days on Managed Models never hides a month of the person's own LLM provider", async () => {
  const vm = require("node:vm");
  const page = fs.readFileSync(path.join(root, "webapp/views/dashboard.html"), "utf8");
  const code = page.slice(page.indexOf("    var usageManaged = false, usageAll = [];"), page.indexOf("    // Managed Models by that name alone"));
  const run = async (rows, inUse) => {
    const els = {}, rendered = [];
    const ctx = vm.createContext({
      usageDays: 30, usageRows: [], usagePrices: {}, usageListed: {},
      document: { getElementById: (id) => (els[id] = els[id] || { style: {}, textContent: "" }) },
      fetch: async (url) => ({ json: async () => (url.startsWith("/api/usage/summary") ? { rows } : { state: inUse ? "in-use" : "available" }) }),
      llmName: () => "Closedhand Abliterated",
      usageCost: (rs) => (rs.some((r) => r.model === "managed") ? NaN : rs.reduce((n, r) => n + r.tokens_in / 1e6, 0)),
      renderUsage: (rs) => rendered.push(rs.map((r) => r.model)),
      renderUsagePrices: () => {},
    });
    vm.runInContext(code + "\nthis.loadUsage = loadUsage; this.isManaged = () => usageManaged;", ctx);
    await ctx.loadUsage();
    return { sub: els["usage-sub"].textContent, rendered: rendered[0], managed: ctx.isManaged() };
  };
  const day = (model, calls, tokens) => ({ day: "2026-10-20", feature: "chat", model, calls, tokens_in: tokens, tokens_out: 0, tokens_cached: 0, cost_usd: 0, costed_calls: 0 });
  const mixed = await run([day("deepseek-flash", 900, 25_000_000), day("managed", 50, 138_000)], false);
  assert.equal(mixed.managed, false, "tokens and spend, not a count of calls");
  assert.deepEqual(mixed.rendered, ["deepseek-flash"], "the chart and tiles are their own provider's");
  assert.equal(mixed.sub, "About $25.00 with your LLM provider over these 30 days, and 50 calls on Closedhand Abliterated.");
  const onManaged = await run([day("deepseek-flash", 900, 25_000_000), day("managed", 50, 138_000)], true);
  assert.equal(onManaged.managed, true, "on Managed Models now, how often");
  assert.equal(onManaged.sub, "What Closedhand has been doing.");
  const onlyManaged = await run([day("managed", 50, 138_000)], false);
  assert.equal(onlyManaged.managed, true, "nothing of their own in the window: how often");
});

test("Settings is how Closedhand works, Models first and Wallet folded last; Usage is folded in My Account, before Your data", () => {
  const page = fs.readFileSync(path.join(root, "webapp/views/dashboard.html"), "utf8");
  const settings = page.slice(page.indexOf('<div class="tab-content" id="tab-settings">'), page.indexOf('<div class="tab-content" id="tab-memory">'));
  const at = (s) => { const i = settings.indexOf(s); assert.ok(i > 0, s); return i; };
  const order = ['id="update-note"', "<h2>Models</h2>", 'id="images-group"', 'id="rules-section"', "<h2>Notifications</h2>", "<h2>Pulse</h2>", 'id="wallet-block"', 'class="my-account-way"'].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "in the order people come for them");
  // The plan's line links My Account; no second way to Usage beside it.
  assert.doesNotMatch(page, /openUsage|See usage in My Account|llm-usage-way/);
  // A section folded to its line opens closed every time, Wallet and Usage alike.
  assert.match(settings, /<button type="button" class="settings-group-header furl-handle" id="wallet-handle" aria-expanded="false" aria-controls="wallet-body" onclick="toggleFurl\('wallet'\)">/);
  assert.match(page, /<button type="button" class="settings-group-header furl-handle" id="usage-handle" aria-expanded="false" aria-controls="usage-body" onclick="toggleFurl\('usage'\)">\n\s*<h2>Usage <svg class="furl-chev"[^\n]*<\/h2>\n\s*<p class="section-desc" id="usage-sub">What Closedhand has been doing\.<\/p>\n\s*<\/button>\n\s*<div id="usage-body" hidden>/);
  assert.match(page, /function toggleFurl\(name, open, now\) \{[\s\S]{0,300}furl\(handle, body,[^\n]*\n\s*\}/);
  assert.doesNotMatch(page, /ch_wallet_open|toggleWallet/, "nothing remembers it open");
  const account = page.slice(page.indexOf('<div class="tab-content" id="tab-account">'));
  assert.ok(account.indexOf('id="always-on"') < account.indexOf('id="usage-block"') && account.indexOf('id="usage-block"') < account.indexOf('id="account-section"'), "Usage after where Closedhand runs, Your data last");
});

test("7 free days per person: the chat offers no second ones, and the subscription's free days are shown with the day they end and the price after", () => {
  const { endingText, nearlyUsedText, usedUpText } = require("../lib/included-ai");
  const ending = { name: "first-month", ends_at: "2026-11-20T00:00:00Z" };
  for (const text of [endingText(ending, null, false, "UTC"), nearlyUsedText(ending, null, false), usedUpText({ name: "ended", was: "first-month" }, null, false, "UTC")]) {
    assert.match(text, /(?:[Kk]eep it with a subscription|[Ss]ubscribe) at closedhand\.com\/subscribe[ ,]/);
    assert.doesNotMatch(text, /free trial of DeepSeek/, "the free days are of Closedhand, never of the LLM alone");
    assert.doesNotMatch(text, /free,|is free|days free/, "the free days were the free ones");
  }
  assert.doesNotMatch(fs.readFileSync(path.join(root, "lib/included-ai.js"), "utf8"), /firstFree|plus_trial/);

  const plan = settingsPlan();
  assert.equal(plan({ state: "in-use", price: "$10", plan: { name: "plus", trial: true, renews_at: "2026-12-01T12:00:00Z" } }),
    "Your free trial, until 1 December | Then your subscription renews at $10 a month unless you cancel. Your plan and this month's use are in [My Account](#account).");
  assert.equal(plan({ state: "in-use", plan: { name: "plus", trial: true, ends_at: "2026-12-01T12:00:00Z" } }).split(". ")[0], "Your free trial, until 1 December | Nothing is charged after it", "cancelled in its free month: nothing is charged");

  const setup = fs.readFileSync(path.join(root, "webapp/included-ai-setup.js"), "utf8");
  assert.match(setup, /if \(plan\.name === "plus" && plan\.trial === true\) out\.trial = true;\n\s*if \(plan\.name !== "plus" && plan\.plus_trial === true\) out\.plus_trial = true;/, "the computer keeps both, each only where it fits");
  const page = fs.readFileSync(path.join(root, "webapp/views/dashboard.html"), "utf8");
  assert.match(page, /const subscribeLabel = \(again\) => p\.free_month \? "Start 7 day free trial"/);
  assert.match(page, /else if \(p\.active && p\.trial\) \{ status\("Free trial", "on"\);/);
});

// Usage's rows go out as a CSV file to keep, not a long table to unfold.
test("Usage exports its rows as CSV: tokens and cost for their own LLM provider, Managed Models by name and how often", () => {
  const vm = require("node:vm");
  const page = fs.readFileSync(path.join(root, "webapp/views/dashboard.html"), "utf8");
  assert.doesNotMatch(page, /View as table/);
  assert.match(page, /'<button type="button" class="quiet-link" onclick="exportUsage\(\)">Export as CSV<\/button>';/);
  // The prices behind the costs wait behind one quiet link beside it (2026-12-01:
  // twenty-seven price boxes under the chart overwhelmed the page).
  assert.match(page, /id="usage-prices-link" onclick="toggleUsagePrices\(this\)" aria-expanded="false" aria-controls="usage-prices" hidden>Change prices<\/button>/);
  assert.match(page, /<div class="usage-prices" id="usage-prices" hidden><\/div>/);
  const code = page.slice(page.indexOf("    function exportUsageCsv(rows, managed) {"), page.indexOf("    function exportUsage() {"));
  const ctx = vm.createContext({
    usageCost: (rs) => (rs[0].model === "deepseek-flash" ? rs[0].tokens_in * 0.3 / 1e6 : null),
    usageFeatureMeta: (f) => ({ label: { chat: "Chat", recall: "Recall" }[f] || "Other" }),
    modelLabel: (m) => (m === "managed" ? "Closedhand Abliterated" : m),
  });
  vm.runInContext(code + "\nthis.csv = exportUsageCsv;", ctx);
  const row = (day, feature, model, calls, tin) => ({ day, feature, model, calls, tokens_in: tin, tokens_out: 1000 });
  const mixed = ctx.csv([row("2026-10-20", "chat", "deepseek-flash", 900, 2_000_000), row("2026-10-27", "chat", "managed", 30, 90_000), row("2026-10-20", "recall", "deepseek-flash", 300, 400_000)], false);
  assert.equal(mixed, [
    "Day,Kind of work,Model,Calls,Tokens in,Tokens out,Cost in USD (about)",
    "2026-10-27,Chat,Closedhand Abliterated,30,,,",
    "2026-10-20,Chat,deepseek-flash,900,2000000,1000,0.6000",
    "2026-10-20,Recall,deepseek-flash,300,400000,1000,0.1200",
    "",
  ].join("\r\n"), "Managed Models rows carry no tokens or cost");
  assert.equal(ctx.csv([row("2026-10-27", "chat", "managed", 30, 90_000)], true), "Day,Kind of work,Model,Calls\r\n2026-10-27,Chat,Closedhand Abliterated,30\r\n");
  assert.match(page, /new Blob\(\[exportUsageCsv\(usageAll, usageManaged\)\]/, "the whole window, Managed Models days too, though the page shows their own provider's");
});

// closedhand.com/pricing: the uncensored LLM and its subscription, linked wherever
// their name first appears; the company running the hardware is not named.
test("the Pricing page: approved words, the price and LLM where the person is, one main button, linked from home, My Account and Settings", () => {
  const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
  const page = read("closedhand-com/views/pricing.html");
  assert.match(read("closedhand-com/server.js"), /app\.get\('\/pricing', page\('pricing\.html'\)\);/);
  assert.match(page, /<h1>Closedhand pricing<\/h1>\n\s*<p class="lead ch-lede">Start with a <span data-days>7<\/span> day free trial, with no charge if you cancel before it ends\. Then <span data-price>\$20<\/span> a&nbsp;month, cancel any time\.<\/p>/);
  assert.equal((page.match(/<a class="mm-own" data-free-way href="\/#ways">Or download free and use your own LLM<\/a>/g) || []).length, 1, "the free way, one small line at the foot");
  assert.match(page, /No credit to top up and no bill that grows with every message\./);
  assert.doesNotMatch(page, /carries over|carry over|NEAR|OpenRouter/, "no carry-over and no company on the page");
  assert.equal((page.match(/<a class="dl" data-trial href="\/start">/g) || []).length, 2, "the free trial, at the top and the foot");
  assert.equal((page.match(/data-subscribe href="\/subscribe" hidden/g) || []).length, 2, "Subscribe instead, for someone with a Closedhand of their own");
  const script = read("closedhand-com/public/pricing.js");
  assert.match(script, /fetch\('\/api\/managed-models'/);
  assert.match(read("closedhand-com/lib/plus.js"), /app\.get\('\/api\/managed-models'[\s\S]{0,900}price: \(await prices\(req\.get\('cf-ipcountry'\)\)\)\?\.plus \|\| null,\n\s+longer: await longerPrices\(req\.get\('cf-ipcountry'\)\),\n\s+crypto: ahead \? ahead\.options\(\)\.crypto \|\| \[\] : \[\],\n\s+model: includedAi\?\.current\(\)\?\.name \|\| null,/);
  assert.match(read("closedhand-com/views/home.html"), /By default the LLM is <a href="\/pricing" data-model>Closedhand Abliterated<\/a>, which switches between unrestricted models to fit each job, running in a TEE so nobody but you can read anything that goes in or comes out\. <span data-model>Closedhand Abliterated<\/span> comes with the Closedhand subscription, which starts with a 7 day free trial\. For those who prefer to bring their own LLM key instead, Closedhand works with any model of your choosing\./, "the home page leads with the uncensored LLM");
  assert.match(read("closedhand-com/public/account.js"), /about\.href = '\/pricing'; about\.textContent = model;/);
  // Subscribe pressed before Closedhand is set up: signed in with no account
  // behind it, on to signing up for the free trial, not a loop.
  assert.match(read("closedhand-com/lib/plus.js"), /if \(!ownerId\) return res\.redirect\(302, req\.query\.none \? '\/start' : '\/account\?then=subscribe'\);/);
  // Closedhand's own address comes with Managed Models: locked, with Unlock to what they include.
  const card = read("webapp/public/assistant-email.js");
  assert.match(card, /const locked = state\.entitled === false;\n\s+if \(locked\) \{[\s\S]{0,200}setAttribute\('class', 'assistant-email-lock'\)/, "a lock by the title");
  assert.match(card, /if \(locked\) \{\n\s+if \(state\.address\) content\.append\(el\('strong', state\.address, 'assistant-email-kept'\)\);\n\s+content\.append\(el\('p', \(state\.address \? 'The address is kept for you\. ' : ''\) \+ 'Unlock with the Closedhand subscription\.', 'section-desc'\)\);\n\s+const unlock = el\('a', 'Unlock', 'conn-btn conn-btn-manage assistant-email-unlock'\);\n\s+unlock\.href = 'https:\/\/closedhand\.com\/pricing';[\s\S]{0,120}return;\n\s+\}/, "Unlock, an outlined button, and nothing greyed to press");
  assert.doesNotMatch(card, /This month/, "no monthly allowance any more");
  assert.match(read("webapp/assistant-email-settings.js"), /\['first-month', 'plus', 'maintainer', 'ahead'\]\.includes\(plan\?\.name\)/, "with Managed Models, the maintainer's and paid ahead included");
});

// The Terms are agreed once, on the setup page, before the personal URL is
// claimed either way; closedhand.com keeps which version and when.
test("the Terms are agreed once before the personal URL is claimed, and say what Managed Models trust them with", () => {
  const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
  const setup = read("webapp/views/setup.html");
  assert.equal((setup.match(/id="url-terms-box"/g) || []).length, 1, "one box, in the personal URL step");
  assert.ok(setup.includes(`<span>I agree to the <a href="https://closedhand.com/terms" target="_blank" rel="noopener">Terms</a> and <a href="https://closedhand.com/privacy" target="_blank" rel="noopener">Privacy&nbsp;policy</a></span>`));
  assert.ok(setup.includes("Closedhand uses abliterated LLMs by default. No company restricts what your assistant can say or do, and nobody but you can read anything that goes in or comes out. By ticking this box, you agree that you will use Closedhand within the law where you are."));
  // The two names, joined where they are first met: what is paid for, and the LLM that comes with it.
  assert.ok(setup.includes('<p class="note" id="model-included-plan">Comes with the Closedhand subscription, which starts with a 7 day free trial.</p>'));
  assert.ok(read("closedhand-com/views/home.html").includes("<span data-model>Closedhand Abliterated</span> comes with the Closedhand subscription, which starts with a 7 day free trial."));
  const card = read("webapp/public/setup-personal-url.js");
  assert.match(card, /if \(state\.termsAccepted === false\) return root\.ClosedHandAccountNumber\.nudge\(\$\('url-terms'\)\);/, "no claim before agreeing: pressed unticked, the Terms row is shown");
  assert.match(card, /fetch\('\/api\/phone\/accept-terms'/);
  const server = read("webapp/server.js");
  assert.match(server, /if \(!\(await registration\.termsAccepted\(\)\)\) \{[\s\S]{0,500}?claimAwaitingTerms = \{ provider, idToken, at: Date\.now\(\) \};[\s\S]{0,400}?return null;\s*\}/, "a Google or Microsoft sign-in waits for it");
  // Its personal URL on another computer (asked as mail connects, or said by a
  // claim): the button opens closedhand.com's question instead of failing.
  assert.match(server, /registration\.claimElsewhere\(provider, idToken\)/);
  assert.match(server, /return claimAwaitingTerms && !urlElsewhere && Date\.now\(\)/);
  assert.match(server, /urlElsewhere = !!claimed\?\.claimHere;/);
  assert.match(card, /if \(!result\.claimed && !result\.urlElsewhere\) throw new Error/);
  assert.match(card, /state\.urlElsewhere && !confirm \?/);
  assert.match(server, /app\.post\("\/api\/phone\/claim-waiting"[\s\S]{0,600}claimPersonalUrlWith\(waiting\.provider, waiting\.idToken\)/, "and claims with it when the person presses Claim, with no second sign-in");
  assert.doesNotMatch(server.match(/app\.post\("\/api\/phone\/accept-terms"[\s\S]*?\n\}\);/)[0], /claimPersonalUrlWith/, "agreeing alone claims nothing: the person picks which way, or without an email");
  const registration = read("webapp/phone-registration.js");
  assert.match(registration, /call\('claim', 'POST', \{ code, acceptedTerms: await termsAccepted\(\) \}\)/);
  assert.match(registration, /acceptedTerms: await termsAccepted\(\) \}\)\);/);
  for (const f of ["closedhand-com/views/terms.html"]) {
    const terms = read(f);
    assert.match(terms, /<h2>12\. The uncensored LLM Closedhand provides<\/h2>\n\s*<p>With the free trial, the subscription or a plan paid ahead, your Closedhand assistant uses the uncensored LLM Closedhand provides, <span data-model>Closedhand Abliterated<\/span>\./, f);
    assert.match(terms, /The LLM operates for you alone, free from corporate content filters or artificial restrictions\. Closedhand reserves the right to switch its default LLM to a different uncensored model within a TEE if testing demonstrates verifiably superior performance\.<\/p>/, "a better one is tested first, and stays uncensored and in a TEE");
    assert.match(terms, /Breaking these ends your access immediately, without a refund\./);
    assert.match(terms, /up to one month's fair-use amount/, "the carry-over, here and nowhere else");
    assert.doesNotMatch(terms, /NEAR/, "the company running the hardware is named on the Privacy page only");
  }
  for (const f of ["closedhand-com/views/privacy.html"]) assert.match(read(f), /and which version of the Terms you agreed to and when\./, f);
});

// The maintainer's own account: Managed Models with no charge, a month of fair
// use renewing on the first. The same fair-use messages a subscriber gets,
// without anything about paying; one plain line in Settings and My Account.
test("the maintainer's plan: kept by the computer, told about fair use like a subscriber but never asked to pay", async () => {
  const included = require("../lib/included-ai");
  const plan = { name: "maintainer", renews_at: "2026-12-01T00:00:00.000Z", fair_use_renews_at: "2026-12-01T00:00:00.000Z", email: true };
  assert.equal(included.period(plan), "maintainer:2026-12-01T00:00:00.000Z", "most of the fair use is said once a month");
  const nearly = included.nearlyUsedText(plan, null, false), usedUp = included.usedUpText(plan, null, false, "UTC");
  assert.equal(nearly, "You've used most of this month's fair use of Closedhand Abliterated. To carry on without a break, connect your own LLM provider in the dashboard's Settings.");
  assert.equal(usedUp, "You've reached this month's fair use of Closedhand Abliterated, so I can't reply until 1 December. Connect your own LLM provider in the dashboard's Settings to carry on before then.");
  for (const text of [nearly, usedUp]) assert.doesNotMatch(text, /subscri|carry-on|carry on to the end/, "nothing to pay for");
  const store = settingsStore({ included_api_key: policy.sealKey(KEY), model_config: { included: true }, included_ai: { models: MODELS, plan } });
  const { job, told } = messages(store, { now: 17 });
  assert.equal(await job.check(), 1);
  assert.match(told[0], /^You've used most of this month's fair use of Closedhand Abliterated\. To carry on without a break, connect your own LLM provider in the dashboard/);
  assert.equal(await job.check(), 0, "once a month");
  const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
  assert.match(read("webapp/included-ai-setup.js"), /const PLANS = \["first-month", "plus", "ended", "none", "maintainer", "ahead"\];/);
  assert.equal(settingsPlan()({ state: "in-use", plan }), "Free for you as Closedhand's creator | This month's fair use renews on 1 December. This month's use is in [My Account](#account).");
  // Theirs whether or not it runs, said apart from the In use / Not in use beside the name.
  assert.equal(settingsPlan()({ state: "available", plan }), "Free for you as Closedhand's creator | Ready whenever you switch to it. This month's use is in [My Account](#account).");
  const page = read("webapp/views/dashboard.html");
  assert.match(page, /llmName\(\) \+ " is free for you as Closedhand's creator\." \+ \(plan\.renews_at \? " This month's fair use renews on "/, "My Account, with no buttons");
  // The maintainer sees what real accounts see, greyed out (run in
  // scripts/test-dashboard-link-settings.js).
  assert.match(page, /if \(plan\.name === "maintainer"\) \{\n\s+\$\("my-plan-status"\)\.textContent = "Free"; \$\("my-plan-status"\)\.className = "plan-status on"; \$\("my-plan-status"\)\.hidden = false;/);
  assert.match(page, /for \(const b of \$\("my-plan"\)\.querySelectorAll\("button"\)\) b\.disabled = true;/);
  assert.match(read("closedhand-com/public/account.js"), /model \+ " is free for you as Closedhand's creator\."/);
  // "Maintainer" is the code's word, never one people read.
  for (const f of ["webapp/views/dashboard.html", "closedhand-com/public/account.js", "closedhand-com/public/insights.js"]) assert.doesNotMatch(read(f), /as the maintainer|the maintainer,/, f);
  assert.match(read("lib/engine.js"), /plan\.name === "maintainer" \? `\$\{userName\} runs closedhand\.com, so their account has the LLM with no charge/);
});

// The free days were 14 and became 7: the number lives in one setting, and
// everything people read says that number and no other.
test("the free days are one number: the setting, the card trial and every sentence that names them", () => {
  const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
  const site = read("closedhand-com/lib/included-ai.js");
  const days = Number(/INCLUDED_AI_TRIAL_DAYS \|\| (\d+)\)/.exec(site)[1]);
  assert.equal(days, 7);
  const plus = read("closedhand-com/lib/plus.js");
  assert.match(plus, /return every === 1 && await freeMonth\(ownerId\) \? includedAi\.trialDays : 0;/, "a subscription's free days are the same number");
  assert.match(plus, /trial_interval: 'day', trial_interval_count: trial/);
  const said = ["README.md", "AGENTS.md", "lib/engine.js", "lib/included-ai.js", "webapp/included-ai.js", "webapp/views/dashboard.html", "closedhand-com/views/terms.html", "closedhand-com/views/privacy.html", "closedhand-com/views/pricing.html", "closedhand-com/views/home.html", "closedhand-com/views/start.html", "closedhand-com/public/start.js", "webapp/views/setup.html", "closedhand-com/public/account.js", "closedhand-com/public/ask.js",
    "closedhand-com/public/pricing.js", "closedhand-com/lib/plus.js", "closedhand-com/lib/capacity.js", "closedhand-com/lib/misuse.js"];
  // "free 14 days", "14 free days", "first 14 days", "14 days free": any number but the setting's is stale.
  const stale = /(?:free|first|cancel within) (\d+) days|(\d+) (?:free days|days free|day free trial)/gi;
  for (const file of said) {
    for (const m of read(file).matchAll(stale)) assert.equal(Number(m[1] || m[2]), days, `${file}: "${m[0]}"`);
  }
  assert.match(read("closedhand-com/views/terms.html"), /Each person gets one 7 day free trial of Closedhand, while we offer it/, "the free trial is of Closedhand, never of the LLM alone");
  assert.match(read("closedhand-com/views/pricing.html"), /a <span data-days>7<\/span> day free trial, with no charge if you cancel before it ends\. Then <span data-price>\$20<\/span> a&nbsp;month/, "what the page shows before the price is fetched");
  assert.match(read("closedhand-com/public/pricing.js"), /\(d\.days \|\| 7\) \+ ' day free trial'/);
});

// Switching to the models closedhand.com picked asked them a test question, a
// picture and a clip each time: a minute or two through the TEE, to learn
// what was learnt the time before. The last check of the same models with the
// same key is kept beside the plan, without the key, and reused at once.
test("switching back to the same models reuses their last check, and checks again when they or the key change", async () => {
  const store = settingsStore({});
  let checks = 0;
  const ai = setup(store, async (input) => { checks++; return prepared(input); });
  await ai.receive({ key: KEY, models: MODELS });
  await until(() => store.box.settings.model_config);
  assert.equal(checks, 1, "a key just made is checked");
  const kept = store.box.settings.included_ai.checked;
  assert.ok(kept && kept.sig && kept.at && kept.config.roles.chat, "what it found is kept");
  assert.ok(!JSON.stringify(kept).includes(KEY), "never the key");
  assert.ok(!JSON.stringify(kept.config.connections).includes("apiKey"));
  // Back to their own and to these again: no check, the same setup, the key in it.
  const own = { version: 1, connections: { primary: { provider: "anthropic", backend: "anthropic", baseUrl: "https://api.anthropic.com/v1", apiKey: policy.sealKey("sk-own-key") } }, roles: { chat: { connection: "primary", model: "claude-opus-5-5", capabilities: { tools: true } }, background: { connection: "primary", model: "claude-opus-5-5", capabilities: { tools: true } }, vision: null } };
  store.box.settings.own_model_config = own;
  assert.equal(await ai.useOwn(), true);
  assert.ok(ai.checkedFor(store.box.settings), "ready to switch back at once");
  assert.equal(await ai.use(), true);
  assert.equal(checks, 1, "not checked again");
  assert.equal(store.box.settings.model_config.included, true);
  assert.equal(policy.getRole(store.box.settings, "chat").apiKey, KEY, "the key goes back in");
  assert.equal(policy.getRole(store.box.settings, "chat").model, NEAR_MODEL);
  // Other models, a new key, or a month on: checked again.
  const s = store.box.settings;
  assert.equal(ai.checkedFor({ ...s, included_ai: { ...s.included_ai, models: { ...MODELS, chat: "fixture/other-model" } } }), null, "other models");
  assert.equal(ai.checkedFor({ ...s, included_api_key: policy.sealKey("sk-" + "cd".repeat(16)) }), null, "a new key");
  assert.equal(ai.checkedFor(s, Date.parse(kept.at) + ai.CHECKED_FOR_MS + 1), null, "a month on");
  assert.ok(ai.checkedFor(s, Date.parse(kept.at) + ai.CHECKED_FOR_MS - 1000));
  // The dashboard says nothing about checking when the check is kept.
  const dash = fs.readFileSync(path.join(root, "webapp/views/dashboard.html"), "utf8");
  assert.match(dash, /var done = includedState && includedState\.ready \? function \(\) \{\} : busyLine\(/);
  assert.match(fs.readFileSync(path.join(root, "webapp/server.js"), "utf8"), /ready: !inUse && !!require\("\.\/included-ai-setup"\)\.checkedFor\(settings\)/);
});

// NEAR AI proves each new connection before anything is sent, and that took
// most of the check after a claim: the connection is opened as the check
// begins, beside the model list, never after it.
test("a check of the models opens its connection as it begins; a kept check opens none", async () => {
  const store = settingsStore({});
  const order = [];
  let release;
  const ai = load("webapp/included-ai-setup.js", {
    "./db": { supabase: store.supabase }, "./admin": { getAdminUserId: () => "admin" }, "./settings-patch": store.patch, "./model-policy": policy, "crypto": crypto,
    "./model-wire": { warm: async (conn, model) => { order.push(["warm", conn.provider, conn.baseUrl, conn.apiKey === KEY, model]); } },
    "./model-config": { prepare: async (input) => { order.push(["check", policy.connection(input.primary).baseUrl]); await new Promise((r) => { release = r; }); return prepared(input); },
      withConfig: (settings, config) => ({ ...settings, model_config: policy.sealConfig(config), llm_provider: "custom" }) },
  });
  await ai.receive({ key: KEY, models: MODELS });
  await until(() => release);
  assert.deepEqual(order, [["warm", "near", policy.BASES.near, true, NEAR_MODEL], ["check", policy.BASES.near]], "opened first, on the connection the check uses, for the chat model");
  release();
  await until(() => store.box.settings.model_config);
  order.length = 0;
  assert.equal(await ai.use(), true);
  assert.deepEqual(order, [], "the last check reused: nothing to open");
});

// In a subscription's free 7 days the fair use is the free days', whatever is
// paid: carrying on, bought then, charged and added nothing. It is never
// offered there, and closedhand.com refuses it.
test("carrying on is never offered or sold in a subscription's free 7 days", () => {
  const included = require("../lib/included-ai");
  const trial = { name: "plus", trial: true, renews_at: "2026-12-08T10:00:00.000Z" };
  for (const text of [included.nearlyUsedText(trial, "/dashboard#settings", true), included.usedUpText(trial, "/dashboard#settings", true, "Europe/London"),
    included.usedUpText({ name: "plus", trial: true, ends_at: "2026-12-08T10:00:00.000Z" }, null, false, "Europe/London")]) {
    assert.doesNotMatch(text, /carry on to the end of the month|carry-on/i, text);
    assert.match(text, /fair use of your free trial/);
  }
  assert.match(included.usedUpText(trial, null, false, "Europe/London"), /until your subscription's first month starts on 8 December\./);
  assert.match(included.nearlyUsedText({ name: "plus" }, null, false), /carry on to the end of the month/, "a paid month still offers it");
  const plus = fs.readFileSync(path.join(root, "closedhand-com/lib/plus.js"), "utf8");
  assert.match(plus, /if \(now\.trial\) return res\.status\(409\)\.json\(\{ error: "Carrying on starts with your subscription's first month, when your free trial ends\." \}\);/);
  assert.match(fs.readFileSync(path.join(root, "closedhand-com/public/account.js"), "utf8"), /\$\('plus-extend'\)\.hidden = !\([^;]*&& !p\.trial\);/);
  assert.match(fs.readFileSync(path.join(root, "webapp/views/dashboard.html"), "utf8"), /\$\("my-plus-extend"\)\.hidden = !\([^;]*&& !p\.trial\);/);
});

// Background tasks on a model of their own: closedhand.com may name a third
// model for work handed to a task (where nobody waits on each step); the
// computer checks it as a chat model and keeps it as the tasks role, and a
// pick without one keeps tasks on the chat model, as before.
test("a tasks model closedhand.com names is checked and used for background tasks; without one, tasks stay on the chat model", async () => {
  const store = settingsStore({});
  let asked;
  const ai = setup(store, async (input) => { asked = input; return prepared(input); });
  assert.equal(await ai.receive({ key: KEY, models: { ...MODELS, tasks: "moonshotai/kimi-k3.1-pro-abliterated" } }), true);
  await until(() => store.box.settings.model_config);
  assert.equal(asked.tasksModel, "moonshotai/kimi-k3.1-pro-abliterated", "checked with the models");
  assert.equal(store.box.settings.included_ai.models.tasks, "moonshotai/kimi-k3.1-pro-abliterated");
  const plain = settingsStore({});
  let plainAsked;
  const old = setup(plain, async (input) => { plainAsked = input; return prepared(input); });
  assert.equal(await old.receive({ key: KEY, models: MODELS }), true);
  await until(() => plain.box.settings.model_config);
  assert.equal(plainAsked.tasksModel, null, "no tasks model to check");
  assert.equal(plain.box.settings.included_ai.models.tasks, MODELS.chat, "tasks stay on the chat model");

  // The model check keeps it as its own role, its pictures checked, never the role that reads pictures.
  const src = fs.readFileSync(path.join(__dirname, "../webapp/model-config.js"), "utf8");
  assert.match(src, /if \(tasksModel && tasksModel !== model\) \{\n\s+const tasks = await checkModel\(connections\.primary, tasksModel, "chat", catalog\);[\s\S]{0,300}roles\.tasks = \{ connection: "primary", model: tasksModel, capabilities: \{ \.\.\.tasks, vision: sees \} \};/);
  // closedhand.com names it third, and falls back to the chat model.
  const roles = fs.readFileSync(path.join(__dirname, "../closedhand-com/lib/included-ai.js"), "utf8");
  assert.match(roles, /tasks: models\[2\] \|\| models\[0\]/);

  // The bot's tasks role: pictures described for a model that can't see them.
  const llm = fs.readFileSync(path.join(__dirname, "../lib/llm.js"), "utf8");
  assert.match(llm, /const seeing = role === "chat" \|\| role === "tasks";[\s\S]{0,400}routeImages: seeing && \(!vision \|\| pick\.capabilities\?\.vision !== true\)/);
  assert.match(llm, /role === "tasks" \? "tasks" : "chat"/, "its use counted on its own");
  // How tasks use it: scripts/test-stronger-model.js.
});

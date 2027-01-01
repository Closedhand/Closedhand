// Web search goes: a search service the person connected, with its switch on
// (test-connection-jobs.js); then the one that comes with the subscription;
// then the person's LLM provider's own search when it has one, as part of the
// LLM they chose, with no switch of its own; then free search, which every
// Closedhand has. One that fails goes on to the next.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { webSearch } = require("../lib/web-search");
const { sealConfig } = require("../lib/model-policy");

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY || Buffer.alloc(32, 7).toString("base64");

const found = [{ title: "Kestrel Point crossings", url: "https://ferries.example.net/kestrel-point", snippet: "Every 40 minutes." }];
function settingsFor(provider) {
  return { model_config: sealConfig({ version: 1, connections: { primary: { provider, backend: "custom", baseUrl: "https://models.example.com/v1", apiKey: "sk-kestrel-test" } },
    roles: { chat: { model: "harbour-1", connection: "primary" } } }) };
}
function fakes({ providerFails = false, freeFails = false } = {}) {
  const calls = [];
  return {
    calls,
    providerSearch: { forProvider: (p) => p === "searchco" ? { label: "SearchCo", search: async (a) => { calls.push(["provider", a.apiKey, a.model, a.query]); if (providerFails) throw new Error("quota spent"); return { results: found }; } } : null },
    freeSearch: async (q) => { calls.push(["free", q]); if (freeFails) throw new Error("web search is unavailable"); return { results: found, source: "DuckDuckGo" }; },
  };
}
const quiet = (fn) => async () => { const warn = console.warn; console.warn = () => {}; try { await fn(); } finally { console.warn = warn; } };

test("a provider with its own search answers with the person's key and chat model", async () => {
  const f = fakes();
  const r = await webSearch("kestrel ferry", 5, { settings: settingsFor("searchco"), ...f });
  assert.equal(r.source, "SearchCo");
  assert.deepEqual(f.calls, [["provider", "sk-kestrel-test", "harbour-1", "kestrel ferry"]]);
});

test("a provider without search, or no LLM set up yet, goes straight to free search", async () => {
  for (const settings of [settingsFor("plainco"), {}]) {
    const f = fakes();
    const r = await webSearch("kestrel ferry", 5, { settings, ...f });
    assert.equal(r.source, "DuckDuckGo");
    assert.deepEqual(f.calls, [["free", "kestrel ferry"]]);
  }
});

test("a failed provider search goes on to free search, and only free search's failure is the answer", quiet(async () => {
  const f = fakes({ providerFails: true });
  const r = await webSearch("kestrel ferry", 5, { settings: settingsFor("searchco"), ...f });
  assert.equal(r.source, "DuckDuckGo");
  assert.deepEqual(f.calls.map(c => c[0]), ["provider", "free"]);
  await assert.rejects(webSearch("kestrel ferry", 5, { settings: {}, ...fakes({ freeFails: true }) }), /unavailable/);
}));

test("the provider's own search has no switch: nothing in Settings, nothing in the search order", async () => {
  const f = fakes();
  const r = await webSearch("kestrel ferry", 5, { settings: { ...settingsFor("searchco"), web_search_provider: false }, ...f });
  assert.equal(r.source, "SearchCo", "an old saved switch is ignored");
  const fs = require("node:fs"), path = require("node:path");
  const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  assert.doesNotMatch(read("webapp/views/dashboard.html"), /provider-search|Search the web through/);
  assert.doesNotMatch(read("webapp/server.js"), /\/api\/settings\/provider-search/);
});

test("with the subscription its search goes first, whichever LLM they chat with", quiet(async () => {
  const plan = (name) => ({ included_api_key: "sk-plan-test", included_ai: { models: { provider: "near", chat: "plan-model" }, plan: { name } } });
  const search = (fails = []) => {
    const calls = [];
    return { calls, freeSearch: async () => ({ results: found, source: "DuckDuckGo" }),
      providerSearch: { forProvider: (p) => (["near", "searchco"].includes(p) ? { label: p, search: async (a) => { calls.push([p, a.apiKey, a.model]); if (fails.includes(p)) throw new Error("spent"); return { results: found }; } } : null) } };
  };
  const own = { ...settingsFor("searchco"), ...plan("plus") };
  let f = search();
  assert.equal((await webSearch("kestrel ferry", 5, { settings: own, ...f })).source, "near");
  assert.deepEqual(f.calls, [["near", "sk-plan-test", "plan-model"]]);
  f = search(["near"]);
  assert.equal((await webSearch("kestrel ferry", 5, { settings: own, ...f })).source, "searchco", "their own provider's after it");
  f = search();
  assert.equal((await webSearch("kestrel ferry", 5, { settings: { ...own, ...plan("ended") }, ...f })).source, "searchco", "not once the plan is over");
  // Chatting on the plan it is the same search, tried once.
  const on = { ...settingsFor("near"), ...plan("plus") };
  on.included_api_key = "sk-kestrel-test";
  f = search(["near"]);
  assert.equal((await webSearch("kestrel ferry", 5, { settings: on, ...f })).source, "DuckDuckGo");
  assert.equal(f.calls.length, 1);
}));

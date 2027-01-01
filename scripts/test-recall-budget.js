// Recall never holds a reply for long. It and the project pick run together
// under one time budget, the message is embedded once between them, projects
// someone is waiting on go ahead of background indexing in one batch, and in
// Docker the bot comes before the sandbox's browser for processor and memory.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("recall that runs late is set aside, and the reply carries on", async () => {
  const engine = read("lib/engine.js");
  const start = engine.indexOf("const RECALL_BUDGET_MS");
  const end = engine.indexOf("\n}\n", engine.indexOf("function withinRecallBudget")) + 2;
  const box = { setTimeout, clearTimeout, console: { log() {} }, Promise };
  vm.runInNewContext(engine.slice(start, end).replace(/= 6000;/, "= 30;") + "\nthis.f = withinRecallBudget;", box);
  assert.equal(await box.f(new Promise(() => {})), null, "late recall resolves to nothing");
  assert.deepEqual(await box.f(Promise.resolve(["context", "matter"])), ["context", "matter"], "a quick one is untouched");
});

test("the engine runs recall and the project pick together, under the budget, sharing one embedding", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /const RECALL_BUDGET_MS = 6000;/);
  assert.match(engine, /const recall = begun \? begun\.recall : startRecall\(userId, userMessage, conversation\.slice\(-5, -1\), conversation\);/);
  assert.match(engine, /shareEmbedding: \(text, embedding\) => \{ recall\.shared = \{ text, embedding \}; \},/);
  assert.match(engine, /projects\.pickTouched\(userId, userMessage, \{\n\s*messageVector: recall\.shared\?\.text === userMessage \? recall\.shared\.embedding : null,/);
  assert.match(engine, /const got = await timing\.time\("recall", Promise\.race\(\[Promise\.all\(\[withinRecallBudget\(recall\.found\), pickedSoon\]\), skip\]\)\);[\s\S]{0,200}contextInjection = got\?\.\[0\] \|\| "";/);
  assert.doesNotMatch(engine, /await projects\.pickTouched/, "the pick no longer waits for recall to finish");
});

test("recall hands over its query embedding before it waits on anything", async () => {
  let embeds = 0;
  const deps = {
    "../user-store": { supabase: { from() { const q = { select: () => q, eq: () => q, in: () => q, then: (r) => r({ data: [] }) }; return q; } } },
    "./services/usi": { embedText: async () => { embeds++; return [1]; }, search: async () => ({ results: [] }) },
    "./services/doc-search": { docSearch: () => ({ searchDocuments: async () => ({ results: [] }) }) },
    "./services/reranker": { rerank: async (q, docs) => docs },
    "./services/usi-connector": { activeSources: async () => new Set() },
    "./log-text": require("../lib/log-text"),
    "./source-names": require("../lib/source-names"),
  };
  const box = { module: { exports: {} }, console: { log() {}, error() {} }, require: (n) => deps[n] };
  vm.runInNewContext(read("lib/brain.js"), box);
  const message = "Is the flight delay going to affect my plans next week at all?";
  const handed = [];
  const run = box.module.exports.fetchRelevantContext("user-a", message, [], { shareEmbedding: (text, p) => handed.push({ text, p }) });
  assert.equal(handed.length, 1, "handed over synchronously, so the project pick can start at once");
  assert.equal(handed[0].text, message, "a message with no follow-up anchor is searched as written");
  assert.deepEqual(await handed[0].p, [1]);
  await run;
  assert.equal(embeds, 1, "embedded once");
});

// Recall with each part taking so long, given 100 ms in all.
async function recallTaking({ embed = 0, search = 0, files = 0, rank = 0 }, withinMs = 100) {
  const after = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
  const said = [];
  const deps = {
    "../user-store": { supabase: { from() { const q = { select: () => q, eq: () => q, in: () => q, then: (r) => r({ data: [] }) }; return q; } } },
    "./services/usi": { embedText: () => after(embed, [1]), search: async (u, q, o) => { const v = await o.queryEmbedding; await after(search);
      return { results: [{ service: "email", type: "email", id: "word", content: "The boiler man comes Tuesday.", metadata: {} }, ...(v ? [{ service: "email", type: "email", id: "meaning", content: "Heating engineer booked.", metadata: {} }] : [])] }; } },
    "./services/doc-search": { docSearch: ({ embed: e }) => ({ searchDocuments: async () => { await e(); await after(files); return { results: [] }; } }) },
    "./services/reranker": { rerank: async (q, docs) => { await after(rank); return [...docs].reverse(); } },
    "./services/usi-connector": { activeSources: async () => new Set() },
    "./log-text": require("../lib/log-text"), "./source-names": require("../lib/source-names"),
  };
  const box = { module: { exports: {} }, console: { log: (l) => said.push(l), error() {} }, setTimeout, clearTimeout, require: (n) => deps[n] };
  vm.runInNewContext(read("lib/brain.js"), box);
  const from = Date.now();
  const got = await box.module.exports.fetchRelevantContext("user-a", "When is the boiler man coming round?", [], { withinMs });
  return { got: got || "", ms: Date.now() - from, said: said.join("\n") };
}

test("on a slow computer recall hands over what it has in time, not nothing", async () => {
  const quick = await recallTaking({});
  assert.match(quick.got, /Heating engineer[\s\S]*boiler man/, "in time: everything, ranked");
  assert.doesNotMatch(quick.said, /out of time/);
  const slowModel = await recallTaking({ embed: 400, rank: 400 });
  assert.match(slowModel.got, /boiler man/, "found by its words alone");
  assert.doesNotMatch(slowModel.got, /Heating engineer/);
  assert.match(slowModel.said, /without meaning, ranking: out of time/);
  assert.ok(slowModel.ms < 300, `${slowModel.ms} ms`);
  assert.match((await recallTaking({ rank: 400 })).got, /boiler man[\s\S]*Heating engineer/, "unranked, in the order found");
  assert.match((await recallTaking({ files: 400 })).got, /boiler man/, "one search late never costs the other");
  assert.match((await recallTaking({ embed: 60 }, 0)).got, /Heating engineer/, "with no limit, all of it is waited for");
  assert.match(read("lib/engine.js"), /withinMs: RECALL_BUDGET_MS - 500,/);
});

function loadProjects(embedLog) {
  const usi = {
    embedText: async (text) => { embedLog.push({ one: text }); return [1, 0]; },
    embedBatch: async (texts, opts) => { embedLog.push({ batch: texts.length, opts }); return texts.map((t) => (/Flat move/.test(t) ? [1, 0] : [0, 1])); },
  };
  const fakes = {
    "./model-wire": { responseText: () => "" },
    "./db": { supabase: { from() { const q = { select: () => q, eq: () => q, order: () => q, delete: () => q, lt: async () => ({}), limit: async () => ({ data: [
      { id: "m-move", name: "Flat move", emoji: "📦", summary: "Moving flat on the 20th", state: {}, status: "offered", last_touched: new Date().toISOString() },
      { id: "m-tax", name: "Tax return", emoji: "🧾", summary: "Self assessment due", state: {}, status: "offered", last_touched: new Date().toISOString() },
    ] }) }; return q; } } },
    "./llm": { getInternalClient: () => null },
    "./services/usi": usi,
  };
  // Left in place: projects.js requires the embedder lazily, inside the pick.
  const load = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (parent && /lib[\\/]projects\.js$/.test(parent.filename) && fakes[request]) return fakes[request];
    return load.call(this, request, parent, ...rest);
  };
  delete require.cache[require.resolve("../lib/projects")];
  return require("../lib/projects");
}

test("the pick of something noticed reuses recall's embedding and embeds each once, in one urgent batch", async () => {
  const log = [];
  const projects = loadProjects(log);
  await projects.warm("user-a");
  const picked = await projects.pickTouched("user-a", "when is the van coming for the move?", { messageVector: Promise.resolve([1, 0]) });
  assert.equal(picked, "m-move");
  assert.equal(log.filter((e) => e.one).length, 0, "the message is not embedded a second time");
  assert.deepEqual(log, [{ batch: 2, opts: { urgent: true } }], "both projects in one call, ahead of background indexing");

  log.length = 0;
  await projects.pickTouched("user-a", "and the tax form?", { messageVector: Promise.resolve([0, 1]) });
  assert.equal(log.length, 0, "unchanged projects are not embedded again");

  await projects.pickTouched("user-a", "anything new on the move?");
  assert.deepEqual(log, [{ one: "anything new on the move?" }], "without recall's vector it embeds the message itself");
});

test("a document someone is waiting on goes ahead of background indexing, framed as a document", () => {
  const src = read("lib/local-models.js");
  assert.match(src, /async function localEmbed\(texts, \{ query = false, urgent = query, dims = 1536, until \} = \{\}\)/);
  assert.match(src, /_call\("embed", \{ framed \}, \{ urgent, until \}\)/);
  assert.match(read("lib/services/usi.js"), /query: !!opts\.quick, urgent: !!\(opts\.quick \|\| opts\.urgent\)/);
});

test("in Docker, the bot comes before the sandbox's browser", () => {
  const compose = read("docker-compose.yml");
  const service = (name) => compose.slice(compose.indexOf(`\n  ${name}:\n`), compose.indexOf("\n\n", compose.indexOf(`\n  ${name}:\n`)));
  assert.match(service("bot"), /\n    mem_reservation: 1536m\n/, "the bot's memory is protected from being swapped out");
  assert.match(service("sandbox"), /\n    cpu_shares: 256\n/, "the sandbox gets a quarter share when the processor is busy");
  assert.doesNotMatch(service("sandbox"), /mem_limit|cpus:/, "no hard cap: the browser still uses an idle computer fully");
});

test("ranking that runs out of time keeps what it ranked, the rest behind it in the order found", async () => {
  const load = Module._load, said = [];
  let asked;
  Module._load = function (request, parent, ...rest) {
    if (/local-models$/.test(request)) return { localRerankScores: async (q, docs, o) => { asked = o; return [0.01, 0.4, null, null]; } };
    return load.call(this, request, parent, ...rest);
  };
  const log = console.log; console.log = (l) => said.push(l);
  try {
    const { rerank } = require("../lib/services/reranker");
    const from = Date.now();
    const got = await rerank("the boiler", ["Lunch on Friday", "Boiler man Tuesday", "Heating quote", "Parcel at the door"].map((content, id) => ({ id, content })), 4);
    assert.deepEqual(got.map((d) => d.id), [1, 2, 3, 0], "about it, then not reached, then plainly not about it");
    assert.equal(got[1]._rerank_score, undefined, "never given a score it didn't get");
    assert.ok(asked.until >= from + 4000 && asked.until <= from + 6000, "a few seconds, for every search");
    assert.match(said.join(), /ranked 2 of 4/);
  } finally { Module._load = load; console.log = log; }
  assert.match(read("lib/brain.js"), /scoreSingleton: true, \.\.\.\(opts\.withinMs \? \{ until: started \+ opts\.withinMs - 100 \} : \{\}\)/, "recall's in its own time");
});

// Someone waiting on an answer goes ahead of background indexing: the local
// models' process gets one call at a time, a query or rerank jumps every
// background batch, background batches go one document at a time, and they
// hold off for a moment after a call someone is waiting on, so a reply's next
// step (the rerank after the query) never waits behind indexing.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { EventEmitter } = require("node:events");

process.env.LOCAL_EMBED_MODEL_ID = "test-embed";
process.env.LOCAL_RERANK_MODEL_ID = "test-rerank";

const posted = [];
let worker = null;
class FakeWorker extends EventEmitter {
  constructor() { super(); worker = this; }
  send(msg) { posted.push(msg); }
  kill() {}
}
const load = Module._load;
Module._load = function (request, parent, ...rest) {
  if (request === "child_process" && parent && /local-models\.js$/.test(parent.filename)) return { fork: () => new FakeWorker() };
  return load.call(this, request, parent, ...rest);
};
const lm = require("../lib/local-models");
Module._load = load;

const tick = () => new Promise((r) => setImmediate(r));
// The worker answers the call in flight; each embedded text comes back as [its length].
function answer() {
  const msg = posted[posted.length - 1];
  const result = msg.op === "embed" ? msg.args.framed.map((t) => [t.length]) : msg.op === "rerank" ? msg.args.docs.map(() => 0.5) : true;
  worker.emit("message", { id: msg.id, ok: true, result });
}

test("a query jumps the background work, which goes one document at a time and holds off while someone waits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const docs = ["a", "bb", "ccc", "dddd"];
  const background = lm.localEmbed(docs, { dims: 1 });
  await tick();
  assert.equal(posted.length, 1, "one call at a time");
  assert.equal(posted[0].args.framed.length, 1, "background goes one document at a time");

  const query = lm.localEmbed(["when do I leave?"], { query: true, dims: 1 });
  const rerank = lm.localRerankScores("q", ["x", "y"]);
  await tick();
  assert.equal(posted.length, 1, "nothing else while a call is running");

  answer(); await tick();
  assert.match(posted[1].args.framed[0], /^task: search result \| query: when do I leave\?/, "the query goes next, ahead of the background pieces");
  answer(); await tick();
  assert.equal(posted[2].op, "rerank", "then the rerank");
  assert.deepEqual(posted[2].args.docs, ["x"], "one text at a time, so it can stop part way");
  answer(); await tick();
  assert.deepEqual(posted[3].args.docs, ["y"], "with no background work between");
  answer(); await tick();
  assert.equal(posted.length, 4, "background holds off right after a call someone waited on");
  t.mock.timers.tick(2500); await tick();
  assert.equal(posted.length, 5, "and carries on after the pause");
  for (let i = 0; i < 3; i++) { assert.equal(posted[4 + i].args.framed.length, 1); answer(); await tick(); }

  assert.equal((await query).length, 1);
  assert.deepEqual(await rerank, [0.5, 0.5]);
  const rows = await background;
  assert.deepEqual(rows.map((r) => r[0]), docs.map((d) => `title: none | text: ${d}`.length), "pieces come back in order");
});

test("what nobody waits for any more is not done: the next search doesn't stand behind it", async () => {
  // In real time: a fake timer cleared twice takes another out with it.
  const start = posted.length;
  const ranking = lm.localRerankScores("q", ["a", "b", "c"], { until: Date.now() + 80 });
  await tick(); answer(); await tick();
  assert.deepEqual(posted[start + 1].args.docs, ["b"], "on the second");
  const given_up = lm.localEmbed(["too late"], { query: true, dims: 1, until: Date.now() + 80 });
  const next = lm.localEmbed(["the next question"], { query: true, dims: 1 });
  given_up.catch(() => {});
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(await ranking, [0.5, null, null], "what was ranked in time is kept");
  answer(); await tick();
  await assert.rejects(given_up, /no longer waited for/);
  assert.match(posted[start + 2].args.framed[0], /the next question/, "and the next question goes straight in");
  answer(); await tick();
  assert.equal((await next).length, 1);
  assert.equal(posted.length, start + 3);
});

test("a failed call does not stall the queue", async () => {
  const start = posted.length;
  const first = lm.localEmbed(["one"], { query: true, dims: 1 });
  const second = lm.localEmbed(["two"], { query: true, dims: 1 });
  await tick();
  worker.emit("message", { id: posted[start].id, ok: false, error: "boom" });
  await assert.rejects(first, /boom/);
  await tick();
  assert.equal(posted.length, start + 2, "the next call still goes");
  answer();
  assert.equal((await second).length, 1);
});

test("while someone is talking with Closedhand, background work waits a minute; what they wait on still goes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.timers.tick(10000);
  const start = posted.length;
  lm.holdForVoice();
  const background = lm.localEmbed(["an email"], { dims: 1 });
  await tick();
  assert.equal(posted.length, start, "background waits");
  const query = lm.localEmbed(["what did she say?"], { query: true, dims: 1 });
  await tick();
  assert.equal(posted.length, start + 1, "a query still goes straight in");
  answer(); await tick();
  assert.equal((await query).length, 1);
  t.mock.timers.tick(30000); await tick();
  assert.equal(posted.length, start + 1, "still waiting half a minute on");
  lm.holdForVoice();
  t.mock.timers.tick(45000); await tick();
  assert.equal(posted.length, start + 1, "each turn of the conversation holds it again");
  t.mock.timers.tick(16000); await tick();
  assert.equal(posted.length, start + 2, "a minute after the voice goes quiet, it carries on");
  answer(); await tick();
  assert.equal((await background).length, 1);
});

test("writing out what was said and speaking a reply both count as someone talking", () => {
  const fs = require("node:fs"), path = require("node:path");
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const dictation = read("lib/dictation.js");
  assert.equal((dictation.match(/holdForVoice\(\);/g) || []).length, 2, "on the tap that starts listening, and on each turn written out");
  assert.match(read("lib/speech/web-playback.js"), /require\("\.\.\/local-models"\)\.holdForVoice\(\);/);
});

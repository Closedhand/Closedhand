// The models on this computer hold 600 MB to 1 GB, so they run in a process of
// their own (lib/local-models-worker.js) that is ended when nobody has needed
// it for a while, and when Closedhand closes. As a thread they were held for
// good, and quitting while one worked crashed the bot ("Napi::Error").
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const root = path.join(__dirname, "..");
const tick = () => new Promise((r) => setImmediate(r));

function models(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const started = [];
  const fork = (file, args, options) => {
    const child = Object.assign(new EventEmitter(), { options, sent: [], killed: null,
      send(msg) { this.sent.push(msg); }, kill(signal) { this.killed = signal; } });
    child.answer = () => child.emit("message", { id: child.sent.at(-1).id, ok: true, result: child.sent.at(-1).op === "embed" ? [[1]] : [1] });
    started.push(child);
    return child;
  };
  const deps = {
    path, os: require("os"), fs, child_process: { fork },
    "./config": { getConfCached: () => null, getConf: async () => null, setConf: async () => {} },
    "./doing": { start: () => () => {} },
  };
  const env = { PATH: "/bin", DATABASE_URL: "postgres://secret", TOKEN_ENCRYPTION_KEY: "secret" };
  const sandbox = { module: { exports: {} }, __dirname: path.join(root, "lib"), process: { ...process, env }, console: { log() {}, error() {} }, setTimeout, clearTimeout, Date, Promise,
    require: (name) => { if (!(name in deps)) throw new Error("unexpected " + name); return deps[name]; } };
  vm.runInNewContext(fs.readFileSync(path.join(root, "lib/local-models.js"), "utf8"), sandbox);
  return { api: sandbox.module.exports, started, pass: (ms) => t.mock.timers.tick(ms) };
}

test("the models are let go a minute after background work, and started again when next needed", async (t) => {
  const { api, started, pass } = models(t);
  const first = api.localEmbed(["an email"], { dims: 1 });
  await tick(); started[0].answer(); await first; await tick();
  pass(59000); assert.equal(started[0].killed, null, "kept for a moment");
  pass(2000); assert.equal(started[0].killed, "SIGKILL", "then let go");

  const second = api.localEmbed(["another"], { dims: 1 });
  await tick();
  assert.equal(started.length, 2, "a fresh one for the next call");
  started[0].emit("exit", null, "SIGKILL");
  pass(10 * 60000); assert.equal(started[1].killed, null, "never while it works");
  started[1].answer();
  assert.equal((await second).length, 1, "the old one ending took nothing with it");
});

test("they stay five minutes after a call someone waited on, whatever background work follows", async (t) => {
  const { api, started, pass } = models(t);
  const asked = api.localRerankScores("q", ["a"]);
  await tick(); started[0].answer(); await asked; await tick();
  pass(60000);
  const mail = api.localEmbed(["an email"], { dims: 1 });
  await tick(); started[0].answer(); await mail; await tick();
  pass(3.9 * 60000); assert.equal(started[0].killed, null);
  pass(0.2 * 60000); assert.equal(started[0].killed, "SIGKILL");
});

test("a model process that dies fails the call it was on, and the next one works", async (t) => {
  const { api, started } = models(t);
  const lost = api.localRerankScores("q", ["a"]), next = api.localRerankScores("q", ["b"]);
  lost.catch(() => {});
  await tick(); started[0].emit("exit", null, "SIGABRT");
  await assert.rejects(lost, /local model process ended \(SIGABRT\)/);
  await tick(); started[1].answer();
  assert.deepEqual(await next, [1]);
});

test("closing ends the call running and starts no other", async (t) => {
  const { api, started } = models(t);
  const running = api.localRerankScores("q", ["a"]);
  running.catch(() => {}); api.localRerankScores("q", ["b"]).catch(() => {});
  await tick(); api.stop();
  assert.equal(started[0].killed, "SIGKILL");
  await assert.rejects(running, /Closedhand is stopping/);
  await tick(); assert.equal(started.length, 1);
});

test("the model process is given none of Closedhand's secrets", async (t) => {
  const { api, started } = models(t);
  api.localRerankScores("q", ["a"]).catch(() => {});
  await tick();
  assert.deepEqual(Object.keys(started[0].options.env).sort(), ["LOCAL_MODELS", "PATH"]);
});

// The real one, with a stand-in for the model library: gone when Closedhand is.
test("the model process ends when Closedhand does", async () => {
  const { fork } = require("node:child_process");
  const library = path.join(fs.mkdtempSync(path.join(require("os").tmpdir(), "models-")), "library.js");
  fs.writeFileSync(library, `const M = require("node:module"), load = M._load;
    M._load = function (name, ...rest) { return name === "@huggingface/transformers" ? { env: {} } : load.call(this, name, ...rest); };`);
  const child = fork(path.join(root, "lib/local-models-worker.js"), [], { serialization: "advanced", execArgv: ["-r", library],
    env: { PATH: process.env.PATH, LOCAL_MODELS: JSON.stringify({ modelsDir: root, embedder: {}, reader: {} }) } });
  const answered = await new Promise((resolve) => { child.once("message", resolve); child.send({ id: 1, op: "nothing" }); });
  assert.deepEqual(answered, { id: 1, ok: false, error: "unknown op: nothing" });
  const ended = new Promise((resolve) => child.once("exit", (code, signal) => resolve(signal)));
  child.disconnect();
  assert.equal(await ended, "SIGKILL");
  fs.rmSync(path.dirname(library), { recursive: true, force: true });
});

test("the bot's shutdown ends the models before it exits", () => {
  const index = fs.readFileSync(path.join(root, "index.js"), "utf8");
  const close = index.slice(index.indexOf("async function closeCleanly"), index.indexOf("async function stopCleanly"));
  assert.match(close, /models \? models\.exports\.stop\(\) : null/);
  assert.ok(close.indexOf("stop()") < close.indexOf("flushUsage"));
  // Its last resort comes inside the Mac app's own 22 seconds.
  assert.match(close, /setTimeout\(\(\) => process\.exit\(code\), 12000\)/);
  assert.match(fs.readFileSync(path.join(root, "desktop/Sources/ClosedHand/Supervisor.swift"), "utf8"), /addingTimeInterval\(22\)/);
});

test("someone writing a message loads both models, once, and they stay for it", async (t) => {
  const { api, started, pass } = models(t);
  api.warm(); api.warm(); await tick();
  started[0].answer(); await tick(); await tick(); started[0].answer(); await tick();
  assert.deepEqual(started[0].sent.map((m) => m.args.which), ["embedder", "reranker"]);
  pass(4.9 * 60000); assert.equal(started[0].killed, null);
  const root = path.join(__dirname, "..");
  assert.match(fs.readFileSync(path.join(root, "lib/web-chat-ws.js"), "utf8"), /msg\.type === "writing"\) \{ require\("\.\/local-models"\)\.warm\(\); return; \}/);
  assert.match(fs.readFileSync(path.join(root, "webapp/views/index.html"), "utf8"), /JSON\.stringify\(\{ type: 'writing' \}\)/, "never what is written");
});

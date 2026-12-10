// Quitting while the model on this computer is mid-call crashed the bot
// ("libc++abi: terminating due to uncaught exception of type Napi::Error"),
// 22 of 76 quits on one Mac. A shutdown now starts no new call and tells the
// worker to stop, which ends the running call at its next step
// (lib/local-models.js stop, lib/model-stop.js), as the bot's shutdown does
// before it exits (index.js closeCleanly).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");

function models() {
  const posted = [];
  let reply = null;
  class FakeWorker {
    constructor() { this.handlers = {}; }
    on(event, fn) { this.handlers[event] = fn; }
    unref() {}
    // Each call is answered 200 ms later, as a model run takes a while.
    postMessage(msg) { posted.push(msg.op); setTimeout(() => this.handlers.message({ id: msg.id, ok: true, result: [1] }), 200); }
  }
  const deps = {
    path, os: require("os"), fs, worker_threads: { Worker: FakeWorker },
    "./config": { getConfCached: () => null, getConf: async () => null, setConf: async () => {} },
    "./doing": { start: () => () => {} },
  };
  const sandbox = { module: { exports: {} }, __dirname: path.join(root, "lib"), process, console: { log() {}, error() {} }, setTimeout, clearTimeout, Date, Promise,
    require: (name) => { if (!(name in deps)) throw new Error("unexpected " + name); return deps[name]; } };
  vm.runInNewContext(fs.readFileSync(path.join(root, "lib/local-models.js"), "utf8"), sandbox);
  return { api: sandbox.module.exports, posted };
}

test("a shutdown waits for the model call running, and starts no other", async () => {
  const { api, posted } = models();
  let first = null;
  const running = api.localRerankScores("q", ["a"]).then((r) => { first = Date.now(); return r; });
  api.localRerankScores("q", ["b"]).catch(() => {});
  await new Promise((r) => setTimeout(r, 20));
  const asked = Date.now();
  await api.stop();
  assert.ok(first && first <= Date.now(), "the running call finished before the shutdown went on");
  assert.ok(Date.now() - asked >= 150, "it waited for it");
  assert.deepEqual(await running, [1]);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(posted, ["rerank", "stop"], "the waiting call never started, and the worker was told to stop");
});

test("with nothing running, a shutdown goes straight on", async () => {
  const { api } = models();
  const asked = Date.now();
  await api.stop();
  assert.ok(Date.now() - asked < 100);
});

// A model job is many onnxruntime runs in a row. Quit part way through one,
// for real: waiting a few seconds for it crashed exactly as Closedhand did
// (2026-12-06), and refusing the next step exits cleanly.
test("quitting in the middle of a real model job exits cleanly", () => {
  const { spawnSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "models-stop-"));
  // A one-node MatMul model, its protobuf written out by hand.
  const varint = (n) => { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); };
  const field = (num, wire, v) => Buffer.concat(wire === 0 ? [varint((num << 3) | wire), varint(v)] : [varint((num << 3) | wire), varint(v.length), v]);
  const str = (num, t) => field(num, 2, Buffer.from(t));
  const dim = field(1, 0, 256), shape = field(2, 2, Buffer.concat([field(1, 2, dim), field(1, 2, dim)]));
  const type = field(1, 2, Buffer.concat([field(1, 0, 1), shape]));
  const io = (n) => Buffer.concat([str(1, n), field(2, 2, type)]);
  const node = Buffer.concat([str(1, "A"), str(1, "B"), str(2, "C"), str(4, "MatMul")]);
  const graph = Buffer.concat([field(1, 2, node), str(2, "g"), field(11, 2, io("A")), field(11, 2, io("B")), field(12, 2, io("C"))]);
  fs.writeFileSync(path.join(dir, "mm.onnx"), Buffer.concat([field(1, 0, 7), field(8, 2, Buffer.concat([str(1, ""), field(2, 0, 13)])), field(7, 2, graph)]));
  const ort = JSON.stringify(require.resolve("onnxruntime-node", { paths: [root] }));
  fs.writeFileSync(path.join(dir, "worker.js"), `
    const { parentPort } = require("worker_threads");
    const ort = require(${ort});
    const stopRuns = require(${JSON.stringify(path.join(root, "lib/model-stop.js"))}).guardRuns(ort);
    parentPort.on("message", async (msg) => {
      if (msg.op === "stop") return stopRuns();
      try {
        const session = await ort.InferenceSession.create(${JSON.stringify(path.join(dir, "mm.onnx"))});
        const t = new ort.Tensor("float32", new Float32Array(256 * 256).fill(0.5), [256, 256]);
        for (;;) await session.run({ A: t, B: t });
      } catch (e) { parentPort.postMessage(e.message); }
    });`);
  fs.writeFileSync(path.join(dir, "main.js"), `
    const { Worker } = require("worker_threads");
    const w = new Worker(${JSON.stringify(path.join(dir, "worker.js"))});
    w.unref();
    let said = null;
    w.on("message", (m) => { said = m; });
    w.postMessage({ op: "job" });
    setTimeout(async () => {
      w.postMessage({ op: "stop" });
      const until = Date.now() + 10000;
      while (!said && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
      console.log(said);
      process.exit(0);
    }, 800);`);
  const ran = spawnSync(process.execPath, [path.join(dir, "main.js")], { encoding: "utf8", timeout: 30000 });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(ran.stderr.includes("Napi::Error"), false, ran.stderr);
  assert.equal(ran.status, 0, "exited cleanly, not aborted");
  assert.equal(ran.stdout.trim(), "Closedhand is stopping", "the job was stopped at its next step");
});

test("the bot's shutdown stops the model before it exits", () => {
  const index = fs.readFileSync(path.join(root, "index.js"), "utf8");
  const close = index.slice(index.indexOf("async function closeCleanly"), index.indexOf("async function stopCleanly"));
  assert.match(close, /const models = require\.cache\[require\.resolve\("\.\/lib\/local-models"\)\];/);
  assert.match(close, /models \? models\.exports\.stop\(\) : null/);
  assert.ok(close.indexOf("stop()") < close.indexOf("flushUsage"));
  // Its last resort comes inside the Mac app's own 22 seconds.
  assert.match(close, /setTimeout\(\(\) => process\.exit\(code\), 12000\)/);
  assert.match(fs.readFileSync(path.join(root, "desktop/Sources/ClosedHand/Supervisor.swift"), "utf8"), /addingTimeInterval\(22\)/);
  // The worker, told to stop, refuses its models' next step.
  const worker = fs.readFileSync(path.join(root, "lib/local-models-worker.js"), "utf8");
  assert.match(worker, /const stopRuns = require\("\.\/model-stop"\)\.guardRuns\(require\("onnxruntime-node"\)\);/);
  assert.match(worker, /if \(op === "stop"\) \{ stopRuns\(\); return; \}/);
});

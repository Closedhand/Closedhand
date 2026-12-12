// The sandbox computer's first start on a Mac fetches its system, some
// minutes, and each request meanwhile is held and answered 503 with how far it
// has got (desktop/workspace/host.js). Each one failed, and the LLM tried
// again ten times over three minutes. Now a sandbox tool says the sandbox
// computer is being prepared, a chat turn hands the work to a task, and the
// task or routine waits for it, saying how far it has got, then does the step
// (lib/sandbox.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

// A stand-in for the Mac's sandbox host: downloading until it has been asked
// how it is a few times, then running (or failing again, with failsAgain).
// refuseStarts: how many starts are turned away before one is taken.
function host({ readyAfter = 3, state = "downloading", failsAgain = false, refuseStarts = 0 } = {}) {
  let asked = 0, progress = 10;
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const send = (code, body) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.url === "/health") {
      asked++;
      if (state !== "running" && state !== "error" && asked >= readyAfter) state = failsAgain ? "error" : "running";
      progress = Math.min(99, progress + 30);
      return send(200, { status: "ok", workspace_status: state, progress, message: state === "error" ? "The sandbox computer could not start." : "" });
    }
    if (req.url === "/runtime/start") {
      if (refuseStarts > 0) { refuseStarts--; return send(503, { error: "The sandbox computer is closing. Try again in a moment." }); }
      state = "downloading"; return send(200, { status: state });
    }
    if (state !== "running") {
      const message = `Preparing the sandbox computer, ${progress}%. You can keep using Closedhand.`;
      return send(503, { status: state, isolation: "virtual-machine", progress, error: message, message });
    }
    send(200, { results: [{ url: "https://example.com/", title: "Example" }] });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen, port: server.address().port })));
}

function sandboxAt(port) {
  process.env.SANDBOX_URL = `http://127.0.0.1:${port}`;
  process.env.SANDBOX_TOKEN = "test-token";
  delete require.cache[require.resolve("../lib/sandbox")];
  return require("../lib/sandbox");
}

test("a step while the sandbox computer is prepared says so, and is not a failure to try again", async () => {
  const { server, port } = await host({ readyAfter: 99 });
  try {
    const sandbox = sandboxAt(port);
    const failed = await sandbox.sandboxRequest("u1", "POST", "/browse", { url: "https://example.com/" }).then(() => null, (e) => e);
    assert.ok(failed, "the step is not done yet");
    assert.equal(failed.message, "The sandbox computer is still being prepared, 10% so far.");
    assert.deepEqual(failed.preparing, { status: "downloading", progress: 10 });
    // As a tool's error, whatever the tool put before it.
    const said = sandbox.preparingResult({ error: `Browser action failed: ${failed.message}` });
    assert.equal(said.error, undefined, "not an error");
    assert.equal(said.sandbox_preparing, "The sandbox computer is still being prepared, 10% so far.");
    // Any other failure is left as it was.
    assert.deepEqual(sandbox.preparingResult({ error: "Browser action failed: HTTP 500: boom" }), { error: "Browser action failed: HTTP 500: boom" });
    assert.deepEqual(sandbox.preparingResult({ results: [] }), { results: [] });
    // No room for it: said plainly, with the offer to find what can go.
    const room = sandbox.preparingResult({ error: 'Sandbox exec failed: HTTP 503: {"status":"error","error":"Free at least 4 GB of disk space to prepare the Workspace."}' });
    assert.match(room.error, /^The sandbox computer can't start: the computer running Closedhand needs at least 4 GB of free disk space for it\. Offer to look for what could go/);
    assert.match(room.error, /nothing is deleted without their yes\.$/);
  } finally { server.close(); }
});

test("asking how the sandbox computer is while it is prepared says the same, so the work is handed on rather than asked again", async () => {
  const { server, port } = await host({ readyAfter: 99 });
  try {
    const sandbox = sandboxAt(port);
    const status = await sandbox.getSandboxStatus("u1");
    assert.equal(status.agentStatus, "downloading");
    assert.deepEqual(sandbox.preparingResult(status), { sandbox_preparing: "The sandbox computer is still being prepared, 40% so far.", note: "The sandbox computer is getting ready. The same step works once it is ready." });
  } finally { server.close(); }
  assert.equal(require("../lib/sandbox").preparingResult({ exists: true, status: "static", agentStatus: "starting", message: "Starting the sandbox computer…" }).sandbox_preparing, "The sandbox computer is still being prepared.");
  // Ready, asleep or broken, it is an answer like any other.
  for (const agentStatus of ["ok", "sleeping", "error", "unreachable"]) {
    const said = { exists: true, status: "static", agentStatus };
    assert.deepEqual(require("../lib/sandbox").preparingResult(said), said);
  }
});

test("a task waits for the sandbox computer, saying how far it has got, then does the step", async () => {
  const { server, port } = await host({ readyAfter: 3 });
  try {
    const sandbox = sandboxAt(port);
    const lines = [];
    let ran = 0;
    const step = () => { ran++; return sandbox.sandboxRequest("u1", "POST", "/browse", {}).catch((e) => sandbox.preparingResult({ error: e.message })); };
    const first = await step();
    assert.ok(first.sandbox_preparing);
    const done = await sandbox.afterPreparing("u1", first, step, (line) => lines.push(line), { everyMs: 5 });
    assert.deepEqual(done, { results: [{ url: "https://example.com/", title: "Example" }] }, "the step done once it is ready");
    assert.equal(ran, 2, "once more, not over and over");
    assert.deepEqual(lines, ["Preparing the sandbox computer, 40%", "Preparing the sandbox computer, 70%"]);
    // A result that is not waiting is passed on as it is.
    assert.deepEqual(await sandbox.afterPreparing("u1", { ok: 1 }, step), { ok: 1 });
  } finally { server.close(); }
});

test("a sandbox computer that cannot start, or takes too long, ends the wait with why", async () => {
  {
    // Started once more, as a failed first start can be a passing one
    // (setup run, 2026-12-08); only the second failure ends the wait.
    const { server, seen, port } = await host({ state: "error", failsAgain: true });
    try {
      const sandbox = sandboxAt(port);
      assert.deepEqual(await sandbox.whenReady("u1", null, { everyMs: 5 }), { error: "The sandbox computer could not start." });
      assert.equal(seen.filter((s) => s === "POST /runtime/start").length, 1, "one fresh try, never a loop");
    } finally { server.close(); }
  }
  {
    const { server, port } = await host({ readyAfter: 1e9 });
    try {
      const sandbox = sandboxAt(port);
      assert.deepEqual(await sandbox.whenReady("u1", null, { everyMs: 5, maxMs: 60 }), { error: "The sandbox computer is taking too long to get ready." });
    } finally { server.close(); }
  }
});

test("one that went to sleep is started again while waited for", async () => {
  const { server, seen, port } = await host({ state: "sleeping", readyAfter: 4 });
  try {
    const sandbox = sandboxAt(port);
    assert.equal(await sandbox.whenReady("u1", null, { everyMs: 5 }), true);
    assert.equal(seen.filter((s) => s === "POST /runtime/start").length, 1);
  } finally { server.close(); }
});

test("one whose start failed is started once more while waited for, and the wait goes on", async () => {
  {
    const { server, seen, port } = await host({ state: "error" });
    try {
      const sandbox = sandboxAt(port);
      assert.equal(await sandbox.whenReady("u1", null, { everyMs: 5 }), true);
      assert.equal(seen.filter((s) => s === "POST /runtime/start").length, 1);
    } finally { server.close(); }
  }
  {
    // A start the Mac turned away is not the fresh try: it is asked for again.
    const { server, seen, port } = await host({ state: "error", refuseStarts: 1 });
    try {
      const sandbox = sandboxAt(port);
      assert.equal(await sandbox.whenReady("u1", null, { everyMs: 5 }), true);
      assert.equal(seen.filter((s) => s === "POST /runtime/start").length, 2);
    } finally { server.close(); }
  }
});

test("sandbox_status says what the sandbox computer is doing, not the controller's ok", async () => {
  {
    const { server, port } = await host({ state: "error" });
    try {
      const sandbox = sandboxAt(port);
      assert.deepEqual(await sandbox.getSandboxStatus("u1"),
        { exists: true, status: "static", agentStatus: "error", message: "The sandbox computer could not start." });
    } finally { server.close(); }
  }
  {
    const { server, port } = await host({ state: "running" });
    try {
      const sandbox = sandboxAt(port);
      assert.deepEqual(await sandbox.getSandboxStatus("u1"), { exists: true, status: "static", agentStatus: "ok" });
    } finally { server.close(); }
  }
});

test("a task stopped while it waits ends as stopped", async () => {
  const { server, port } = await host({ readyAfter: 1e9 });
  try {
    const sandbox = sandboxAt(port);
    const stop = new AbortController();
    const { withTaskRun } = require("../lib/task-model");
    const waiting = withTaskRun({ userId: "u1", taskId: "t1", signal: stop.signal }, () => sandbox.whenReady("u1", null, { everyMs: 5 }));
    setTimeout(() => stop.abort(), 30);
    await assert.rejects(waiting, (e) => e.code === "TASK_STOPPED");
  } finally { server.close(); }
});

test("every sandbox tool says it, a chat turn hands the work over, and tasks and routines wait", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(read("lib/tools/handlers.js"), /if \(\/\^sandbox_\/\.test\(toolName\)\) result = require\("\.\.\/sandbox"\)\.preparingResult\(result\);/);
  const engine = read("lib/engine.js");
  assert.match(engine, /tr\.content\.includes\('"sandbox_preparing"'\)\)\) waitMet = "the sandbox computer is still being prepared";/);
  assert.match(engine, /&& \(waitMet \|\| \(toolsUsed\.size > 0/, "at once, whatever the rounds or the time");
  const agents = read("lib/agents.js");
  assert.match(agents, /return require\("\.\/sandbox"\)\.afterPreparing\(userId, first, \(\) => \{ showLive\(lastStatus\); return runTool\(\); \}, showLive\);/, "the task's own steps, said again once it is ready");
  assert.match(agents, /r = await require\("\.\/sandbox"\)\.afterPreparing\(userId, await runTool\(\), runTool, limits\.onStep\);/, "a sub-run's");
  const routines = read("lib/automations.js");
  assert.match(routines, /const result = await require\("\.\/sandbox"\)\.afterPreparing\(userId, await runTool\(\), runTool\);/, "a routine's");
  // The wait is never inside the person's lock: they can talk to Closedhand meanwhile.
  for (const code of [agents, routines]) assert.doesNotMatch(code, /acquireUserMutex\([^)]*\)[^;]*afterPreparing/);
});

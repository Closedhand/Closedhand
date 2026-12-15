// The Google command-line tool (lib/services/gws.js) runs beside everything
// else: while it works, the rest of Closedhand carries on, a few runs go at
// once and the rest wait, and a run that fails says how it ended, never what
// was asked.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const cp = require("child_process");

// The tool itself is stood in for: each run answers after `delay`, or fails
// the way it is told to.
let live = 0, most = 0, delay = 60, fail = null;
cp.execFileSync = () => "gws 0.0.0";
cp.execFile = (bin, args, opts, cb) => {
  live++; most = Math.max(most, live);
  setTimeout(() => {
    live--;
    if (fail) return cb(Object.assign(new Error(`Command failed: ${bin} ${args.join(" ")}`), fail));
    cb(null, JSON.stringify({ ok: args[2] }));
  }, delay);
};
const google = path.join(__dirname, "../lib/services/google.js");
require.cache[google] = { id: google, filename: google, loaded: true, exports: { getGoogleToken: async () => "token" } };
const { gwsCommand, isGwsAvailable } = require("../lib/services/gws");

test("while the tool runs, the rest of Closedhand carries on", async () => {
  assert.ok(isGwsAvailable());
  let ticked = false;
  setTimeout(() => { ticked = true; }, 0);
  const run = gwsCommand(["gmail", "users", "messages", "get"]);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(ticked, "a timer fired while the tool was still running");
  assert.deepStrictEqual(await run, { ok: "messages" });
});

test("three runs go at once and the rest wait their turn", async () => {
  most = 0;
  const all = await Promise.all(Array.from({ length: 8 }, (_, i) => gwsCommand(["gmail", "users", `m${i}`])));
  assert.strictEqual(most, 3);
  assert.deepStrictEqual(all.map((a) => a.ok), ["m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
});

test("a run that fails says how it ended, never what was asked, and frees its turn", async () => {
  const asked = ["gmail", "users", "messages", "list", "--params", '{"q":"from:dana@example.com"}'];
  fail = { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", killed: true, signal: "SIGTERM" };
  await assert.rejects(gwsCommand(asked), (e) => e.message === "gws gmail users messages failed (more than 10 MB back)");
  fail = { killed: true, signal: "SIGTERM", code: null };
  await assert.rejects(gwsCommand(asked, 15000), (e) => e.message === "gws gmail users messages failed (no answer in 15 s)" && !e.message.includes("dana"));
  fail = { code: 2, killed: false, signal: null };
  await assert.rejects(gwsCommand(asked), /failed \(exit 2\)$/);
  fail = null; most = 0;
  await Promise.all([1, 2, 3, 4].map((i) => gwsCommand(["drive", "files", `f${i}`])));
  assert.strictEqual(most, 3, "failed runs gave their turns back");
});

// Where Docker has little memory the sandbox computer's screen and browser
// sleep until needed; with enough they are always on (sandbox-image/agent/
// screen-rest.js, entrypoint.sh). Setup says when Docker is short of memory.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const { createRest } = require("../sandbox-image/agent/screen-rest.js");
const { memoryNote } = require("../webapp/memory-note.js");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

function rig({ asleep = true, busy = () => false, upAfter = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "screen-rest-"));
  if (asleep) fs.writeFileSync(path.join(dir, "asleep"), "");
  const box = { t: 1e6, stops: 0, asked: 0, upAfter, dir };
  box.rest = createRest({
    dir, busy, now: () => box.t,
    ready: async () => ++box.asked > box.upAfter,
    stop: async () => { box.stops++; },
    // The start's own short waits pass at once; how long a request is held, in real time.
    wait: (ms) => ms > 1000 ? new Promise((r) => setTimeout(r, 100)) : new Promise((r) => { box.t += ms; setImmediate(r); }),
  });
  box.flag = () => fs.existsSync(path.join(dir, "asleep"));
  return box;
}
function answer() {
  const res = new EventEmitter();
  res.status = (c) => { res.code = c; return res; };
  res.json = (b) => { res.body = b; };
  return res;
}

test("asleep until something needs it, then ready for the request that woke it", async () => {
  const b = rig({ upAfter: 3 });
  assert.equal(b.rest.state, "sleeping");
  assert.equal(b.rest.status().status, "sleeping", "asking how it is wakes nothing");
  assert.ok(b.flag());
  const res = answer();
  assert.equal(await b.rest.needed(res), true);
  assert.equal(b.rest.state, "running");
  assert.ok(!b.flag(), "its parts may start");
  assert.equal(res.code, undefined);
});

test("two requests at once share one start", async () => {
  const b = rig({ upAfter: 5 });
  assert.deepEqual(await Promise.all([b.rest.needed(answer()), b.rest.needed(answer())]), [true, true]);
  assert.equal(b.asked, 6);
});

test("sleeps after 15 quiet minutes, never while it is watched, answering or at work", async () => {
  let working = false;
  const b = rig({ asleep: false, busy: () => working });
  assert.equal(b.rest.state, "running");
  b.t += 14 * 60000; await b.rest.rest();
  assert.equal(b.rest.state, "running", "not before");
  const viewer = new EventEmitter();
  b.rest.hold(viewer);
  b.t += 60 * 60000; await b.rest.rest();
  assert.equal(b.stops, 0, "someone is looking");
  viewer.emit("close");
  await b.rest.rest();
  assert.equal(b.stops, 0, "the quiet spell starts when they leave");
  b.t += 16 * 60000; working = true; await b.rest.rest();
  assert.equal(b.stops, 0, "a job is running");
  working = false; await b.rest.rest();
  assert.equal(b.stops, 1);
  assert.equal(b.rest.state, "sleeping");
  assert.ok(b.flag());
  await b.rest.wake();
  assert.equal(b.rest.state, "running", "and wakes again");
});

test("a start that takes too long is answered as starting, and one that fails says so and can be tried again", async () => {
  const b = rig({ upAfter: Infinity });
  const res = answer();
  assert.equal(await b.rest.needed(res), false);
  assert.equal(res.code, 503);
  assert.ok(["starting", "error"].includes(res.body.status));
  await b.rest.wake();
  b.upAfter = 0;
  await b.rest.wake(); await b.rest.wake();
  assert.equal(b.rest.state, "running");
});

test("only a Docker short of memory sleeps, and everything that uses the screen wakes it", () => {
  const entry = read("sandbox-image/entrypoint.sh"), server = read("sandbox-image/agent/server.js");
  assert.match(entry, /if \[ "\$\{SANDBOX_MODE:-\}" != "vm" \] && \[ "\$\(awk '\/\^MemTotal\/ \{ print \$2 \}' \/proc\/meminfo\)" -lt 6000000 \]; then/);
  assert.match(server, /const screenRest = process\.env\.SCREEN_REST \?/);
  for (const route of ["screenshot", "browser", "phone-browser", "shape"]) assert.match(server, new RegExp(`app\\.post\\("/desktop/${route}", auth, needsScreen, async`), route);
  assert.match(server, /app\.post\("\/browse", needsScreen, async/);
  const status = server.slice(server.indexOf('app.get("/desktop/status"'), server.indexOf('app.get("/desktop/status"') + 700);
  assert.match(status, /screenRest\.state !== "running"\) return res\.json\(screenRest\.status\(\)\)/, "looking at how it is wakes nothing");
  assert.match(read("webapp/views/index.html"), /\/api\/sandbox\/runtime\?ahead=1/);
  assert.match(read("webapp/server.js"), /if \(req\.query\?\.ahead && !process\.env\.WORKSPACE_VM\) return res\.json\(\{ status: "running" \}\);/, "opening the web chat does not wake it in Docker");
});

test("setup says when Docker is short of memory and where to give it more, and nothing otherwise", () => {
  const docker = { container: true, release: "6.12.5-linuxkit" };
  const said = memoryNote({ ...docker, bytes: 2.05e9 });
  assert.match(said, /^Docker has 2 GB of memory and Closedhand needs about 4 GB/);
  assert.match(said, /Docker Desktop's settings, choose Resources/);
  assert.match(memoryNote({ ...docker, bytes: 3e9, release: "6.6.87.2-microsoft-standard-WSL2" }), /\.wslconfig/);
  assert.equal(memoryNote({ ...docker, bytes: 2e9, release: "6.8.0-60-generic" }), "This computer has 2 GB of memory and Closedhand needs about 4 GB to run well.");
  const app = memoryNote({ ...docker, bytes: 2e9, release: "6.6.87.2-microsoft-standard-WSL2", windowsApp: true });
  assert.match(app, /^This PC gives Closedhand 2 GB/);
  assert.doesNotMatch(app, /Docker|wslconfig/, "the Windows app's people never saw either");
  assert.equal(memoryNote({ ...docker, bytes: 4.1e9 }), null, "4 GB is enough");
  assert.equal(memoryNote({ bytes: 2e9, release: "25.6.0", container: false }), null, "never in the Mac app");
  assert.match(read("webapp/server.js"), /state\.memoryNote = require\("\.\/memory-note"\)\.memoryNote\(\);/);
  assert.match(read("webapp/views/setup.html"), /id="memory-short"/);
});

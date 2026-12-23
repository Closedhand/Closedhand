// Against a real Chrome: a tab whose page never answers held up every job's
// steps in both browsers (2026-12-22, sandbox-image/agent/server.js
// freeStuckTabs). Two jobs work beside each other in the real helper, one's
// page locks up, and the other goes on. Needs Chrome (CHROME) and the sandbox
// image's Python packages (PYTHON): GitHub runs it with BROWSER_MUST_RUN=1,
// elsewhere what is missing is skipped.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const vm = require("node:vm");
const { spawn, spawnSync } = require("node:child_process");
const AGENT = path.join(__dirname, "../sandbox-image/agent");
const server = fs.readFileSync(path.join(AGENT, "server.js"), "utf8");
const MUST = process.env.BROWSER_MUST_RUN === "1";
const CHROME = process.env.CHROME || ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome"].find((p) => fs.existsSync(p));
const PYTHON = process.env.PYTHON;
const python = !!PYTHON && spawnSync(PYTHON, ["-c", "import playwright"]).status === 0;
const PORT = 9561, SITE = 9562, page = (p) => `http://127.0.0.1:${SITE}/${p}`;

// The socket package's few calls, on Node's own WebSocket.
class Socket {
  constructor(url) { this.ws = new WebSocket(url); }
  on(what, fn) { this.ws.addEventListener(what, (e) => fn(what === "message" ? e.data : what === "error" ? new Error(e.message || "socket") : undefined)); }
  send(data) { this.ws.send(data); }
  close() { this.ws.close(); }
  terminate() { this.ws.close(); }
}
const take = (name) => { const at = server.search(new RegExp(`^(async )?function ${name}\\(`, "m")); return server.slice(at, server.indexOf("\n}\n", at) + 3); };
const botTabs = new Set(), said = [];
const box = { require: (n) => (n === "ws" ? Socket : require(n)), CDP_PORT: PORT, HEADLESS_PORT: PORT + 9, botTabs, fetch, setTimeout, clearTimeout, URL, console: { log: (l) => said.push(l) } };
vm.runInNewContext(["httpJson", "cdpCall", "freeStuckTabs"].map(take).join("\n") + "\nthis.free = freeStuckTabs; this.list = () => httpJson(`http://127.0.0.1:${CDP_PORT}/json/list`);", box);
const tabs = async () => (await box.list()).filter((t) => t.type === "page");

// A shop's list of addresses: the choices are drawn by their labels, and the
// button is an empty input laid over its words (2026-12-23).
const CHOICES = `<title>choose</title><style>.r{opacity:0;position:absolute}.gone{display:none}</style>
<input class="r" type="radio" name="a" id="a1" checked><label for="a1">Ada Example, 1 High Street</label>
<label><input class="gone" type="radio" name="a" id="a2">Bo Example, 2 Low Road</label>
<label for=""><input class="r" type="radio" name="a" id="a4">Cy Example, 3 Back Lane <a href="#e">Edit</a></label>
<input class="gone" type="radio" name="a" id="a3">
<span><span><input type="submit" onclick="document.title='sent'"><span>Deliver to this address</span></span></span>
<input type="submit" aria-labelledby="x1"><span id="x1">Use this card</span><input type="submit" value="Go back">
<div><button></button><a href="#">One</a></div>`;
async function withChrome(fn) {
  const site = http.createServer((q, s) => {
    s.setHeader("content-type", "text/html");
    if (q.url === "/never") return; // accepted, and never answered
    if (q.url === "/choose") return s.end(CHOICES);
    s.end(`<title>${q.url.slice(1)}</title><p>${"Words on the page. ".repeat(20)}</p><button onclick="document.title='pressed'">Press</button>${q.url === "/stuck" ? "<script>setTimeout(() => { while (true) {} }, 1500)</script>" : ""}`);
  }).listen(SITE);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ch-tabs-"));
  const chrome = spawn(CHROME, ["--headless=new", "--no-sandbox", "--disable-gpu", "--site-per-process", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
  try {
    for (let i = 0; i < 80 && !(await box.list().catch(() => null)); i++) await new Promise((r) => setTimeout(r, 250));
    await fn();
  } finally {
    chrome.kill("SIGKILL"); site.closeAllConnections(); site.close();
    await new Promise((r) => setTimeout(r, 500));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
const open = (url) => fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: "PUT" }).then((r) => r.json());

test("a tab that stopped answering is closed, the person's opened again, the rest left alone", { skip: !CHROME && !MUST && "no CHROME", timeout: 60000 }, () => withChrome(async () => {
  await open(page("fine"));
  assert.equal(await box.free(), 0, "nothing to do while all answer");
  const stuck = await open(`http://localhost:${SITE}/stuck`);
  botTabs.add(stuck.id);
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(await box.free(), 1);
  await new Promise((r) => setTimeout(r, 500));
  const left = await tabs();
  assert.ok(!left.some((t) => t.id === stuck.id), "gone");
  assert.ok(left.some((t) => t.url === page("fine")));
  assert.match(said.at(-1), /closed a tab that had stopped answering: http:\/\/localhost/);
}));

test("two jobs in the real helper keep to their own pages, and one's stuck page does not stop the other", { skip: !(CHROME && python) && !MUST && "no CHROME or PYTHON with playwright", timeout: 150000 }, () => withChrome(async () => {
  let child, n = 0, buf = "", waiting = null, logged = "";
  const start = () => {
    buf = "";
    child = spawn(PYTHON, ["-u", "-m", "browser_helper", "serve"], { cwd: AGENT, env: { ...process.env, PYTHONPATH: AGENT, PYTHONDONTWRITEBYTECODE: "1", CDP_URL: `http://127.0.0.1:${PORT}` }, stdio: ["pipe", "pipe", "pipe"] });
    child.stderr.on("data", (d) => { logged += d; process.stderr.write(d); });
    child.stdout.on("data", (d) => { buf += d; const at = buf.indexOf("\n"); if (at >= 0) { const m = JSON.parse(buf.slice(0, at)); buf = buf.slice(at + 1); waiting(m); } });
  };
  const ask = (job, step, more = {}) => new Promise((resolve) => { waiting = resolve; child.stdin.write(JSON.stringify({ id: ++n, op: "step", engine: "visible", job, step, ...more }) + "\n"); });
  start();
  try {
    const shop = await ask("task", { action: "outline", url: page("shop") });
    assert.equal(shop.result.title, "shop", JSON.stringify(shop).slice(0, 300));
    assert.equal((await ask("routine", { action: "outline", url: page("table") })).result.title, "table");
    // Not in front any more, and still worked in.
    const pressed = await ask("task", { action: "click", selector: "button" });
    assert.equal(pressed.result.url, page("shop"));
    assert.equal((await ask("task", { action: "eval_js", script: "document.title" })).result.result, "pressed");
    assert.equal((await ask("routine", { action: "eval_js", script: "document.title" })).result.result, "table");
    assert.ok((await ask("task", { action: "screenshot" }, { behind: "routine" })).result.image.length > 1000, "and from behind");
    // Handed on, and a finished job's tab closed.
    const chat = await ask("", { action: "eval_js", script: "document.title" }, { was: "task", done: ["routine"] });
    assert.equal(chat.result.result, "pressed");
    assert.ok(!(await tabs()).some((t) => t.url === page("table")));

    // A choice drawn by its label is listed and pressed, and a button has the
    // name a person sees on it.
    const list = (await ask("chooser", { action: "outline", url: page("choose") })).result.outline;
    assert.match(list, /radio "Ada Example, 1 High Street" \(checked\)/, list);
    assert.match(list, /radio "Cy Example, 3 Back Lane Edit"/, "one whose label says it is for nothing: " + list);
    assert.match(list, /button "Deliver to this address"/, list);
    assert.match(list, /button "Use this card"\n\[\d+\] button "Go back"\n\[\d+\] button\n/, list);
    assert.equal((list.match(/radio/g) || []).length, 3, "one hidden with nothing to press is not listed: " + list);
    const second = Number(/\[(\d+)\] radio "Bo Example, 2 Low Road"/.exec(list)[1]);
    assert.equal((await ask("chooser", { action: "click", ref: second })).result.clicked, true);
    assert.equal((await ask("chooser", { action: "eval_js", script: "document.querySelector('[name=a]:checked').id" })).result.result, "a2");

    const third = Number(/\[(\d+)\] radio "Cy Example/.exec(list)[1]);
    assert.equal((await ask("chooser", { action: "click", ref: third })).result.clicked, true);
    assert.equal((await ask("chooser", { action: "eval_js", script: "document.querySelector('[name=a]:checked').id" })).result.result, "a4");

    // A step that never ends says what it waits on when asked, before it is stopped.
    ask("", { action: "eval_js", script: "new Promise(() => {})" });
    await new Promise((r) => setTimeout(r, 3000));
    child.kill("SIGUSR1");
    for (let i = 0; i < 20 && !/out of time/.test(logged); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(logged, /out of time in _one:\d+ > _step:\d+ > _do:\d+/);
    child.kill("SIGKILL"); start();
    assert.equal((await ask("", { action: "eval_js", script: "document.title" })).result.result, "pressed");

    const before = new Set((await tabs()).map((t) => t.id));
    await ask("routine", { action: "outline", url: `http://localhost:${SITE}/stuck` });
    for (const t of await tabs()) if (!before.has(t.id)) botTabs.add(t.id);
    await new Promise((r) => setTimeout(r, 2000));
    child.kill("SIGKILL"); start(); // as a step that ran out its time leaves it
    const held = await ask("", { action: "eval_js", script: "document.title" });
    assert.match(held.result.error || "", /Could not attach/, "this is what held up every job");
    assert.deepEqual(held.unreached, ["visible"]);
    assert.equal(await box.free(), 1);
    assert.equal((await ask("", { action: "eval_js", script: "document.title" })).result.result, "pressed", "the chat's page as it was");
  } finally { child.kill("SIGKILL"); }
}));

test("the agent looks for stuck tabs before a new helper attaches, and when one could not", () => {
  const run = take("browseRequest");
  assert.match(run, /if \(!helperRunning\(\)\) await freeStuckTabs\(\);\n\s+let msg = await ask\(timeout\);/);
  assert.match(run, /msg\.unreached\.length && await freeStuckTabs\(\) && \/Could not attach\//);
});

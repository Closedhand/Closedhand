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
// Checkouts that work differently, each as shops build them: addresses that
// arrive a second after the press, a choice inside a web component, a
// countdown that never rests, a poll never answered, and a payment company's
// own box (2026-12-23).
const SHOP = `<title>shop checkout</title><header><nav><a href="/shop">Shop</a></nav></header><main><h1>Checkout</h1>
<button id="change">Change address</button><button id="nothing">Nothing</button><p>Total</p><p>£14.50</p><p id="clock"></p><div id="list"></div><day-choice></day-choice>
<iframe src="http://localhost:${SITE}/paybox" width="300" height="120"></iframe><button onclick="location.href='/slowpage'">Review order</button></main><script>
change.onclick = async () => { list.innerHTML = '<h2>Choose an address</h2>'; list.innerHTML += await (await fetch('/addresses')).text(); };
setInterval(() => { clock.textContent = 'Held for ' + Date.now(); }, 90); fetch('/never').catch(() => {});
customElements.define('day-choice', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<p>Pick a day</p><label><input type="radio" name="d">Monday</label>'; } });
</script>`;
// A form whose postcode brings the ways to send it a moment later.
const DELIVERY = `<title>delivery</title><h1>Delivery</h1><input id="nm" placeholder="Full name" autocomplete="name"><input id="pc" placeholder="Postcode" autocomplete="postal-code"><div id="ways"></div><script>
pc.oninput = async () => { if (pc.value.length < 7) return; ways.textContent = 'Looking'; ways.innerHTML = await (await fetch('/ways')).text(); };</script>`;
// A table's change page as one booking site builds it: days and times are plain
// cells and links to nowhere, the first copy of the choices is a hidden one,
// and the button stays grey in one language (2026-12-26).
const TABLE = (lang) => `<title>table</title><style>td,.c{cursor:pointer}.off{display:none}</style><p class="off">18:30</p><h3>Change your booking</h3>
<button id="d">Fri 15</button><table id="cal" class="off"><tr>${[13, 14, 15].map((n) => `<td class="day${n === 15 ? " day--selected" : ""}">${n}</td>`).join("")}</tr></table><a class="arrow arrow--next"><i></i>&nbsp;</a>
<button id="t">18:30</button><ul id="times" class="off">${["18:15", "18:30", "20:00"].map((x) => `<li><a class="c">${x}</a></li>`).join("")}</ul>
<div class="c">Offers <a href="#o">See</a> <span>all of them</span></div><seat-pick></seat-pick><button id="find" disabled>Find a table</button><script>
customElements.define('seat-pick', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<p style="cursor:pointer" class="selected">By the window, for the whole evening, with the lamp, the long bench and the view, £2.50 a head</p>'; } });
d.onclick = () => cal.classList.toggle('off'); t.onclick = () => times.classList.toggle('off');
for (const c of cal.querySelectorAll('td')) c.onclick = () => { d.textContent = 'Day ' + c.textContent; cal.classList.add('off'); };
for (const c of times.querySelectorAll('a')) c.onclick = () => { t.textContent = c.textContent; times.classList.add('off'); document.title = 'chose ' + c.textContent; find.disabled = ${lang === "en-GB"}; };</script>`;
async function withChrome(fn) {
  const site = http.createServer((q, s) => {
    s.setHeader("content-type", "text/html; charset=utf-8");
    if (q.url === "/never") return; // accepted, and never answered
    if (q.url === "/choose") return s.end(CHOICES);
    if (q.url === "/checkout") return s.end(SHOP);
    if (q.url === "/delivery") return s.end(DELIVERY);
    if (q.url.startsWith("/table?")) return s.end(TABLE(new URL(q.url, "http://x").searchParams.get("language")));
    if (q.url === "/ways") return setTimeout(() => s.end('<label><input type="radio" name="w">Standard, free</label>'), 1000);
    if (q.url === "/paybox") return s.end(`<p>Card on file</p><button onclick="this.textContent='Paid £14.50'">Pay £14.50</button>`);
    if (q.url === "/addresses") return setTimeout(() => s.end('<label><input type="radio" name="to">Ada Example, 1 High Street</label>'), 1200);
    if (q.url === "/slowpage") return setTimeout(() => s.end("<title>review</title><h1>Review</h1><p>Delivering to Ada Example</p><button>Place order</button>"), 1500);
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

    // Days and times that only a script makes pressable have numbers too.
    const n = (o, re) => Number((re.exec(o) || assert.fail(`no ${re} in: ${o}`))[1]);
    const table = async (step) => (await ask("table", step)).result;
    let o = (await table({ action: "outline", url: page("table?language=en-GB") })).outline;
    assert.match(o, /link "next"/, "a drawing by what it does: " + o);
    assert.match(o, /button "By the window.*£2\.50 a head" \(selected\)/, "in a web component, and in full: " + o);
    assert.doesNotMatch(o, /button "(Offers|all of them)/, "a card with its own link is not one press: " + o);
    o = (await table({ action: "click", ref: n(o, /\[(\d+)\] button "Fri 15"/) })).outline;
    assert.match(o, /\[\d+\] button "15" \(selected\)/, o);
    o = (await table({ action: "click", ref: n(o, /\[(\d+)\] button "14"/) })).outline;
    o = (await table({ action: "click", ref: n(o, /\[(\d+)\] button "18:30"/) })).outline;
    // Still grey after several choices, and said without a press.
    let noted = null;
    for (let i = 0; i < 6 && !noted; i++) noted = (await table({ action: "click", ref: n(o, /\[(\d+)\] button "Day 14"/) })).note;
    assert.match(noted, /"Find a table" is still greyed out\. .*in place of en-GB/);
    // Two on view and none named: refused, not the first of them.
    assert.match((await table({ action: "click", selector: 'text="18:30"' })).error, /matches 2 elements on view/);
    assert.equal((await table({ action: "click", ref: n(o, /link "18:15"\n\[(\d+)\] link "18:30"/) })).title, "chose 18:30");
    // One on view behind a hidden copy is found.
    assert.equal((await table({ action: "click", selector: 'text="18:30"' })).clicked, true);
    const grey = await table({ action: "click", ref: n(o, /\[(\d+)\] button "Find a table" \(disabled\)/) });
    assert.match(grey.error, /greyed out/);
    assert.match(grey.hint, /in place of en-GB \(en-US\)/);

    const third = Number(/\[(\d+)\] radio "Cy Example/.exec(list)[1]);
    assert.equal((await ask("chooser", { action: "click", ref: third })).result.clicked, true);
    assert.equal((await ask("chooser", { action: "eval_js", script: "document.querySelector('[name=a]:checked').id" })).result.result, "a4");

    // A press comes back with the page as it ended up, its words included.
    const at = async (step) => { const from = Date.now(), r = (await ask("buyer", step)).result; return { ...r, took: Date.now() - from }; };
    const num = (text, what) => { const m = new RegExp(`\\[(\\d+)\\] ${what}`).exec(text); assert.ok(m, `${what} in: ${text}`); return Number(m[1]); };
    const shopping = (await at({ action: "outline", url: page("checkout") })).outline;
    assert.match(shopping, /- Total \| £14\.50/, shopping);
    assert.match(shopping, /Pick a day\n\[\d+\] radio "Monday"/, "inside a web component: " + shopping);
    assert.match(shopping, /\(in a box from localhost\)\n- Card on file\n\[1001\] button "Pay £14\.50"/, "and a box from elsewhere: " + shopping);
    const nothing = await at({ action: "click", ref: num(shopping, 'button "Nothing"') });
    assert.ok(nothing.clicked && nothing.took < 5000, `a page that never rests is not waited out: ${nothing.took} ms`);
    const chosen = await at({ action: "click", ref: num(shopping, 'button "Change address"') });
    assert.match(chosen.outline, /## Choose an address\n\[\d+\] radio "Ada Example, 1 High Street"/, "what came a second later is there: " + chosen.outline);
    const monday = await at({ action: "click", ref: num(shopping, 'radio "Monday"') });
    assert.match(monday.outline, /radio "Monday" \(checked\)/, JSON.stringify(monday).slice(0, 600));
    assert.match((await at({ action: "click", ref: 1001 })).outline, /\[1001\] button "Paid £14\.50"/, "pressed inside the box");
    const review = await at({ action: "click", ref: num(shopping, 'button "Review order"') });
    assert.equal(review.title, "review", JSON.stringify(review).slice(0, 600));
    assert.match(review.outline, /# Review\n- Delivering to Ada Example\n\[\d+\] button "Place order"/);
    // Typing comes back with the page as it ended up too, on its own, at the
    // end of a run of boxes, and as an address from the Wallet.
    const form = (await at({ action: "outline", url: page("delivery") })).outline, box1 = num(form, 'textbox "Full name"'), box2 = num(form, 'textbox "Postcode"');
    const typed = await at({ action: "fill", ref: box2, text: "SA1 2MP" });
    assert.match(typed.outline, /textbox "Postcode" = "SA1 2MP"\n\[\d+\] radio "Standard, free"/, JSON.stringify(typed).slice(0, 600));
    await at({ action: "outline", url: page("fine") });
    await at({ action: "outline", url: page("delivery") });
    const run = await ask("buyer", undefined, { op: "batch", steps: [{ action: "fill", ref: box1, text: "Ada Example" }, { action: "fill", ref: box2, text: "SA1 2MP" }] });
    assert.match(run.result.outline, /"Ada Example"[^]*radio "Standard, free"/, JSON.stringify(run).slice(0, 600));
    assert.ok(run.result.results.every((r) => r.filled && !r.outline), "the page comes once, at the end");
    await at({ action: "outline", url: page("fine") });
    await at({ action: "outline", url: page("delivery") });
    const script = require("../lib/wallet").addressScript({ name: "Ada Example", postcode: "SA1 2MP" });
    const put = await new Promise((ok) => { let out = ""; const c = spawn(PYTHON, ["-c", script], { env: { ...process.env, PYTHONPATH: AGENT, PYTHONDONTWRITEBYTECODE: "1", CDP_URL: `http://127.0.0.1:${PORT}`, CH_BROWSER_JOB: "buyer" }, stdio: ["ignore", "pipe", "inherit"] }); c.stdout.on("data", (d) => { out += d; }).on("end", () => ok(out)); });
    assert.deepEqual(JSON.parse(put).filled, ["name", "postcode"], put);
    assert.match((await at({ action: "outline" })).outline, /radio "Standard, free"/, "waited for what the address brought");
    const gone = await at({ action: "click", selector: "#not-here" });
    assert.ok(gone.clicked === false && gone.took < 4500, `what is not there is said soon: ${gone.took} ms`);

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

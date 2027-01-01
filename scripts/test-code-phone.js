// Closedhand Code on a phone (webapp/code-phone.js): a link that works once,
// then the phone's own token, passed on to OpenCode with OpenCode's password.
// Run with a stand-in OpenCode that says what it was asked; needs no packages.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { createCodePhones, tokenOf, kindOf } = require("../webapp/code-phone");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const listen = (s) => new Promise((ok) => s.listen(0, "127.0.0.1", () => ok(s.address().port)));
const basic = (user, pass) => "Basic " + Buffer.from(user + ":" + pass).toString("base64");

async function setUp(t, { reach } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ch-phone-")), file = path.join(dir, "phones.json"), asked = [], T = { now: Date.now(), up: true, woken: 0 };
  const code = http.createServer((q, r) => {
    let body = "";
    q.on("data", (d) => (body += d)).on("end", () => {
      asked.push({ method: q.method, url: q.url, headers: q.headers, body });
      if (q.url === "/api/event") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write("data: one\n\n"); return; }
      r.writeHead(q.method === "POST" ? 201 : 200, { "content-type": "application/json", "x-theirs": "yes" }); r.end(JSON.stringify({ url: q.url }));
    });
  });
  code.on("upgrade", (q, s) => { asked.push({ url: q.url, headers: q.headers }); s.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"); s.on("error", () => {}); s.pipe(s); });
  const port = await listen(code), at = { port, password: "opencodes-own" };
  const phones = createCodePhones({ file: () => file, clock: () => T.now, now: () => (T.up ? at : null), page: (res) => res.status(200).json({ page: true }),
    reach: reach || (async () => { if (!T.up) { T.woken++; T.up = true; } return at; }) });
  const web = http.createServer((req, res) => {
    res.set = (k, v) => { res.setHeader(k, v); return res; };
    res.status = (n) => { res.statusCode = n; return res; };
    res.json = (o) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
    const one = req.url.match(/^\/auth\/connect\/([^/?]+)$/);
    if (one) { req.params = { code: one[1] }; return phones.connect(req, res); }
    phones.pass(req, res, () => { res.statusCode = 299; res.end("dashboard"); });
  });
  web.on("upgrade", (q, s, h) => { if (!phones.upgrade(q, s, h)) s.end("HTTP/1.1 418 Dashboard\r\n\r\n"); });
  const here = await listen(web), base = "http://127.0.0.1:" + here;
  t.after(() => { for (const s of [web, code]) { s.closeAllConnections(); s.close(); } fs.rmSync(dir, { recursive: true, force: true }); });
  const join = async (agent = "OpenCode/1 CFNetwork/3 Darwin/26") => (await (await fetch(phones.pair(base).link, { headers: { accept: "application/json", "user-agent": agent } })).json()).token;
  const ask = (token, where, o = {}) => fetch(base + where, { ...o, headers: { authorization: basic("opencode", token), ...o.headers } });
  const open = (where, headers = {}) => new Promise((ok) => {
    const s = net.connect(here, "127.0.0.1", () => s.write(`GET ${where} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`));
    s.on("error", () => {}); s.once("data", (d) => ok({ s, first: String(d).split("\r\n")[0] }));
    t.after(() => s.destroy());
  });
  return { phones, file, asked, T, base, join, ask, open };
}

test("a link connects one phone, once, for five minutes, and a newer link ends it", async (t) => {
  const c = await setUp(t), json = { headers: { accept: "application/json" } };
  const { link, until } = c.phones.pair("https://someone.example/");
  assert.match(link, /^https:\/\/someone\.example\/auth\/connect\/[\w-]{22}$/);
  assert.equal(until, c.T.now + 300000);
  const old = c.phones.pair(c.base).link, link2 = c.phones.pair(c.base).link;
  assert.equal((await fetch(old, json)).status, 401);
  const browser = await fetch(link2, { headers: { accept: "text/html,*/*" } });
  assert.deepEqual(await browser.json(), { page: true }, "a camera opening it in a browser doesn't use it up");
  const got = await fetch(link2, json);
  assert.equal(got.headers.get("cache-control"), "no-store");
  assert.match((await got.json()).token, /^\d{10}\.[\w-]{43}$/);
  assert.equal((await fetch(link2, json)).status, 401);
  const late = c.phones.pair(c.base).link;
  c.T.now += 300001;
  assert.equal((await fetch(late, json)).status, 401);
  assert.equal(c.phones.list().length, 1);
});

test("what is kept of a phone can't open anything, and is the person's alone to read", async (t) => {
  const c = await setUp(t), token = await c.join(), kept = fs.readFileSync(c.file, "utf8");
  assert.ok(!kept.includes(token) && !kept.includes(token.split(".")[1]));
  assert.equal(fs.statSync(c.file).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(c.phones.list()[0]).sort(), ["at", "id", "name", "seen"]);
});

test("a phone's requests reach OpenCode whole, with OpenCode's password and nothing of Closedhand's", async (t) => {
  const c = await setUp(t), token = await c.join();
  const res = await c.ask(token, "/api/session?limit=2", { method: "POST", body: '{"a":1}', headers: { "content-type": "application/json", cookie: "ch_admin=secret", "x-opencode-directory": "/p" } });
  assert.deepEqual([res.status, res.headers.get("x-theirs"), await res.json()], [201, "yes", { url: "/api/session?limit=2" }]);
  const [q] = c.asked;
  assert.deepEqual([q.method, q.body, q.headers.authorization, q.headers.cookie, q.headers["x-opencode-directory"]], ["POST", '{"a":1}', basic("opencode", "opencodes-own"), undefined, "/p"]);
  assert.match(q.headers.host, /^127\.0\.0\.1:/);
});

test("events arrive as they happen, and removing the phone ends them and everything after", async (t) => {
  const c = await setUp(t), token = await c.join(), other = await c.join("okhttp/5");
  const live = await c.ask(token, "/api/event"), reader = live.body.getReader();
  assert.equal(Buffer.from((await reader.read()).value).toString(), "data: one\n\n");
  const term = await c.open("/api/pty/pty_1/connect", { Authorization: basic("opencode", token) });
  assert.match(term.first, /101/);
  const closed = new Promise((ok) => term.s.once("close", ok));
  await c.phones.remove(c.phones.list().find((p) => p.name === "iPhone").id);
  await assert.rejects(reader.read());
  await closed;
  assert.equal((await c.ask(token, "/api/session")).status, 401);
  assert.equal((await c.ask(other, "/api/session")).status, 200, "the other phone carries on");
});

test("a phone wakes OpenCode, and is told in words when it can't be", async (t) => {
  const c = await setUp(t), token = await c.join();
  c.T.up = false;
  assert.equal((await c.ask(token, "/api/session")).status, 200);
  assert.equal(c.T.woken, 1);
  const d = await setUp(t, { reach: async () => { throw Object.assign(new Error("Closedhand Code comes with the Closedhand subscription."), { status: 402, said: true }); } });
  const res = await d.ask(await d.join(), "/api/session");
  assert.deepEqual([res.status, (await res.json()).message], [402, "Closedhand Code comes with the Closedhand subscription."]);
});

test("the dashboard's own requests are left alone, and a removed phone never counts as a guessed password", async (t) => {
  const c = await setUp(t), token = await c.join();
  for (const headers of [{}, { authorization: basic("", "the dashboard password") }, { authorization: basic("opencode", "the dashboard password") }, { authorization: "Bearer " + token }]) {
    assert.equal((await fetch(c.base + "/api/session", { headers })).status, 299);
  }
  const wrong = token.slice(0, -3) + "abc";
  assert.equal((await c.ask(wrong, "/api/session")).status, 401);
  assert.equal(tokenOf({ headers: { authorization: basic("opencode", wrong) } }), wrong);
  c.T.now += 401 * 24 * 3600 * 1000;
  assert.equal((await c.ask(token, "/api/session")).status, 401, "it runs out after 400 days");
  assert.equal(c.asked.length, 0);
});

test("a phone can't connect another phone, however the address is written", async (t) => {
  const c = await setUp(t), token = await c.join();
  const raw = (where) => new Promise((ok) => http.get({ host: "127.0.0.1", port: new URL(c.base).port, path: where, headers: { authorization: basic("opencode", token) } }, (r) => { r.resume(); ok(r.statusCode); }));
  for (const where of ["/api/pair", "/api/pair/", "//api//pair", "/api/%70air", "/api/x/../pair", "/api/x/%2e%2e/pair", "/api/pair?x=1", "http://x/api/pair", "/%zz"]) assert.equal(await raw(where), 403, where);
  assert.equal(c.asked.length, 0);
  assert.equal(await raw("/api/session"), 200);
});

test("a terminal opened with OpenCode's own ticket gets no password from here, and nothing else gets through", async (t) => {
  const c = await setUp(t);
  assert.match((await c.open("/api/pty/pty_1/connect?ticket=t")).first, /101/);
  assert.equal(c.asked[0].headers.authorization, undefined);
  for (const where of ["/chat", "/bridge", "/vnc?token=x", "/api/pty/pty_1/connect", "/api/other?ticket=t"]) assert.match((await c.open(where)).first, /418/, where);
  assert.match((await c.open("/api/pty/pty_1/connect", { Authorization: basic("opencode", "1999999999." + "a".repeat(43)) })).first, /401/);
  c.T.up = false;
  assert.match((await c.open("/api/pty/pty_1/connect?ticket=t")).first, /401/);
  assert.equal(c.T.woken, 0, "a stranger never wakes OpenCode");
});

test("a removed phone gets no more notifications, even when OpenCode was asleep", async (t) => {
  const c = await setUp(t), token = await c.join();
  await c.ask(token, "/api/experimental/push/device/dev-1", { method: "PUT", body: "{}" });
  c.T.up = false; c.asked.length = 0;
  await c.phones.remove(c.phones.list()[0].id);
  assert.equal(c.asked.length, 0);
  c.T.up = true;
  await c.phones.letGo();
  assert.deepEqual(c.asked.map((q) => [q.method, q.url]), [["DELETE", "/api/experimental/push/device/dev-1"]]);
  await c.phones.letGo();
  assert.equal(c.asked.length, 1);
});

test("phones are named by what they are", () => {
  assert.deepEqual(["OpenCode/3 CFNetwork/3826 Darwin/26.1", "OpenCode (iPad; iOS 26)", "okhttp/5.0", "", undefined].map(kindOf), ["iPhone", "iPad", "Android phone", "Phone", "Phone"]);
});

test("pairing starts on the Mac only; a lost phone can be removed from any signed-in browser", () => {
  const server = read("webapp/server.js"), at = (s) => { const i = server.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.match(server, /app\.post\("\/api\/closedhand-code\/phone", codeAction\(async \(\) => \{\n  await codeIncluded\(\);/);
  assert.ok(at('app.delete("/api/closedhand-code/phones/:id"') > at("if (await hasAdminSession(req, res)) return next();"), "behind the sign-in");
  assert.ok(at("codePhones.pass(req, res, next)") < at('app.use(express.static(path.join(__dirname, "public")'), "before anything that answers the same addresses");
  assert.match(server, /try \{ upgrade\(req, socket, head\); \} catch[\s\S]{0,60}\}\);\nfunction upgrade\(req, socket, head\) \{\n  if \(codePhones\.upgrade\(req, socket, head\)\) return;/);
  assert.match(read("webapp/closedhand-code.js"), /const HOST = "127\.0\.0\.1"/);
});

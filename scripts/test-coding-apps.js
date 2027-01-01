// Closedhand Abliterated in a person's own coding apps (webapp/coding-apps.js):
// an address and key made in Settings, OpenAI's shape, over the same private
// connection as Closedhand's own replies. Run against a stand-in LLM and a
// small stand-in for express, so it needs no packages.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY || Buffer.alloc(32, 7).toString("base64");
const { createCodingApps, newKey, opens, MODEL } = require("../webapp/coding-apps");
const REAL = "maker/some-model-v9";

function standInExpress() {
  const routes = [];
  const add = (method, at, whole) => (...steps) => routes.push({ method, at, whole, steps });
  const app = { get: (p, ...s) => add("GET", p, true)(...s), post: (p, ...s) => add("POST", p, true)(...s), use: (p, ...s) => add(null, p, false)(...s) };
  const json = () => async (req, res, next) => { let raw = ""; for await (const d of req) raw += d; req.read = true; try { req.body = JSON.parse(raw); next(); } catch { next(Object.assign(new Error("bad json"), { status: 400 })); } };
  const server = http.createServer((req, res) => {
    res.set = (k, v) => { res.setHeader(k, v); return res; };
    res.status = (s) => { res.statusCode = s; return res; };
    res.json = (o) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); return res; };
    const steps = routes.filter((r) => (!r.method || r.method === req.method) && (r.whole ? req.url === r.at : req.url.startsWith(r.at))).flatMap((r) => r.steps);
    const run = (i, err) => {
      const step = steps[i];
      if (!step) return res.status(500).json({ error: "fell through" });
      if ((step.length === 4) !== !!err) return run(i + 1, err);
      const next = (e) => run(i + 1, e);
      Promise.resolve(err ? step(err, req, res, next) : step(req, res, next)).catch((e) => { res.destroy(); throw e; });
    };
    run(0);
  });
  return { app, json, server };
}
// complete: the stand-in LLM, called with (conn, body, options).
async function closedhand(t, complete, { plan = { name: "plus", fair_use_renews_at: "2027-01-04T00:00:00Z" }, times = {} } = {}) {
  const { key, kept } = newKey(), used = [], calls = [];
  const settings = { coding_apps: kept, included_api_key: "sk-invented-key-for-a-test", included_ai: { models: { provider: "near", chat: REAL }, plan } };
  const { app, json, server } = standInExpress();
  createCodingApps({ settings: async () => settings, record: (u) => { used.push(u); }, times: { first: 60, silence: 60, here: 1000, again: 1, ...times },
    complete: async (conn, body, o) => { calls.push({ conn, body, signal: o.signal }); return complete(calls.length, body, o); } }).mount(app, json);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  const post = (body, { auth = "Bearer " + key, signal } = {}) => fetch(base + "/chat/completions", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body), signal });
  return { base, key, settings, used, calls, post };
}
const says = (delta, finish_reason = null) => ({ id: "x", model: REAL, choices: [{ index: 0, delta, finish_reason }] });
const USAGE = { id: "x", model: REAL, choices: [], usage: { prompt_tokens: 900, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 700 } } };
const ok = { ok: true, status: 200, json: async () => ({}) };
const ASK = { model: MODEL, stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "Add a test" }] };
const pieces = (text) => text.split("\n\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));
const wordsOf = (all) => all.flatMap((p) => p.choices || []).map((c) => c.delta.content || "").join("");
const never = (o) => new Promise((_, no) => o.signal.addEventListener("abort", () => no(o.signal.reason), { once: true }));

test("only the key made in Settings opens it, and only its hash is kept", async (t) => {
  const c = await closedhand(t, async () => ok);
  assert.doesNotMatch(JSON.stringify(c.settings.coding_apps), new RegExp(c.key));
  for (const auth of ["", "Bearer wrong", "Basic " + c.key, "Bearer " + c.key.slice(0, -1)]) {
    const r = await c.post(ASK, { auth });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error.code, "invalid_api_key");
  }
  assert.equal(c.calls.length, 0);
  assert.equal(opens({}, c.key), false, "no key made, none opens it");
  assert.equal(opens({ coding_apps: { hash: "" } }, ""), false);
  const list = await (await fetch(c.base + "/models", { headers: { authorization: "Bearer " + c.key } })).json();
  assert.deepEqual(list.data.map((m) => m.id), [MODEL]);
  assert.equal((await fetch(c.base + "/anything", { headers: { authorization: "Bearer " + c.key } })).status, 404);
});

test("a plan that ended is said, and nothing is sent", async (t) => {
  const c = await closedhand(t, async () => ok, { plan: { name: "ended", was: "plus" } });
  const r = await c.post(ASK);
  assert.equal(r.status, 402);
  assert.match((await r.json()).error.message, /comes with the Closedhand subscription/);
  assert.equal(c.calls.length, 0);
});

test("words go as they are written; a tool call waits until the reply is signed for", async (t) => {
  let sign, sent;
  const signed = new Promise((r) => { sign = r; }), written = new Promise((r) => { sent = r; });
  const c = await closedhand(t, async (n, body, { onChunk }) => {
    onChunk(says({ role: "assistant", reasoning_content: "Look first." })); onChunk(says({ content: "Reading it." }));
    onChunk(says({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: "{\"a\"" } }] }));
    onChunk(says({ tool_calls: [{ index: 0, function: { arguments: ":1}" } }] })); onChunk(says({}, "tool_calls")); onChunk(USAGE);
    sent(); await signed; return ok;
  }, { times: { first: 5000, silence: 5000 } });
  const r = await c.post({ ...ASK, tools: [{ type: "function", function: { name: "read" } }], user: "someone", metadata: { a: 1 } });
  await written;
  const reader = r.body.getReader(), decoder = new TextDecoder();
  let text = "";
  while (!text.includes("Reading it.")) text += decoder.decode((await reader.read()).value, { stream: true });
  assert.doesNotMatch(text, /tool_calls|call_1/, "not acted on before it is signed for");
  sign();
  for (;;) { const { done, value } = await reader.read(); if (done) break; text += decoder.decode(value, { stream: true }); }
  const all = pieces(text), args = all.flatMap((p) => p.choices).flatMap((x) => x.delta.tool_calls || []).map((x) => x.function.arguments).join("");
  assert.equal(args, "{\"a\":1}");
  assert.equal(all.flatMap((p) => p.choices).filter((x) => x.finish_reason).map((x) => x.finish_reason).join(), "tool_calls");
  assert.equal(all.at(-1).usage.prompt_tokens, 900);
  assert.match(text, /data: \[DONE\]\n\n$/);
  assert.doesNotMatch(text, new RegExp(REAL), "the model behind it is never named");
  assert.equal(c.calls[0].body.model, REAL);
  assert.equal(c.calls[0].body.user, undefined, "only what the LLM needs goes on");
  assert.equal(c.calls[0].body.metadata, undefined);
  assert.equal(c.used.length, 1);
});

test("an LLM that goes silent is asked again, before its first word or part way", async (t) => {
  const c = await closedhand(t, async (n, body, o) => {
    if (n === 1) return never(o);
    if (n === 2) { o.onChunk(says({ content: "I will" })); return never(o); }
    o.onChunk(says({ content: "Done." })); o.onChunk(says({}, "stop")); return ok;
  });
  const text = await (await c.post(ASK)).text();
  assert.equal(c.calls.length, 3);
  assert.equal(wordsOf(pieces(text)), "I will\n\nDone.");
  assert.match(text, /\[DONE\]/);
  assert.equal(c.calls[0].signal.aborted, true, "the silent one is stopped");
});

test("one still writing is never taken for silent", async (t) => {
  const c = await closedhand(t, async (n, body, { onChunk }) => {
    for (let i = 0; i < 6; i++) { onChunk(says({ tool_calls: [{ index: 0, function: { arguments: "x" } }] })); await new Promise((r) => setTimeout(r, 25)); }
    onChunk(says({}, "tool_calls")); return ok;
  }, { times: { here: 30 } });
  const text = await (await c.post(ASK)).text();
  assert.equal(c.calls.length, 1);
  assert.match(text, /^: working$/m, "the app hears that it is still going");
});

test("a reply that isn't signed for is stopped, its tool calls never passed on", async (t) => {
  const unsigned = Object.assign(new Error("not used"), { status: 502, code: "near_unsigned" });
  const c = await closedhand(t, async (n, body, { onChunk }) => { onChunk(says({ content: "Now " })); onChunk(says({ tool_calls: [{ index: 0, id: "call_9", function: { name: "bash", arguments: "{}" } }] })); throw unsigned; });
  const text = await (await c.post(ASK)).text();
  assert.equal(c.calls.length, 1);
  assert.doesNotMatch(text, /call_9|\[DONE\]/);
  assert.match(text, /could not be checked/);
});

test("refusals: tried again when they pass, said plainly when they don't", async (t) => {
  const no = (status, message) => ({ ok: false, status, json: async () => ({ error: { message } }) });
  const busy = await closedhand(t, async (n, body, { onChunk }) => { if (n < 3) return no(429, "slow down"); onChunk(says({ content: "Hi" })); onChunk(says({}, "stop")); return ok; });
  assert.equal((await busy.post(ASK)).status, 200);
  assert.equal(busy.calls.length, 3);
  for (const [status, theirs, code, words] of [
    [402, "insufficient credits at SomeCloud", "fair_use", /fair use of Closedhand Abliterated is used up\. It renews on 4 January\./],
    [400, "maximum context length is 262144 tokens", "context_length_exceeded", /maximum context length/],
    [500, "SomeCloud worker crashed", null, /isn't answering just now/],
  ]) {
    const c = await closedhand(t, async () => no(status, theirs)), r = await c.post(ASK), { error } = await r.json();
    assert.equal(error.code, code); assert.match(error.message, words);
    assert.doesNotMatch(error.message, /SomeCloud/);
    assert.equal(c.calls.length, status === 500 ? 4 : 1);
  }
});

test("the whole reply at once, for an app that asks for it that way", async (t) => {
  const c = await closedhand(t, async (n, body, { onChunk }) => {
    if (n === 1) { onChunk(says({ content: "half" })); throw new Error("the line dropped"); }
    onChunk(says({ content: "Read" })); onChunk(says({ content: "ing" }));
    onChunk(says({ tool_calls: [{ index: 0, id: "a", function: { name: "read", arguments: "{" } }, { index: 1, id: "b", function: { name: "ls", arguments: "{}" } }] }));
    onChunk(says({ tool_calls: [{ index: 0, function: { arguments: "}" } }] })); onChunk(says({}, "tool_calls")); onChunk(USAGE); return ok;
  });
  const { choices: [one], usage, model } = await (await c.post({ ...ASK, stream: false })).json();
  assert.equal(one.message.content, "Reading");
  assert.deepEqual(one.message.tool_calls.map((x) => [x.id, x.function.name, x.function.arguments]), [["a", "read", "{}"], ["b", "ls", "{}"]]);
  assert.equal(one.finish_reason, "tool_calls");
  assert.equal(usage.total_tokens, 940);
  assert.equal(model, MODEL);
});

test("a coding app that hangs up stops the LLM", async (t) => {
  let stopped;
  const was = new Promise((r) => { stopped = r; }), away = new AbortController();
  const c = await closedhand(t, async (n, body, o) => { o.onChunk(says({ content: "One" })); o.signal.addEventListener("abort", stopped); return never(o); }, { times: { first: 5000, silence: 5000 } });
  const r = await c.post(ASK, { signal: away.signal });
  await r.body.getReader().read();
  away.abort();
  await was;
  assert.equal(c.calls.length, 1, "and it isn't asked again");
});

test("a request that can't be read is said", async (t) => {
  const c = await closedhand(t, async () => ok);
  assert.equal((await c.post("{not json")).status, 400);
  assert.equal((await c.post({ model: MODEL })).status, 400);
});

test("it is answered before the browser's guards, and Settings shows it only with the plan", () => {
  const server = read("webapp/server.js"), page = read("webapp/views/dashboard.html"), ui = read("webapp/public/coding-apps.js");
  const at = server.indexOf('require("./coding-apps").createCodingApps(');
  assert.ok(at > 0 && at < server.indexOf('const smallJson = express.json({ limit: "1mb" });'), "its own body limit, after its key");
  assert.ok(at < server.indexOf("if (await hasAdminSession(req, res)) return next();"));
  assert.ok(server.indexOf('app.post("/api/coding-apps/key"') > server.indexOf("if (await hasAdminSession(req, res)) return next();"), "making a key wants a sign-in");
  assert.match(page, /id="coding-block" hidden/);
  assert.match(page, /codingApps\.load\(theirs\)/);
  assert.match(ui, /small_model: 'closedhand\/' \+ state\.model/, "OpenCode's small jobs stay private too");
});

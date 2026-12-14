// An LLM provider that never answers is asked once more; one still writing
// when the time runs out is not. Twice in a hundred runs a call got nothing
// back for three minutes and the turn ended with "I couldn't get an answer in
// time", everything it had done so far thrown away. The transport tells the
// two apart (nothing at all arrived, against words arriving), and the chat
// asks again only for the first.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const wire = require("../lib/model-wire");

const open = new Set();
const times = {}, closed = {};
const server = http.createServer((req, res) => {
  open.add(res);
  req.on("data", () => {});
  req.on("end", () => {
    if (req.url.startsWith("/never")) return;                      // accepts the request, says nothing
    // Silent the first time it is asked, answering the second: one request
    // hung on NEAR while the same one asked again took 7 s.
    const asked = req.url.match(/^\/(first-hangs|first-late)-(\w+)/);
    if (asked) {
      const n = (times[asked[2]] = (times[asked[2]] || 0) + 1);
      closed[asked[2]] = closed[asked[2]] || [];
      res.on("close", () => { if (!res.writableEnded) closed[asked[2]].push(n); });
      const answer = (words) => { res.writeHead(200, { "Content-Type": "text/event-stream" }); res.write(`data: {"choices":[{"delta":{"content":"${words}"},"finish_reason":"stop"}]}\n\n`); res.end("data: [DONE]\n\n"); };
      if (asked[1] === "first-hangs") return n === 1 ? undefined : answer("from the second");
      return n === 1 ? setTimeout(() => answer("from the first"), 250) : undefined;
    }
    if (req.url.startsWith("/headers")) return res.writeHead(200, { "Content-Type": "application/json" }), res.flushHeaders();
    res.writeHead(200, { "Content-Type": "text/event-stream" });   // starts writing, then goes quiet
    res.write('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n');
  });
});
let base;
const ready = new Promise((r) => server.listen(0, "127.0.0.1", () => { base = "http://127.0.0.1:" + server.address().port; r(); }));
test.after(() => { for (const res of open) res.destroy(); server.close(); });
const conn = (kind) => ({ backend: "custom", provider: "stand-in", baseUrl: base + "/" + kind, apiKey: "k" });
const params = { model: "m", max_tokens: 50, messages: [{ role: "user", content: "Hello" }] };
const failure = (promise) => promise.then(() => assert.fail("it should not have answered"), (e) => e);

test("nothing at all by the limit is a stall, whether the reply was to be written out or sent whole", async () => {
  await ready;
  const writtenOut = await failure(wire.request(conn("never"), params, { onText() {}, limitMs: 150 }));
  assert.equal(writtenOut.stalled, true);
  assert.equal(writtenOut.code, "MODEL_STALLED");
  assert.match(writtenOut.message, /timeout/, "and reads as running out of time if asking again fails too");
  const whole = await failure(wire.request(conn("never"), params, { limitMs: 150 }));
  assert.equal(whole.stalled, true);
});

test("a reply that had started is not a stall: its words were arriving when the time ran out", async () => {
  await ready;
  const heard = [];
  const cut = await failure(wire.request(conn("writes"), params, { onText: (t) => heard.push(t), limitMs: 200 }));
  assert.notEqual(cut.stalled, true);
  assert.deepEqual(heard, ["Hel"]);
  const whole = await failure(wire.request(conn("headers"), params, { limitMs: 200 }));
  assert.notEqual(whole.stalled, true, "a whole reply counts from the provider's first line of response");
});

test("a reply written out with nothing at all past the first-sign limit is a stall, told then, whoever set the limit", async () => {
  await ready;
  // Of 448 short replies over a month the longest first piece took 63 s; one
  // call once sat silent its whole three minutes and a task lost them.
  assert.match(fs.readFileSync(path.join(__dirname, "..", "lib", "model-wire.js"), "utf8"), /const FIRST_SIGN_MS = 90 \* 1000;/);
  const at = Date.now();
  const silent = await failure(wire.request(conn("never"), params, { onText() {}, firstSignMs: 100, signal: AbortSignal.timeout(5000) }));
  assert.equal(silent.stalled, true, "a task's own limit is still minutes away");
  assert.ok(Date.now() - at < 2000, "told at the first-sign limit, not the caller's");
  const started = await failure(wire.request(conn("writes"), params, { onText() {}, firstSignMs: 100, limitMs: 400 }));
  assert.notEqual(started.stalled, true, "a first piece came: it is writing, never a stall");
  const thinking = await failure(wire.request(conn("never"), { ...params, effort: "strong" }, { onText() {}, firstSignMs: 100, signal: AbortSignal.timeout(400) }));
  assert.notEqual(thinking.stalled, true, "thinking hard, silence is not judged before the limit");
});

test("a caller's own signal is never a stall", async () => {
  await ready;
  const stopped = await failure(wire.request(conn("never"), params, { signal: AbortSignal.timeout(100) }));
  assert.notEqual(stopped.stalled, true);
});

test("the chat asks once more when the LLM never answered, and only then", () => {
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib", "engine.js"), "utf8");
  assert.match(engine, /if \(llmErrFirst\?\.stalled\) \{[\s\S]{0,200}response = await timing\.time\("model again", withinLimit\(\)\); llmErr = null;/);
  assert.match(engine, /const ranOut = llmErr && \/timeout\|timed out\/i\.test/, "a reply that ran out of time while being written is still not sent again");
  assert.match(engine, /190_000/, "the chat waits a little past the transport's limit, so the transport's account arrives");
});

test("a reply with no sign of an answer is asked for again alongside, and the first to answer is the one used", async () => {
  await ready;
  assert.match(fs.readFileSync(path.join(__dirname, "..", "lib", "model-wire.js"), "utf8"), /const SECOND_ASK_MS = 25 \* 1000;/);
  const heard = [];
  const got = await wire.request(conn("first-hangs-a"), params, { onText: (t) => heard.push(t), secondAskMs: 100, limitMs: 3000 });
  assert.equal(wire.responseText(got), "from the second");
  assert.deepEqual(heard, ["from the second"]);
  assert.equal(times.a, 2);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(closed.a, [1], "the silent one is stopped");

  // The first answers after the second went out: the first is used, the second stopped.
  const late = [];
  const first = await wire.request(conn("first-late-b"), params, { onText: (t) => late.push(t), secondAskMs: 100, limitMs: 3000 });
  assert.equal(wire.responseText(first), "from the first");
  assert.deepEqual(late, ["from the first"]);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(closed.b, [2]);

  // Not asked twice: a reply sent whole, or one thought over hard, has no first sign to wait for.
  await failure(wire.request(conn("first-hangs-c"), params, { secondAskMs: 100, limitMs: 400 }));
  assert.equal(times.c, 1);
  await failure(wire.request(conn("first-hangs-d"), { ...params, effort: "strong" }, { onText() {}, secondAskMs: 100, limitMs: 400 }));
  assert.equal(times.d, 1);
  // Both silent: a stall, as one alone was.
  const both = await failure(wire.request(conn("never"), params, { onText() {}, secondAskMs: 100, limitMs: 400 }));
  assert.equal(both.stalled, true);
});

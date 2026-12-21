// Every LLM request gets the model's whole room to answer in (lib/model-wire.js
// room). A job that set a small limit was cut off and asked again from the
// start, paying for its whole reply twice; one Closedhand did that 87 times
// over two logs. A provider refusing the room teaches the wire a lower one.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const wire = require("../lib/model-wire");
const conn = (extra = {}) => ({ backend: "openai", provider: "custom", baseUrl: "https://llm.example/v1", apiKey: "k", ...extra });
const ask = (model, extra = {}) => ({ model, max_tokens: 30, messages: [{ role: "user", content: "Name this chat." }], ...extra });

function provider(answer) {
  const sent = [];
  global.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    sent.push(body.max_tokens ?? body.max_completion_tokens ?? body.generationConfig?.maxOutputTokens);
    const refused = answer(body);
    if (refused) return Response.json({ error: { message: refused.message } }, { status: refused.status });
    return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Trip plans" } }] });
  };
  return sent;
}
const quiet = (fn) => async () => {
  const real = global.fetch, warn = console.warn;
  console.warn = () => {};
  try { await fn(); } finally { global.fetch = real; console.warn = warn; }
};

test("a small limit asked for still gets the whole room", quiet(async () => {
  const sent = provider(() => null);
  await wire.request(conn(), ask("room-a"));
  assert.deepEqual(sent, [65536]);
}));

test("the model's listed limit, and a window's space, bound it", quiet(async () => {
  const sent = provider(() => null);
  await wire.request(conn({ capabilities: { maxOutput: 16384 } }), ask("room-b"));
  await wire.request(conn({ capabilities: { contextWindow: 8192 } }), ask("room-c"));
  assert.equal(sent[0], 16384);
  assert.ok(sent[1] > 7000 && sent[1] < 8192, `a small window leaves the request its space (${sent[1]})`);
}));

test("a check whose limit is the point keeps it", quiet(async () => {
  const sent = provider(() => null);
  await wire.request(conn(), ask("room-d", { max_tokens: 2000, keepLimit: true }));
  assert.deepEqual(sent, [2000]);
}));

test("a refusal names the limit, which is asked with and kept", quiet(async () => {
  const sent = provider((body) => body.max_tokens > 16384 && { status: 400, message: "max_tokens is too large: 65536. This model supports at most 16384 completion tokens, whereas you provided 65536." });
  await wire.request(conn(), ask("room-e"));
  await wire.request(conn(), ask("room-e"));
  assert.deepEqual(sent, [65536, 16384, 16384]);
}));

test("Anthropic's refusal is a limit, not a full window", quiet(async () => {
  const sent = provider((body) => body.max_tokens > 64000 && { status: 400, message: "max_tokens: 65536 > 64000, which is the maximum allowed number of output tokens for claude-example" });
  await wire.request(conn(), ask("room-f"));
  assert.deepEqual(sent, [65536, 64000]);
}));

test("a window too small for the room is learned", quiet(async () => {
  const sent = provider((body) => body.max_tokens + 64 > 32768 && { status: 400, message: "This model's maximum context length is 32768 tokens. However, you requested 65600 tokens (64 in the messages, 65536 in the completion)." });
  await wire.request(conn(), ask("room-g"));
  assert.equal(sent.length, 2);
  assert.ok(sent[1] < 32768 && sent[1] > 30000, String(sent[1]));
}));

test("what the balance covers is asked with; too little stays the refusal it is", quiet(async () => {
  let sent = provider((body) => body.max_tokens > 5000 && { status: 402, message: "This request requires more credits, or fewer max_tokens. You requested up to 65536 tokens, but can only afford 5000." });
  await wire.request(conn(), ask("room-h"));
  assert.deepEqual(sent, [65536, 5000]);
  sent = provider(() => ({ status: 402, message: "This request requires more credits, or fewer max_tokens. You requested up to 65536 tokens, but can only afford 200." }));
  await assert.rejects(wire.request(conn(), ask("room-i")), (e) => e.status === 402);
  assert.deepEqual(sent, [65536]);
}));

test("a limit a minute that counts the whole room gets a smaller one, now and after", quiet(async () => {
  // Groq and OpenAI count the room asked for, not what is written.
  const tpm = (status) => (body) => body.max_tokens + 40 > 12000 && { status, message: `Request too large for model \`example\` on tokens per minute (TPM): Limit 12000, Requested ${body.max_tokens + 40}, please reduce your message size and try again.` };
  for (const [id, status] of [["room-m1", 413], ["room-m2", 429]]) {
    const sent = provider(tpm(status));
    await wire.request(conn(), ask(id));
    await wire.request(conn(), ask(id, { max_tokens: 8192 }));
    assert.deepEqual(sent, [65536, 4096, 8192]);
  }
}));

test("a minute already used up is a wait, as before", quiet(async () => {
  const used = () => ({ status: 429, message: "Rate limit reached on tokens per minute (TPM): Limit 12000, Used 11900, Requested 65576. Please try again in 40s." });
  const sent = provider(used);
  await assert.rejects(wire.request(conn(), ask("room-n")), (e) => e.status === 429);
  await assert.rejects(wire.request(conn(), ask("room-n")), (e) => e.status === 429);
  assert.deepEqual(sent, [65536, 4096], "asked once each time, the second with less");
  const plain = provider(() => ({ status: 429, message: "Rate limit reached on tokens per minute (TPM): Limit 12000, Used 11900, Requested 300." }));
  await assert.rejects(wire.request(conn(), ask("room-o")), (e) => e.status === 429);
  assert.deepEqual(plain, [65536], "a provider that counts only the request keeps the room");
}));

test("an unrelated refusal is not retried", quiet(async () => {
  const sent = provider(() => ({ status: 400, message: "Unknown parameter: tools[0].strict" }));
  await assert.rejects(wire.request(conn(), ask("room-j")));
  assert.deepEqual(sent, [65536]);
}));

test("no limit is doubled and asked again anywhere", () => {
  const fs = require("node:fs"), path = require("node:path");
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.doesNotMatch(read("lib/task-model.js") + read("lib/engine.js"), /moreRoom|ROOM_CEILING/);
  assert.equal(read("lib/model-wire.js"), read("webapp/model-wire.js"), "the wire is the same in both services");
  assert.equal(read("lib/model-policy.js"), read("webapp/model-policy.js"));
});

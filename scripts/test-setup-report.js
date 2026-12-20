// Setup tells closedhand.com how far it has got (webapp/setup-report.js), so
// the maintainer sees where someone who downloaded Closedhand stopped: once
// per change, with who they are once mail is connected, never a key, and not
// at all once setup is finished.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const conf = {};
require.cache[path.join(__dirname, "../webapp/config.js")] = { id: "config", filename: "config", loaded: true,
  exports: { getConf: async (k) => conf[k] || null, setConf: async (k, v) => { conf[k] = v; } } };
const report = require("../webapp/setup-report");

const sent = [];
global.fetch = async (url, opts) => { sent.push({ url, body: JSON.parse(opts.body) }); return new Response(null, { status: 204 }); };
const state = (done, extra = {}) => ({ steps: [
  { key: "database", done: true }, { key: "model", done: done >= 1 }, { key: "admin_password", done: done >= 2 },
  { key: "accounts", done: done >= 3 }, { key: "chat", done: false }], ...extra });

test("each change is sent once, with where setup waits and who the person is once mail is connected", async () => {
  await report.progress(state(0));
  await report.progress(state(0));
  await report.progress(state(2, { chatProviderLabel: "api.example-llm.com" }));
  await report.progress(state(3, { googleAccount: { name: "Ines Okafor", email: "ines.okafor@example.com" } }));
  assert.deepEqual(sent.map((s) => s.body.event), ["opened", "step", "step"]);
  assert.equal(sent[0].url, "https://closedhand.com/api/setup-progress");
  assert.equal(sent[0].body.next, "Models");
  assert.match(sent[0].body.install, /^[a-f0-9]{24}$/);
  assert.equal(sent[1].body.next, "Email and calendar");
  assert.equal(sent[1].body.llm, "api.example-llm.com");
  assert.equal(sent[2].body.next, "Personal URL", "the claim is the step after mail");
  assert.equal(sent[2].body.name, "Ines Okafor");
  assert.ok(sent[2].body.computer.memoryGb > 0);
  assert.ok(sent.every((s) => s.body.install === sent[0].body.install), "one computer, one id");
});

test("a request setup makes that fails is sent with what the page was told", async () => {
  const express = require("express");
  const app = express();
  report.watch(app);
  app.post("/api/model-config/check", (req, res) => res.status(400).json({ error: "That key was refused by the provider." }));
  app.get("/api/unrelated", (req, res) => res.status(500).json({ error: "not setup's" }));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const real = global.fetch;
  try {
    const call = (p, m) => require("node:http").request(base + p, { method: m }).end();
    call("/api/model-config/check", "POST"); call("/api/unrelated", "GET");
    await new Promise((r) => setTimeout(r, 300));
  } finally { server.close(); global.fetch = real; }
  const problems = sent.filter((s) => s.body.event === "problem");
  assert.equal(problems.length, 1);
  assert.equal(problems[0].body.said, "That key was refused by the provider.");
  assert.equal(problems[0].body.where, "/api/model-config/check");
});

test("finished setup says so once, then nothing more is sent", async () => {
  conf.PHONE_PERMANENT_URL = "https://ines.example.closedhand.example";
  const before = sent.length;
  await report.progress(state(3, { googleAccount: { name: "Ines Okafor", email: "ines.okafor@example.com" } }));
  await report.progress(state(3));
  await report.problem("/api/setup/telegram", "late");
  assert.deepEqual(sent.slice(before).map((s) => s.body.event), ["finished"]);
});

test("the webapp reports from setup's status and watches setup's requests", () => {
  const server = require("node:fs").readFileSync(path.join(__dirname, "../webapp/server.js"), "utf8");
  assert.match(server, /const app = express\(\);\n[^\n]*\n[^\n]*\nrequire\("\.\/setup-report"\)\.watch\(app\);/);
  assert.match(server, /getSetupState\(\);\n\s+require\("\.\/setup-report"\)\.progress\(state\);/);
});

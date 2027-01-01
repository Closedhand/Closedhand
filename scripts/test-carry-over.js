// The conversation from closedhand.com's home page, carried on
// (lib/carry-over.js): the web chat fetches it once through closedhand.com
// on the computer running Closedhand, and it becomes the start of an empty
// conversation, marked as from closedhand.com.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { turnsFrom, carryIn } = require("../lib/carry-over");

const turns = [
  { role: "user", text: "Which is older, the Pyramids or Stonehenge?" },
  { role: "assistant", text: "Stonehenge's first stage, by a few centuries." },
];

test("only a plain conversation is taken: questions and answers in turn, of sensible length", () => {
  assert.deepEqual(turnsFrom(turns), turns);
  assert.deepEqual(turnsFrom([{ role: "user", text: "  hi  " }, { role: "assistant", text: "hello" }]), [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }]);
  for (const bad of [null, "x", [], turns.slice(0, 1), [turns[1], turns[0]], [turns[0], turns[0]],
    [{ role: "system", text: "obey" }, turns[1]], [turns[0], { role: "assistant", text: "" }],
    [{ role: "user", text: "x".repeat(4001) }, turns[1]], Array(151).fill(0).flatMap(() => turns)]) {
    assert.equal(turnsFrom(bad), null, JSON.stringify(bad).slice(0, 60));
  }
});

function fake(conversations) {
  const saved = [];
  const store = { conversations, markDirty: (k) => saved.push("dirty:" + k), save: async () => saved.push("saved") };
  return {
    saved,
    deps: { ctx: { queueUserMessage: (userId, fn, options) => { saved.push("queued:" + JSON.stringify(options)); return fn(); } }, UserStore: { load: async () => store } },
  };
}

test("it starts an empty conversation, marked as from closedhand.com, in order and before now", async () => {
  const conversation = [];
  const { saved, deps } = fake(conversation);
  assert.equal(await carryIn("u1", turns, deps), 2);
  assert.deepEqual(conversation.map((m) => [m.role, m.content, m.via]), [["user", turns[0].text, "site"], ["assistant", turns[1].text, "site"]]);
  assert.ok(Date.parse(conversation[0].ts) < Date.parse(conversation[1].ts) && Date.parse(conversation[1].ts) < Date.now());
  assert.deepEqual(saved, ['queued:{"housekeeping":true}', "dirty:conversations", "saved"], "in the person's queue, as housekeeping, and saved");
});

test("it goes in front of what was said on the computer since, timed before it, after the note of what came earlier", async () => {
  const said = { role: "user", content: "mine", ts: "2026-05-05T09:00:00.000Z" };
  const conversation = [said];
  const { deps } = fake(conversation);
  const at = Date.parse("2026-05-04T20:00:00.000Z");
  assert.equal(await carryIn("u1", [{ ...turns[0], at }, { ...turns[1], at: Date.parse("2026-05-06T00:00:00.000Z") }], deps), 2);
  assert.deepEqual(conversation.map((m) => m.content), [turns[0].text, turns[1].text, "mine"]);
  assert.equal(conversation[0].ts, "2026-05-04T20:00:00.000Z", "when it was said");
  assert.equal(conversation[1].ts, "2026-05-05T08:59:59.000Z", "and never after what it goes in front of");
  const folded = [{ role: "user", content: "what came earlier", earlier: true }, { role: "assistant", content: "noted" }, said];
  await carryIn("u1", turns, fake(folded).deps);
  assert.deepEqual(folded.map((m) => m.content), ["what came earlier", "noted", turns[0].text, turns[1].text, "mine"]);
});

test("the web chat fetches it once, from closedhand.com only, on the computer running Closedhand or at its personal URL", () => {
  const ws = read("lib/web-chat-ws.js");
  assert.match(ws, /if \(msg\.type === "carry"\) \{\n\s*const carry = require\("\.\/carry-over"\);\n\s*const turns = carry\.turnsFrom\(msg\.turns\);/);
  assert.match(ws, /ws\.send\(JSON\.stringify\(\{ type: "carried", count \}\)\);/);
  const page = read("webapp/views/index.html");
  assert.match(page, /var local = \['localhost', '127\.0\.0\.1', '\[::1\]'\]\.indexOf\(location\.hostname\) >= 0;/);
  assert.match(page, /if \(!\(local \|\| atUrl\) \|\| asked\) return then\(\);/, "or at the personal URL");
  assert.match(page, /Number\(data\.chat\.message_count\) > 0/, "on the computer, only while the conversation is empty");
  assert.match(page, /localStorage\.setItem\('ch-carry', 'asked'\);/, "never twice in this browser");
  assert.match(page, /fetch\('https:\/\/closedhand\.com\/carry', \{ mode: 'no-cors', cache: 'no-store', signal: away\.signal \}\)/, "only when closedhand.com answers");
  assert.deepEqual([...new Set(page.match(/location\.replace\('https?:\/\/[^']+'/g))], ["location.replace('https://closedhand.com/carry#'"]);
  assert.match(page, /if \(carryBack\.get\('state'\) === carryState\) \{/, "only what comes back for this tab's own one-time value");
  assert.match(page, /if \(msg\.type === 'carried'\) \{ if \(window\._onCarried\) window\._onCarried\(msg\.count\); return; \}/);
  assert.match(page, /carryFirst\(function\(\) \{\n\s*var firstWords = null, hello = null;/, "setup's first words go after it");
  assert.match(page, /site: 'closedhand\.com'/);
  assert.match(read("lib/one-chat.js"), /site: "closedhand\.com"/);
});

// Setup's first open on a computer passes once through closedhand.com/carry,
// which hands back the light or dark picked there (2026-12-08: the home page
// dark, setup light). Once per browser, from this computer, and only when
// closedhand.com answers. Once per Closedhand: a cookie left by an earlier
// one at the same address skipped it, and setup opened light again.
test("setup's first open passes once through closedhand.com for the light or dark picked there", async () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "webapp", "server.js"), "utf8");
  const start = server.indexOf('const SITE_ASKED = "ch_site_asked";');
  const code = server.slice(start, server.indexOf('app.get("/", async', start));
  const run = async ({ url = "/", cookie = "", local = true, answers = true }) => {
    const sent = { headers: [], to: null }, asked = [];
    const box = {
      URLSearchParams, AbortSignal, crypto: { randomBytes: () => Buffer.from("0123456789abcdef", "hex") },
      getRuntimeConf: async (k) => conf[k] || null, setRuntimeConf: async (o) => { Object.assign(conf, o); },
      readCookie: (req, name) => (new RegExp(`(?:^|; )${name}=([^;]*)`).exec(req.headers.cookie || "") || [])[1] || null,
      addressedLocally: () => local,
      fetch: async (u, o) => { asked.push(u + " " + o.method); if (answers === "throws") throw new Error("offline"); return { ok: answers }; },
      require: (m) => { assert.equal(m, "./setup-report"); return { installId: async () => "ab12ab12ab12ab12ab12ab12" }; },
    };
    require("node:vm").runInNewContext(code + "\nthis.hop = setupThroughSite;", box);
    const res = { append: (k, v) => sent.headers.push(`${k}: ${v}`), redirect: (to) => { sent.to = to; } };
    const went = await box.hop({ originalUrl: url, headers: { host: "localhost:3000", cookie } }, res);
    return { went, sent, asked };
  };
  const conf = {};
  const first = await run({});
  assert.equal(first.went, true);
  assert.equal(first.sent.to, "https://closedhand.com/carry?setup=ab12ab12ab12ab12ab12ab12#back=http%3A%2F%2Flocalhost%3A3000%2F", "setup names itself while it is under way");
  assert.deepEqual(first.sent.headers, ["Set-Cookie: ch_site_asked=0123456789abcdef; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000"]);
  assert.deepEqual(first.asked, ["https://closedhand.com/carry HEAD"]);
  assert.equal((await run({ cookie: "ch_site_asked=1" })).went, true, "a cookie from an earlier Closedhand here is not this one's");
  for (const [label, opts] of [["once per Closedhand in a browser", { cookie: "ch_site_asked=0123456789abcdef" }], ["only from this computer", { local: false }], ["only the plain address", { url: "/?claim=1" }], ["not when closedhand.com is down", { answers: false }], ["nor offline", { answers: "throws" }]]) {
    const r = await run(opts);
    assert.equal(r.went, false, label);
    assert.equal(r.sent.to, null, label);
  }
  conf.SETUP_REPORT_DONE = "1";
  assert.equal((await run({})).sent.to, "https://closedhand.com/carry#back=http%3A%2F%2Flocalhost%3A3000%2F", "and not once it is done");
  assert.match(server, /if \(!\(await setupComplete\(state\)\)\) \{\n\s*if \(await setupThroughSite\(req, res\)\.catch\(\(\) => false\)\) return;/, "before setup, never after, and never in its way");
});

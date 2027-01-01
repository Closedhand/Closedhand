// A move is a move, not a copy (webapp/move-clear.js): once the new
// Closedhand answers at its address, the computer it left keeps nothing of
// it, and until then it keeps everything.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const clear = require("../webapp/move-clear");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const answer = (body, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });

test("only the new Closedhand, running, counts as moved", async () => {
  const state = { state: "moved", to: "https://webapp-production-1.up.railway.app", url: "https://bright-fern-21.closedhand.ai" };
  assert.equal(await clear.newOneRuns(state, answer({ status: "ok", service: "closedhand-webapp" })), true);
  assert.equal(await clear.newOneRuns(state, answer({ status: "ok", service: "closedhand-webapp", move: "moved" })), false, "a moved one answering is not the new one");
  assert.equal(await clear.newOneRuns(state, answer({ error: "offline" }, 503)), false);
  assert.equal(await clear.newOneRuns(state, async () => ({ ok: true, status: 200, json: async () => { throw new Error("html"); } })), false, "an offline page is not it");
  assert.equal(await clear.newOneRuns(state, async () => { throw new Error("ECONNREFUSED"); }), false);
  assert.equal(await clear.newOneRuns({ state: "moved", to: "another computer" }, answer({ status: "ok" })), false, "nowhere to ask, nothing cleared");
  let asked = null;
  await clear.newOneRuns(state, async (url) => { asked = url; return { ok: true, json: async () => ({ status: "ok" }) }; });
  assert.equal(asked, "https://bright-fern-21.closedhand.ai/health", "asked where people reach it");
});

test("clearing empties every table but the record of updates, every file but the marker, the sandbox computer and the bot's folder", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ch-move-clear-"));
  fs.writeFileSync(path.join(dir, ".closedhand-move.json"), "{}");
  fs.mkdirSync(path.join(dir, "attachments", "u1"), { recursive: true });
  fs.writeFileSync(path.join(dir, "attachments", "u1", "scan.pdf"), "x");
  fs.mkdirSync(path.join(dir, "wa-linked-session"));
  fs.writeFileSync(path.join(dir, "wa-linked-session", "creds.json"), "x");
  const queries = [];
  const pool = { query: async (sql) => { queries.push(sql); return /pg_class/.test(sql) ? { rows: [{ name: "conversations" }, { name: "schema_migrations" }, { name: "we\"ird" }] } : { rows: [] }; } };
  let sandboxCode = null, botCleared = false;
  const done = await clear.clearAll({ pool, storageDir: dir, markerName: ".closedhand-move.json",
    clearSandbox: async (code) => { sandboxCode = code; }, clearBot: async () => { botCleared = true; } });
  assert.equal(queries[1], 'TRUNCATE public."conversations", public."we""ird" CASCADE');
  assert.deepEqual(fs.readdirSync(dir), [".closedhand-move.json"]);
  assert.match(sandboxCode, /pkill -f -9 chrom/, "its browser stops writing to the profile first");
  assert.match(sandboxCode, /find \/workspace -mindepth 1 -maxdepth 1 -exec rm -rf \{\} \+/, "the workspace itself stays, its contents go");
  assert.equal(botCleared, true);
  assert.deepEqual(done, { tables: 2, files: 2, sandbox: true, bot: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("nothing is cleared until the new one answers; then once, and the marker says so", async () => {
  const state = { state: "moved", to: "https://w.up.railway.app", url: "https://bright-fern-21.closedhand.ai", at: "2026-10-28T10:21:00Z" };
  let up = false, truncated = 0, written = null;
  const deps = {
    fetch: async () => up ? { ok: true, json: async () => ({ status: "ok" }) } : { ok: false, json: async () => ({}) },
    pool: { query: async (sql) => { if (/^TRUNCATE/.test(sql)) truncated++; return { rows: [{ name: "facts" }] }; } },
    storageDir: null, markerName: ".closedhand-move.json",
    marker: { write: (s) => { written = s; } },
    retryMs: 5,
  };
  const run = clear.whenMoved(state, deps);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(truncated, 0, "the new one not answering: everything stays");
  up = true;
  await new Promise((r) => setTimeout(r, 30));
  run.stop();
  assert.equal(truncated, 1);
  assert.equal(written.state, "moved");
  assert.equal(written.url, state.url);
  assert.match(written.cleared, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(clear.whenMoved({ ...state, cleared: written.cleared }, deps), null, "cleared once, never again");
  assert.equal(clear.whenMoved({ state: "moving" }, deps), null, "a move under way clears nothing");
});

test("the moved page says nothing is left once it is, and what to do about Railway's bill", () => {
  assert.equal(clear.leftWords({}, false), "Everything it kept on this computer is cleared as soon as it runs there.");
  assert.equal(clear.leftWords({ cleared: "2026-10-28T12:00:00Z" }, false), "Nothing of it is left on this computer.");
  assert.equal(clear.leftWords({ cleared: "2026-10-28T12:00:00Z" }, true), "Nothing of it is left on Railway. Delete the project there so Railway stops charging you.");
  assert.match(clear.leftWords({}, true), /Then delete the project on Railway so it stops charging you\.$/);
  const server = read("webapp/moved-server.js");
  assert.match(server, /: require\("\.\/move-clear"\)\.leftWords\(state, railway\)\);/);
  assert.doesNotMatch(server, /until you remove it|still on this computer/);
  assert.match(server, /if \(process\.env\.DATABASE_URL\) require\("\.\/move-clear"\)\.whenMoved\(state, clearDeps\(state\)\);/);
  const idle = read("lib/move-idle.js");
  assert.match(idle, /app\.post\("\/internal\/move-clear", \(req, res\) => \{\n\s*if \(!verifyToken\(req\.get\("x-closedhand-token"\)\)\) return res\.status\(401\)/, "only the dashboard may ask");
  assert.match(idle, /const state = \(marker\.read\(\) \|\| \{\}\)\.state;\n\s*if \(state !== "moved" && state !== "leaving"\) return res\.status\(409\)/, "and only once moved, or while the account is deleted");
});

// One Closedhand runs for an account. Set up afresh on another computer with
// the same account, the personal URL goes there; closedhand.com tells the
// computer it left, which stops as a moved one does and says where Closedhand
// runs now, keeping what it had: nothing came across, so nothing is cleared.
test("a Closedhand replaced by one set up afresh elsewhere stops, says where it runs now, and clears nothing by itself", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ch-replaced-"));
  const was = process.env.STORAGE_DIR;
  process.env.STORAGE_DIR = dir;
  try {
    const marker = require("../webapp/move-marker");
    marker.write({ state: "replaced", url: "https://amber-fox-42.closedhand.ai", at: "2026-11-13T18:00:00Z" });
    assert.equal(marker.read().state, "replaced", "read, so the bot starts nothing and the dashboard only says where");
    assert.equal(clear.whenMoved(marker.read(), {}), null, "nothing came across, so nothing is cleared by itself");
    // The page alone: the server's own packages aren't installed where the
    // checks run, and serving isn't what is tested here.
    const Module = require("node:module"), real = Module._load;
    Module._load = function (request, ...rest) { return request === "express" ? () => ({}) : real.call(this, request, ...rest); };
    let page;
    try { page = require("../webapp/moved-server").page(marker.read(), { req: { headers: {} }, vary() { return this; } }); } finally { Module._load = real; }
    assert.match(page, /<h1>Closedhand runs on another computer now<\/h1>/);
    assert.match(page, /Your personal URL, <a href="https:\/\/amber-fox-42\.closedhand\.ai">amber-fox-42\.closedhand\.ai<\/a>, opens it there, so it stopped running here\./);
    assert.match(page, /What it kept on this computer stays here, unused\./);
    assert.doesNotMatch(page, /<button|<form/, "nothing on this open page deletes anything");
  } finally {
    if (was === undefined) delete process.env.STORAGE_DIR; else process.env.STORAGE_DIR = was;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.match(read("index.js"), /if \(require\("\.\/lib\/move-marker"\)\.read\(\)\) return require\("\.\/lib\/move-idle"\)\.start\(\);/);
  assert.match(read("webapp/server.js"), /if \(\["moved", "replaced"\]\.includes\(\(require\("\.\/move-marker"\)\.read\(\) \|\| \{\}\)\.state\)\) return require\("\.\/moved-server"\)\.serve\(\);/);
  assert.match(read("webapp/server.js"), /moveMarker\.write\(\{ state: "replaced", url, at: new Date\(\)\.toISOString\(\) \}\);\n\s*await restartBot\(\)/, "the bot stops first");
  assert.match(read("lib/move-idle.js"), /marker\.STATES\.includes\(sent\.state\)/);
  assert.ok(require("../lib/move-marker").STATES.includes("replaced"));
  const registration = read("webapp/phone-registration.js");
  assert.match(registration, /if \(data\.state === 'replaced'\) \{\n\s*await forget\(\);\n\s*if \(validAddress\(data\.url\) && replacedHook\) await replacedHook\(data\.url\);/);
});

// Deleting the account: the bot sits still while the rows go, as for a move,
// and starts afresh once they have gone (webapp/account-wipe.js whileBotStill).
// Anything it ran meanwhile would write for an account whose rows are going.
test("while an account is deleted the bot sits still, logs linked WhatsApp out first, and starts afresh after", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ch-leaving-"));
  const was = { dir: process.env.STORAGE_DIR, exit: process.exit, log: console.log, error: console.error };
  process.env.STORAGE_DIR = dir;
  const ticket = require("../lib/ws-ticket");
  const realVerify = ticket.verifyToken;
  ticket.verifyToken = (t) => t === "the-dashboard";
  process.exit = () => {};
  const said = [];
  console.log = console.error = (...a) => said.push(a.join(" "));
  // express isn't installed where these tests run: the routes need only its JSON parser's place.
  const Module = require("node:module"), real = Module._load;
  Module._load = function (request, ...rest) { return request === "express" ? Object.assign(() => ({}), { json: () => (req, res, next) => next() }) : real.call(this, request, ...rest); };
  try {
    const marker = require("../webapp/move-marker");
    const { whileBotStill } = require("../webapp/account-wipe");
    // The bot, told by the dashboard as for a move (lib/move-idle.js).
    delete require.cache[require.resolve("../lib/move-idle")];
    const routes = {}, order = [];
    require("../lib/move-idle").registerRestart({ post: (p, ...h) => { routes[p] = h[h.length - 1]; } }, async () => order.push("closed"), async () => order.push("logged out"));
    const restartBot = async () => {
      order.push("restart");
      const r = { status() { return r; }, json() { return r; } };
      await routes["/internal/restart"]({ get: () => "the-dashboard", body: { marker: marker.read() } }, r);
    };
    // A running bot's health says nothing of a move; once it has closed and
    // started again it says the marker's state (lib/move-idle.js start).
    const botMoveState = async () => (order.at(-1) === "closed" ? (marker.read() || {}).state || null : null);

    let still = null;
    const out = await whileBotStill({ marker, restartBot, botMoveState, every: 20 }, async () => { still = { state: marker.read().state, order: [...order] }; return "deleted"; });
    assert.equal(out, "deleted");
    assert.deepEqual(still, { state: "leaving", order: ["restart", "logged out", "closed"] }, "the rows go once the bot has logged linked WhatsApp out and closed");
    assert.equal(marker.read(), null, "then the marker goes");
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(order.slice(3), ["restart", "closed"], "and the bot starts afresh, logging nothing out again");

    // A bot that isn't running writes nothing: the rows go at once, and one
    // that starts meanwhile finds the marker and sits still.
    let seen = null;
    await whileBotStill({ marker, restartBot: async () => { throw new Error("connect ECONNREFUSED"); }, botMoveState: async () => { throw new Error("not asked"); }, every: 20 },
      async () => { seen = marker.read().state; });
    assert.equal(seen, "leaving");
    assert.equal(marker.read(), null);
    // One that never says it has stopped is waited for no longer than the limit: the person asked.
    seen = null;
    await whileBotStill({ marker, restartBot: async () => {}, botMoveState: async () => null, within: 60, every: 20 }, async () => { seen = true; });
    assert.equal(seen, true);
    assert.ok(said.includes("[Account delete] the bot didn't stop in time; deleting anyway"));
    // A delete fails partway: the bot still starts again, and the failure is the route's to say.
    order.length = 0;
    await assert.rejects(whileBotStill({ marker, restartBot, botMoveState, every: 20 }, async () => { throw new Error("could not empty goals"); }), /could not empty goals/);
    assert.equal(marker.read(), null);
    assert.equal(order.filter((o) => o === "restart").length, 2);
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    Module._load = real;
    ticket.verifyToken = realVerify;
    process.exit = was.exit;
    console.log = was.log; console.error = was.error;
    if (was.dir === undefined) delete process.env.STORAGE_DIR; else process.env.STORAGE_DIR = was.dir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(require("../lib/move-marker").STATES.includes("leaving"), "the bot reads it as a reason to start nothing");
  assert.match(read("index.js"), /registerRestart\(ctx\.expressApp, \(\) => closeCleanly\("restart", 1\), \(\) => require\("\.\/lib\/platforms\/whatsapp-linked"\)\.logOut\(\)\);/);
  assert.match(read("lib/platforms/whatsapp-linked.js"), /logOut: stopSocket,/, "logging out, as switching WhatsApp off does");
  // A deletion the dashboard was making when it stopped: the bot starts again.
  assert.match(read("webapp/server.js"), /if \(cutShort === "moving" \|\| cutShort === "leaving"\) \{\n\s*moveMarker\.clear\(\);/);
});

// Deleting the account takes everything Closedhand kept for the person on
// this computer, not only what a row names: the bot's working copies of their
// pictures stayed behind (2026-12-10). Closedhand runs on afresh, so the models
// it downloaded, which are nobody's, and its logs stay.
test("deleting the account empties the storage folder and the bot's, but for the models and logs", async () => {
  const fill = (dir) => {
    for (const [f, body] of [["attachment-copies/att_1.jpg", "x"], ["attachments/u1/scan.pdf", "x"], ["mcp/notes.db", "x"], ["models/embed.bin", "m"], ["logs/bot.log", "l"], ["ended-sessions.json", "{}"]]) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), body);
    }
  };
  const left = [".closedhand-move.json", "logs", "models"];
  // The dashboard's own folder.
  const mine = fs.mkdtempSync(path.join(os.tmpdir(), "ch-delete-"));
  fill(mine);
  fs.writeFileSync(path.join(mine, ".closedhand-move.json"), JSON.stringify({ state: "leaving" }));
  clear.emptyFolder(mine, [".closedhand-move.json", ...clear.KEPT_ON_DELETE]);
  assert.deepEqual(fs.readdirSync(mine).sort(), left);
  assert.equal(fs.readFileSync(path.join(mine, "models", "embed.bin"), "utf8"), "m");
  fs.rmSync(mine, { recursive: true, force: true });

  // The bot's, sitting still while the account goes (lib/move-idle.js).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ch-delete-bot-"));
  const was = { dir: process.env.STORAGE_DIR, log: console.log };
  process.env.STORAGE_DIR = dir;
  const ticket = require("../lib/ws-ticket");
  const realVerify = ticket.verifyToken;
  ticket.verifyToken = (t) => t === "the-dashboard";
  const Module = require("node:module"), real = Module._load;
  Module._load = function (request, ...rest) { return request === "express" ? Object.assign(() => ({}), { json: () => (req, res, next) => next() }) : real.call(this, request, ...rest); };
  console.log = () => {};
  try {
    delete require.cache[require.resolve("../lib/move-idle")];
    const routes = {};
    require("../lib/move-idle").registerRestart({ post: (p, ...h) => { routes[p] = h[h.length - 1]; } });
    const ask = () => new Promise((resolve) => {
      const r = { code: 200, status(c) { r.code = c; return r; }, json(b) { resolve({ code: r.code, body: b }); return r; } };
      routes["/internal/move-clear"]({ get: () => "the-dashboard" }, r);
    });
    fill(dir);
    assert.equal((await ask()).code, 409, "nothing goes while no move or deletion is under way");
    assert.ok(fs.existsSync(path.join(dir, "attachment-copies", "att_1.jpg")));
    require("../lib/move-marker").write({ state: "leaving", at: new Date().toISOString() });
    assert.equal((await ask()).code, 200);
    assert.deepEqual(fs.readdirSync(dir).sort(), left);
    // Moved: nothing of it stays, the models and logs included.
    require("../lib/move-marker").write({ state: "moved", at: new Date().toISOString() });
    assert.equal((await ask()).code, 200);
    assert.deepEqual(fs.readdirSync(dir), [".closedhand-move.json"]);
  } finally {
    Module._load = real;
    ticket.verifyToken = realVerify;
    console.log = was.log;
    if (was.dir === undefined) delete process.env.STORAGE_DIR; else process.env.STORAGE_DIR = was.dir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.match(read("lib/move-idle.js"), /const keep = new Set\(\[marker\.NAME, \.\.\.\(state === "leaving" \? \["models", "logs"\] : \[\]\)\]\);/, "the bot keeps what the dashboard keeps");
  assert.deepEqual(clear.KEPT_ON_DELETE, ["models", "logs"]);
  // In the deletion, while the bot sits still and before the profile goes.
  const route = read("webapp/server.js").slice(read("webapp/server.js").indexOf('app.delete("/api/account"'));
  const body = route.slice(0, route.indexOf("\n});\n"));
  assert.match(body, /removeFolder\(userId\);[\s\S]*if \(process\.env\.STORAGE_DIR\) moveClear\.emptyFolder\(path\.resolve\(process\.env\.STORAGE_DIR\), \[moveMarker\.NAME, \.\.\.moveClear\.KEPT_ON_DELETE\]\);\n\s*await clearBotFolder\(\)\.catch\([\s\S]*from\("profiles"\)\.delete\(\)/);
  assert.ok(body.indexOf("clearBotFolder()") > body.indexOf("wipe.whileBotStill("));
  assert.match(read("webapp/server.js"), /async function clearBotFolder\(\) \{[\s\S]{0,200}\/internal\/move-clear`/);
});

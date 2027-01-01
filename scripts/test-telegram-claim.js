// A Telegram bot is something anyone can find and message, and the first to
// message one nobody had claimed became Closedhand's owner. With the bot's
// name readable from setup's QR code (it had no access check), Disconnect
// leaving the bot polling, and setup calling Telegram done once the token was
// saved, a stranger could take Closedhand over. Now only "/start <secret>",
// sent by the link setup and the dashboard show, claims the bot (lib/access.js),
// the secret works once, messages sent before the bot started are dropped,
// Disconnect stops the bot, and Telegram is done once the person's chat is linked.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const server = read("webapp/server.js");
const SECRET = "Qm9vdGNhbXAtY2xhaW0tMTIz";

// lib/access.js with its database and settings stood in for, while fn runs.
async function withAccess(world, fn) {
  const writes = [];
  const load = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (parent && /lib[\\/]access\.js$/.test(parent.filename)) {
      if (request === "./db") {
        const q = { select: () => q, eq: () => q, limit: async () => (world.dbDown ? { data: null, error: { message: "down" } } : { data: world.bound ? [{ platform_user_id: world.bound }] : [], error: null }) };
        return { supabase: { from: () => q } };
      }
      if (request === "./admin") return { getAdminUserId: () => "admin" };
      if (request === "./config") return { getConf: async (k) => ({ TELEGRAM_CLAIM_SECRET: world.secret, LINE_CLAIM_SECRET: world.line }[k]), setConf: async (p) => { writes.push(p); } };
    }
    return load.call(this, request, parent, ...rest);
  };
  try {
    delete require.cache[require.resolve("../lib/access")];
    return await fn(require("../lib/access"), writes);
  } finally { Module._load = load; delete require.cache[require.resolve("../lib/access")]; }
}

test("only setup's link claims an unclaimed bot, once; strangers are told how, then refused", async () => {
  delete process.env.ALLOWED_TELEGRAM_IDS;
  await withAccess({ secret: SECRET }, async (access, writes) => {
    const first = await access.checkSenderAccess("telegram", "111", "hi");
    assert.deepEqual(first, { allowed: false, refuse: true, unclaimed: true, message: access.UNCLAIMED_MESSAGE }, "the first to message no longer claims it");
    assert.doesNotMatch(access.UNCLAIMED_MESSAGE, /—/);
    assert.equal((await access.checkSenderAccess("telegram", "111", "/start")).allowed, false);
    assert.equal((await access.checkSenderAccess("telegram", "111", "/start hello")).allowed, false, "the old link claims nothing");
    assert.equal((await access.checkSenderAccess("telegram", "111", "/start " + SECRET.slice(0, -1) + "x")).allowed, false);
    assert.deepEqual(await access.checkSenderAccess("telegram", "222", "/start " + SECRET), { allowed: true, claim: true });
    await access.spendClaim("telegram");
    assert.deepEqual(writes, [{ TELEGRAM_CLAIM_SECRET: null }], "the secret is forgotten once used");
    const said = [];
    access.sendRefusal("telegram", "111", first, (t) => said.push(t));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(said, [access.UNCLAIMED_MESSAGE]);
  });
  await withAccess({ secret: undefined }, async (access) => {
    assert.equal((await access.checkSenderAccess("telegram", "222", "/start " + SECRET)).allowed, false, "a spent secret claims nothing");
  });
  await withAccess({ secret: SECRET, bound: "222" }, async (access) => {
    assert.deepEqual(await access.checkSenderAccess("telegram", "222", "anything"), { allowed: true });
    assert.deepEqual(await access.checkSenderAccess("telegram", "333", "/start " + SECRET), { allowed: false, refuse: true }, "a claimed bot can't be claimed again");
  });
  await withAccess({ secret: SECRET, dbDown: true }, async (access) => {
    assert.deepEqual(await access.checkSenderAccess("telegram", "222", "/start " + SECRET), { allowed: false, refuse: false }, "an outage drops the message, saying nothing");
  });
  process.env.ALLOWED_TELEGRAM_IDS = "444";
  try {
    await withAccess({ secret: SECRET }, async (access) => {
      assert.deepEqual(await access.checkSenderAccess("telegram", "444", "hi"), { allowed: true }, "an id in .env needs no link");
      assert.equal((await access.checkSenderAccess("telegram", "222", "/start " + SECRET)).allowed, false, "with a list, only those on it");
    });
  } finally { delete process.env.ALLOWED_TELEGRAM_IDS; }
  const tg = read("lib/platforms/telegram.js");
  assert.match(tg, /await access\.checkSenderAccess\("telegram", telegramUserId, msg\.text\);/);
  assert.match(tg, /const user = await getUserByPlatform\("telegram", telegramUserId\);\n\s*const userId = user\.id;\n\s*if \(verdict\.claim\) await access\.spendClaim\("telegram"\)/, "spent once the chat is linked");
});

test("the link carries a one-time secret until the person's chat is linked, then is plain", async () => {
  const src = ["const newTelegramClaim", "async function telegramLink"].map((s) => {
    const at = server.indexOf(s);
    return server.slice(at, s.startsWith("const") ? server.indexOf("\n", at) + 1 : server.indexOf("\n}\n", at) + 3);
  }).join("\n");
  const conf = { TELEGRAM_BOT_USERNAME: "my_closedhand_bot" };
  let linked = false;
  const q = { select: () => q, eq: () => q, limit: async () => ({ data: linked ? [{ platform_user_id: "222" }] : [], error: null }) };
  const box = { crypto, getAdminUserId: () => "admin", supabase: { from: () => q },
    getRuntimeConf: async (k) => conf[k], setRuntimeConf: async (p) => Object.assign(conf, p) };
  vm.runInNewContext(src + "\nthis.telegramLink = telegramLink;", box);
  const first = await box.telegramLink();
  assert.match(first, /^https:\/\/t\.me\/my_closedhand_bot\?start=[\w-]{24}$/, "a bot saved before gets a secret");
  assert.equal(await box.telegramLink(), first, "the same until it is used");
  linked = true;
  assert.equal(await box.telegramLink(), "https://t.me/my_closedhand_bot");
  conf.TELEGRAM_BOT_USERNAME = "x\" onclick=\"y";
  assert.equal(await box.telegramLink(), null, "only a bot's own name");
  assert.match(server, /await setRuntimeConf\(\{ TELEGRAM_BOT_TOKEN: token, TELEGRAM_BOT_USERNAME: username \|\| null, TELEGRAM_CLAIM_SECRET: newTelegramClaim\(\) \}\);/, "a new token, a new secret");
});

test("setup's code of the bot is for setup only, and the pages hand out the link", () => {
  const qr = server.slice(server.indexOf('app.get("/api/setup/qr"'), server.indexOf("const TELEGRAM_TOKEN_FORM"));
  assert.match(qr, /if \(!\(await requireSetupAccess\(req, res\)\)\) return;\n\s*const target/);
  assert.match(qr, /if \(target === "bot"\) url = await telegramLink\(\);/);
  assert.match(server, /res\.json\(\{ \.\.\.state, botLink: await telegramLink\(\)\.catch\(\(\) => null\), lineLink:/);
  assert.match(server, /if \(platforms\[key\]\.configured && !platforms\[key\]\.connected\) platforms\[key\]\.link = await telegramLink\(\)\.catch\(\(\) => null\);/);
  const setup = read("webapp/views/setup.html");
  assert.match(setup, /\$\("#tg-link"\)\.setAttribute\("href", state\.botLink\);/);
  assert.match(setup, /\$\("#tg-done"\)\.style\.display = state\.telegramLinked \? "inline-block" : "none";/, "Connected once the chat is linked");
  assert.match(setup, /Scan this, then tap Start in Telegram\. From then on your bot answers only you\./);
  assert.doesNotMatch(setup, /first sender|\?start=hello/);
  const dash = read("webapp/views/dashboard.html");
  assert.match(dash, /const tgHref = webUrl\(platform\.link\) \|\| '\/setup#step-chat=telegram';/);
  assert.match(dash, /window\.open\(webUrl\(platform\.link\), '_blank', 'noopener'\);/);
  assert.doesNotMatch(dash, /\?start=hello/);
  assert.match(read("webapp/views/index.html"), /tg\.href = st\.botLink;/);
});

test("Disconnect forgets the bot, and the bot stops; a bot nobody claimed reads nothing sent before it started", () => {
  const off = server.slice(server.indexOf('app.post("/api/disconnect-platform"'), server.indexOf("// --- Pulse settings ---"));
  assert.match(off, /if \(platform === "telegram"\) \{\n\s*await setRuntimeConf\(process\.env\.TELEGRAM_BOT_TOKEN\n\s*\? \{ TELEGRAM_CLAIM_SECRET: newTelegramClaim\(\) \}\n\s*: \{ TELEGRAM_BOT_TOKEN: null, TELEGRAM_BOT_USERNAME: null, TELEGRAM_CLAIM_SECRET: null \}\);/);
  const index = read("index.js");
  const follow = index.slice(index.indexOf("async function followTelegramToken()"), index.indexOf("\n}\n", index.indexOf("async function followTelegramToken()")));
  assert.match(follow, /if \(token === telegramToken\) return;\n\s*if \(ctx\.bot\) \{\n\s*const old = ctx\.bot;\n\s*ctx\.bot = null;\n\s*await old\.stopPolling\(\{ cancel: true \}\)/, "a removed or changed token stops the bot");
  assert.match(follow, /new TelegramBot\(token, \{ polling: \{ autoStart: false \} \}\)/);
  assert.match(follow, /if \(!claimed\) await bot\.deleteWebHook\(\{ drop_pending_updates: true \}\)/);
  assert.ok(follow.indexOf("deleteWebHook") < follow.indexOf("await bot.startPolling();"), "dropped before reading");
  assert.match(index, /const tgWatcher = setInterval\(followTelegram, 5000\);/, "always following, not only until the first token");
});

// Setup's state with the database stood in for.
async function setupStateWith(chatLinks) {
  const query = (table) => {
    const result = table === "chat_links" ? { data: chatLinks, error: null } : table === "profiles" ? { data: { settings: { self_host_config: { TELEGRAM_BOT_TOKEN: "enc:v1:x", TELEGRAM_BOT_USERNAME: "my_closedhand_bot" } } } } : { data: [] };
    const chain = { select: () => chain, eq: () => chain, in: () => chain, limit: () => chain, single: async () => result, maybeSingle: async () => result, then: (ok, bad) => Promise.resolve(result).then(ok, bad) };
    return chain;
  };
  const stubs = {
    "./db": { isDbConfigured: () => true, supabase: { from: query } },
    "./admin": { getAdminUserId: () => "admin" },
    "./google-app": { app: () => null, canReturnTo: () => false },
    "./microsoft-app": { appId: () => null },
  };
  const load = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (parent && parent.filename && parent.filename.endsWith(path.join("webapp", "setup-state.js")) && stubs[request]) return stubs[request];
    return load.call(this, request, parent, ...rest);
  };
  try {
    delete require.cache[require.resolve("../webapp/setup-state")];
    return await require("../webapp/setup-state").getSetupState();
  } finally { Module._load = load; }
}

test("setup counts Telegram done once the person's chat is linked, not when the token is saved", async () => {
  const saved = await setupStateWith([]);
  assert.equal(saved.botUsername, "my_closedhand_bot");
  assert.equal(saved.telegramLinked, false);
  assert.equal(saved.steps.find((s) => s.key === "chat").done, false);
  const linked = await setupStateWith([{ platform: "telegram", platform_user_id: "222" }]);
  assert.equal(linked.telegramLinked, true);
  assert.equal(linked.line.linked, false);
  assert.equal(linked.steps.find((s) => s.key === "chat").done, true);
  const line = await setupStateWith([{ platform: "line", platform_user_id: "U1" }]);
  assert.deepEqual([line.line.linked, line.telegramLinked, line.steps.find((s) => s.key === "chat").done], [true, false, true]);
});

test("LINE's linking message claims it in either language; other words, another code or a code inside a longer one do not", async () => {
  delete process.env.ALLOWED_LINE_IDS;
  await withAccess({ line: "k7qf2-mpx9d" }, async (access) => {
    const claims = async (text) => !!(await access.checkSenderAccess("line", "U1", text)).claim;
    for (const text of ["Hi Closedhand, it's me (k7qf2-mpx9d)", "Closedhand、私です（k7qf2-mpx9d）", "k7qf2-mpx9d"]) assert.equal(await claims(text), true, text);
    for (const text of ["Hi", null, "Hi Closedhand, it's me (k7qf2-mpx9e)", "ak7qf2-mpx9d", "k7qf2-mpx9d-1", "/start k7qf2"]) assert.equal(await claims(text), false, String(text));
    assert.equal(await (await access.checkSenderAccess("telegram", "1", "/start k7qf2-mpx9d")).allowed, false, "each app its own");
  });
  await withAccess({}, async (access) => assert.equal((await access.checkSenderAccess("line", "U1", "k7qf2-mpx9d")).allowed, false, "a spent code claims nothing"));
});

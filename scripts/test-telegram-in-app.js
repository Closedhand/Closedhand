// Pages Closedhand sends on Telegram open inside Telegram, signed in there by
// Telegram's proof of who opened them: only a fresh proof for the Telegram
// account linked to this Closedhand, only for Closedhand's own pages, and only
// as a session in Telegram's browser.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const server = read("webapp/server.js");
const fn = (name) => { const s = server.indexOf(`function ${name}`); return server.slice(s, server.indexOf("\n}\n", s) + 2); };

const TOKEN = "123456:AAtest-token-for-the-mini-app-0000000";
function proof(user, authDate, token = TOKEN) {
  const params = new URLSearchParams({ auth_date: String(authDate), query_id: "q1", user: JSON.stringify(user) });
  const check = [...params.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  params.set("hash", crypto.createHmac("sha256", secret).update(check).digest("hex"));
  return params.toString();
}

test("a proof counts only when Telegram signed it with this bot's key, recently", () => {
  const box = { crypto, Buffer, Date, URLSearchParams, JSON, Number, parseInt, console: { error() {} }, TELEGRAM_TOKEN_FORM: /^\d+:[A-Za-z0-9_-]{30,}$/ };
  vm.runInNewContext(fn("validateTelegramInitData") + "\nthis.f = validateTelegramInitData;", box);
  const now = Math.floor(Date.now() / 1000);
  assert.equal(box.f(proof({ id: 42 }, now), TOKEN, 3600).id, 42);
  assert.equal(box.f(proof({ id: 42 }, now), "999:AAanother-bots-token-000000000000000", 3600), null, "another bot's key");
  const short = "123456:short-token";
  assert.equal(box.f(proof({ id: 42 }, now, short), short, 3600), null, "a token too short to sign safely");
  assert.equal(box.f(proof({ id: 42 }, now - 7200), TOKEN, 3600), null, "older than an hour");
  assert.equal(box.f(proof({ id: 42 }, now).replace(/hash=[0-9a-f]{4}/, "hash=0000"), TOKEN, 3600), null, "altered");
  assert.equal(box.f(proof({ id: 42 }, now), null, 3600), null, "no key, no proof");
  assert.match(fn("validateTelegramInitData"), /crypto\.timingSafeEqual\(given, expected\)/);
  assert.match(server, /return TELEGRAM_BOT_TOKEN \|\| \(await getRuntimeConf\("TELEGRAM_BOT_TOKEN"\)\) \|\| null;/, "the key the setup page saved");
});

test("only Closedhand's own pages open this way, never another site", () => {
  const box = {};
  vm.runInNewContext(fn("telegramTarget") + "\nthis.f = telegramTarget;", box);
  assert.equal(box.f("/page/4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07"), "/page/4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07");
  assert.equal(box.f("/dashboard#tasks"), "/dashboard#tasks");
  assert.equal(box.f(`/draft/${"4d2c8e1a-0000-4000-8000-00000000c0de"}`), "/draft/4d2c8e1a-0000-4000-8000-00000000c0de", "a draft's review page");
  for (const bad of ["//evil.example/x", "https://evil.example", "/page/../../x", "/api/agents", "/canvas/abc123", "javascript:alert(1)", ""]) {
    assert.equal(box.f(bad), "/", bad);
  }
});

test("the session needs a fresh proof from the linked account, lasts 12 hours, and lives in Telegram's browser", () => {
  const route = server.slice(server.indexOf('app.post("/api/telegram/session"'), server.indexOf("// --- The gate: everything registered below needs the session"));
  assert.match(route, /const initData = String\(\(req\.body \|\| \{\}\)\.initData \|\| ""\);/);
  assert.match(route, /validateTelegramInitData\(initData, await telegramBotToken\(\), TELEGRAM_PROOF_MAX_AGE_SEC\)/);
  assert.match(route, /if \(_usedTelegramProofs\.has\(proofId\)\) return res\.status\(403\)/, "a proof signs in once");
  assert.match(route, /\.eq\("platform", "telegram"\)\.eq\("platform_user_id", String\(tgUser\.id\)\)/);
  assert.match(route, /link\[0\]\.user_id !== getAdminUserId\(\)/, "only the account linked to this Closedhand");
  assert.match(route, /await startAdminSession\(req, res, \{ kind: "telegram", lastsSec: TELEGRAM_SESSION_SEC \}\);/);
  assert.match(server, /const TELEGRAM_SESSION_SEC = 12 \* 60 \* 60;\nconst TELEGRAM_PROOF_MAX_AGE_SEC = 60 \* 60;/);
  assert.ok(server.indexOf('app.post("/api/telegram/session"') < server.indexOf("// --- The gate: everything registered below needs the session"), "reachable before a session exists");
  const page = server.slice(server.indexOf('app.get("/tg/open"'), server.indexOf('app.post("/api/telegram/session"'));
  assert.match(page, /body: JSON\.stringify\(\{ initData: proof \}\)/, "the proof travels in a request body, never in a link");
  assert.match(page, /if \(!proof\) \{ location\.replace\(to\); return; \}/, "outside Telegram it is just the normal login");
});

function loadInApp(base, titles = {}) {
  const load = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (parent && /telegram-in-app\.js$/.test(parent.filename)) {
      if (request === "./config") return { dashboardBase: async () => base };
      if (request === "../user-store") {
        const query = { select: () => query, in: async (col, ids) => ({ data: ids.filter((id) => titles[id]).map((id) => ({ id, title: titles[id] })), error: null }) };
        return { supabase: { from: () => query } };
      }
    }
    return load.call(this, request, parent, ...rest);
  };
  try { delete require.cache[require.resolve("../lib/telegram-in-app")]; return require("../lib/telegram-in-app"); }
  finally { Module._load = load; }
}

function fakeBot(sent) {
  return {
    sendMessage: async (chat, text, options) => { sent.push({ text, options }); return { message_id: sent.length }; },
    editMessageText: async (text, options) => { sent.push({ text, options, edit: true }); return true; },
    sendPhoto: async () => {},
  };
}

const BASE = "https://sam.closedhand.ai";
const LISBON = "4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07";
const ROVERS = "9d3e6b1a-2c4f-4a7e-8b5d-0f1c2e3a4b5c";
const open = (path) => `${BASE}/tg/open?to=${encodeURIComponent(path)}`;

// A draft's card (lib/draft-review.js): its link gives way to Review, opened
// signed in inside Telegram, and Send, which Closedhand answers itself.
test("a draft's card shows Review and Send in place of its link", async () => {
  const { telegramInApp } = loadInApp(BASE);
  const { splitTelegram } = require("../lib/follow-on");
  const sent = [];
  const bot = splitTelegram(telegramInApp(fakeBot(sent)));
  await bot.sendMessage(7, `Drafted, unsent, in your Gmail.\n\n[[next]]\n\n**Rye order**\n**To:** Sam Fixture <sam@fixturetennis.example>\n**From:** Robin <robin@sampleloaf.example>\n\nReview it here, or say send:\n${BASE}/draft/${LISBON}`);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].text, "<b>Rye order</b>\n<b>To:</b> Sam Fixture &lt;sam@fixturetennis.example&gt;\n<b>From:</b> Robin &lt;robin@sampleloaf.example&gt;");
  assert.deepEqual(sent[1].options.reply_markup.inline_keyboard, [[{ text: "Review", web_app: { url: open(`/draft/${LISBON}`) } }, { text: "Send", callback_data: `draft-send:${LISBON}` }]]);
  assert.equal(sent[0].options.reply_markup, undefined, "the reply itself has none");
});

test("a draft's card is noted by the message it went as, sent or edited in, so its buttons can go", async () => {
  const review = require("../lib/draft-review"), real = review.noteTelegram, noted = [];
  review.noteTelegram = async (...a) => { noted.push(a); };
  try {
    const { telegramInApp } = loadInApp(BASE);
    const bot = telegramInApp(fakeBot([]));
    const card = `**Rye order**\n\nReview it here, or say send:\n${BASE}/draft/${LISBON}`;
    await bot.sendMessage(7, "Morning.");
    await bot.sendMessage(7, card);
    await bot.editMessageText(card, { chat_id: 7, message_id: 31 });
    assert.deepEqual(noted, [[LISBON, 7, 2], [LISBON, 7, 31]]);
  } finally { review.noteTelegram = real; }
});

test("a page link becomes an Open page button, and in-app buttons go through the sign-in", async () => {
  const { telegramInApp } = loadInApp(BASE);
  const { splitTelegram } = require("../lib/follow-on");
  const sent = [];
  const bot = splitTelegram(telegramInApp(fakeBot(sent)));
  await bot.sendMessage(7, `Three good ones below.\n[[next]]\nThe full list is on the page.\n\nOpen the page: ${BASE}/page/${LISBON}`);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].options.reply_markup, undefined, "no button on the part without the link");
  assert.equal(sent[1].text, "The full list is on the page.");
  assert.deepEqual(sent[1].options.reply_markup.inline_keyboard[0][0], { text: "Open page", web_app: { url: open(`/page/${LISBON}`) } });

  await bot.sendMessage(7, "Flights", { reply_markup: { inline_keyboard: [[{ text: "View flights", web_app: { url: `${BASE}/dashboard#tasks` } }]] } });
  assert.equal(sent.at(-1).options.reply_markup.inline_keyboard[0][0].web_app.url, open("/dashboard#tasks"));
  await bot.sendMessage(7, "Elsewhere", { reply_markup: { inline_keyboard: [[{ text: "Site", web_app: { url: "https://example.com/x" } }]] } });
  assert.equal(sent.at(-1).options.reply_markup.inline_keyboard[0][0].web_app.url, "https://example.com/x", "other sites are left alone");
  assert.equal((read("index.js").match(/splitTelegram\(require\("\.\/lib\/telegram-in-app"\)\.telegramInApp\(new TelegramBot\(/g) || []).length, 1, "the one place the bot is made, parts split before buttons are added");
});

test("links written for the web chat open in Telegram, as buttons named after each page", async () => {
  const { telegramInApp } = loadInApp(BASE, { [LISBON]: "Lisbon move, Wednesday 7 October", [ROVERS]: "Harbour Rovers and the cup" });
  const sent = [];
  const bot = telegramInApp(fakeBot(sent));
  await bot.sendMessage(7, `Two to pick from:\n\n**Lisbon move document** (flight, airport transfer): /page/${LISBON}\n\n**Harbour Rovers cup chances**: /page/${ROVERS}\n\nWhich one were you after?`);
  const { text, options } = sent[0];
  assert.equal(text, "Two to pick from:\n\n<b>Lisbon move document</b> (flight, airport transfer)\n\n<b>Harbour Rovers cup chances</b>\n\nWhich one were you after?");
  assert.equal(options.parse_mode, "HTML");
  assert.deepEqual(options.reply_markup.inline_keyboard, [
    [{ text: "Lisbon move, Wednesday 7 October", web_app: { url: open(`/page/${LISBON}`) } }],
    [{ text: "Harbour Rovers and the cup", web_app: { url: open(`/page/${ROVERS}`) } }],
  ]);

  await bot.sendMessage(7, `Here you go: [Harbour Rovers' cup chances](/page/${ROVERS})`);
  assert.equal(sent.at(-1).text, "Here you go: Harbour Rovers' cup chances");
  assert.equal(sent.at(-1).options.reply_markup.inline_keyboard[0][0].text, "Harbour Rovers' cup chances", "the model's own words for it");

  await bot.sendMessage(7, `Your routine is saved. It's on your dashboard: ${BASE}/dashboard#tasks`);
  assert.equal(sent.at(-1).text, "Your routine is saved. It's on your dashboard");
  assert.deepEqual(sent.at(-1).options.reply_markup.inline_keyboard[0][0], { text: "Open dashboard", web_app: { url: open("/dashboard#tasks") } });

  await bot.editMessageText(`Done: /page/${LISBON}`, { chat_id: 7, message_id: 3 });
  assert.equal(sent.at(-1).edit, true);
  assert.equal(sent.at(-1).options.reply_markup.inline_keyboard[0][0].text, "Lisbon move, Wednesday 7 October", "a reply edited into place gets it too");
});

test("Markdown shows as Telegram formatting, and plain text when Telegram refuses it", async () => {
  const { telegramInApp, telegramHtml } = loadInApp(BASE);
  assert.equal(telegramHtml("## Odds\n**10/1** for *top four*, 5*3 < 20 & [source](https://example.com/a_b?x=1&y=2) `a<b`"),
    '<b>Odds</b>\n<b>10/1</b> for <i>top four</i>, 5*3 &lt; 20 &amp; <a href="https://example.com/a_b?x=1&amp;y=2">source</a> <code>a&lt;b</code>');
  assert.equal(telegramHtml("* one\n* two"), "* one\n* two", "list markers are not italics");
  const sent = [];
  const bot = telegramInApp({
    sendMessage: async (chat, text, options) => {
      if (options?.parse_mode) throw new Error("ETELEGRAM: 400 Bad Request: can't parse entities: Unsupported start tag");
      sent.push({ text, options }); return { message_id: 1 };
    },
  });
  await bot.sendMessage(7, "**Bold** words");
  assert.deepEqual(sent, [{ text: "**Bold** words", options: {} }]);
});

test("with no personal URL, the page link says how to reach pages from a phone", async () => {
  const { pageButtons } = loadInApp(null);
  const shaped = await pageButtons(null, `Open the page: /page/${LISBON}`);
  assert.deepEqual(shaped.buttons, []);
  assert.match(shaped.text, /claim your personal URL in My Account on the dashboard/);
});

test("WhatsApp gets the full personal URL for every Closedhand page", () => {
  const { absolutePageLinks } = require("../lib/page-links");
  assert.equal(absolutePageLinks(`See /page/${LISBON} and [the dashboard](/dashboard#agents), not https://example.com/page/${LISBON}`, BASE),
    `See ${BASE}/page/${LISBON} and [the dashboard](${BASE}/dashboard#agents), not https://example.com/page/${LISBON}`);
  assert.match(read("lib/platforms/whatsapp-linked.js"), /formatWhatsApp\(require\("\.\.\/page-links"\)\.absolutePageLinks\(await require\("\.\.\/tidy-links"\)\.tidyLinks\(await inTheirLanguage\(asked\.message\)\), base\)\)/);
});

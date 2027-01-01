// Closedhand on LINE, against a pretend LINE that keeps LINE's own rules:
// what arrives (lib/platforms/line.js), what goes back, the public address it
// comes in at (webapp/line-door.js) and setting it up. The LLM, the database
// and LINE are stood in for. Invented people and accounts.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const Module = require("node:module");
const { AsyncLocalStorage } = require("node:async_hooks");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "line-"));
process.env.STORAGE_DIR = dir;
process.env.WS_AUTH_SECRET = "s".repeat(40);
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
const HOME = "https://hana-example.closedhand.ai", ID = "1234567890", SECRET = "ab".repeat(16);
const conf = {};
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

// --- The pretend LINE
const line = { tokens: new Set(), log: [], used: 0, limit: 200, content: {}, hook: { endpoint: null, active: false }, bad: false, n: 0 };
const answer = (status, body, headers = {}) => ({ ok: status < 400, status, headers: new Map(Object.entries(headers)), json: async () => body, arrayBuffer: async () => body });
globalThis.fetch = async (url, o = {}) => {
  const u = new URL(url), body = o.body && /json/.test(o.headers?.["Content-Type"]) ? JSON.parse(o.body) : null;
  if (u.pathname === "/oauth2/v3/token") return line.bad ? answer(400, { error: "invalid_client" }) : answer(200, { access_token: "pass", expires_in: 900 });
  assert.equal(o.headers.Authorization, "Bearer pass");
  const at = `${o.method} ${u.pathname}`;
  if (at === "GET /v2/bot/info") return answer(200, { basicId: "@123hana", displayName: "Hana's Closedhand" });
  if (at === "PUT /v2/bot/channel/webhook/endpoint") { line.hook.endpoint = body.endpoint; return answer(200, {}); }
  if (at === "GET /v2/bot/channel/webhook/endpoint") return line.hook.endpoint ? answer(200, line.hook) : answer(404, { message: "not found" });
  if (at === "GET /v2/bot/message/quota") return answer(200, { type: "limited", value: line.limit });
  if (at === "GET /v2/bot/message/quota/consumption") return answer(200, { totalUsage: line.used });
  if (at === "POST /v2/bot/chat/loading/start") return answer(202, {});
  if (at.startsWith("GET /v2/bot/profile/")) return answer(200, { displayName: "Hana" });
  if (u.hostname === "api-data.line.me") { const c = line.content[u.pathname.split("/")[4]]; return c ? answer(200, c.bytes, { "content-type": c.type, "content-length": String(c.size || c.bytes.length) }) : answer(404, {}); }
  const sent = () => { for (const m of body.messages) { assert.ok(!m.text || m.text.length <= 5000); for (const q of m.quickReply?.items || []) assert.ok(q.action.label.length <= 20, q.action.label); }
    line.log.push(...body.messages); return answer(200, { sentMessages: body.messages.map(() => ({ id: `out${++line.n}` })) }); };
  if (at === "POST /v2/bot/message/reply") { if (!line.tokens.delete(body.replyToken)) return answer(400, { message: "Invalid reply token" }); return sent(); }
  if (at === "POST /v2/bot/message/push") { line.used++; return sent(); }
  throw new Error(`the pretend LINE knows no ${at}`);
};

// --- Closedhand, as far as this needs it
const turns = new AsyncLocalStorage(), shared = { pendingLocationRequests: {}, activeUserStore: {} };
const ctx = new Proxy(shared, { get: (t, k) => (turns.getStore() && k in turns.getStore() ? turns.getStore()[k] : t[k]), set: (t, k, v) => { (turns.getStore() || t)[k] = v; return true; } });
const asked = [], refused = [];
let facts = { _onboarded: "1" }, llm = async () => "Hello.", verdict = { allowed: true }, bound = null, binds = true;
const handler = { queue: null };
ctx.queueUserMessage = async (userId, fn, shape) => { handler.queue = shape; return turns.run({ activeUserId: userId, store: { facts } }, fn); };
const run = async (userId, text, file, chatId, opts) => { asked.push({ text, file, chatId, sentAt: opts.sentAt }); return llm(text, opts, file); };
const stubs = {
  "../context": ctx, "./context": ctx,
  "../../user-store": { UserStore: { load: async () => ({}) }, getUserByPlatform: async (platform, id) => { assert.equal(platform, "line"); if (binds) bound = id; return { id: `user-of-${id}` }; } },
  "../storage": { saveStore() {}, swapToCloudStore() {}, cleanupUserContext() {} },
  "../conversation": { getConversation: () => [] },
  "../engine": { queuedAsk: run, ask: (u, t, f, c, deep, opts) => run(u, t, f, c, opts) },
  "../files": { buildFileData: async (buffer, fileName, mimeType) => ({ fileName, mimeType, isImage: /^image/.test(mimeType), base64: "x", mediaType: mimeType, ext: fileName.split(".").pop() }), together: (f) => { const ok = f.filter(Boolean); return ok.length > 1 ? { isMultiImage: true, images: ok } : ok[0] || null; } },
  "../voice": { transcribeAudio: async (b) => `heard ${b.length}` },
  "../onboarding": { handleOnboardingMessage: async (u, c, text, o) => { asked.push({ onboarding: text, name: o.platformName, here: o.here }); }, hereTooLine: (app) => `Here on ${app} too.` },
  "../in-their-language": { inTheirLanguage: async (t) => t },
  "../config": { getConf: async (k) => conf[k], getConfStrict: async (k) => conf[k], setConf: async (p) => { Object.assign(conf, p); }, dashboardBase: async () => (conf.none ? null : HOME) },
  "../access": { checkSenderAccess: async () => verdict, spendClaim: async (p) => { asked.push({ spent: p }); }, sendRefusal: (p, id, v, send) => { refused.push(send(v.message)); }, boundSender: async () => bound },
  "../workspace-cache": { maybeRefreshOnSessionStart() {} },
  "../one-chat": { linkedApps: async () => ["line"] },
  "../open-questions": { waitingIn: () => null, of: () => [] },
  "../location": { placeOf: async (lat, lng) => ({ name: "1 Sample Street", lat, lng }), keepPosition: (p) => p, positionShared: (p) => `[shared ${p.name}]` },
  "../upload-types": { acceptChatFile: () => true },
  "../draft-review": { telegramCard: (t) => (/\/draft\//.test(t) ? { id: "d", text: t, buttons: [[{ text: "Review", web_app: { url: `${HOME}/draft/d` } }, { text: "Send", callback_data: "draft-send:11111111-1111-4111-8111-111111111111" }]] } : null),
    sendAsShown: async (u, id) => { asked.push({ draft: id, by: u }); return { state: "gone" }; }, notSent: (s) => `Not sent: ${s}` },
  sharp: Object.assign((b) => { const s = { metadata: async () => ({ format: "png" }), toBuffer: async () => Buffer.from("small") }; for (const k of ["rotate", "flatten", "resize", "jpeg"]) s[k] = () => s; return s; }, {}),
};
stubs["./config"] = stubs["../config"];
const load = Module._load;
Module._load = function (request, parent, ...rest) {
  if (parent && /[\\/]lib[\\/](platforms[\\/]line|line-\w+)\.js$/.test(parent.filename) && stubs[request]) return stubs[request];
  return load.call(this, request, parent, ...rest);
};
Object.assign(conf, { LINE_CHANNEL_ID: ID, LINE_CHANNEL_SECRET: SECRET });
const { received, connect, asking, itsMe, openOutside, sendMessage, sendFile } = require("../lib/platforms/line");

let events = 0;
const event = (message, more = {}) => { const replyToken = `t${++events}`; line.tokens.add(replyToken);
  return { type: "message", mode: "active", webhookEventId: `e${events}`, timestamp: 1800000000000 + events, source: { type: "user", userId: "U1" }, replyToken, message: { id: `in${events}`, ...message }, ...more }; };
const tap = (data) => { const { message, ...e } = event({}); return { ...e, type: "postback", postback: { data } }; };
const say = (text, more) => event({ type: "text", text, ...more });
const after = () => ({ sent: line.log.splice(0), asked: asked.splice(0) });
const words = (sent) => sent.map((m) => m.text || m.type);

test("a message is answered for free, in plain words, with its links opening where the person is signed in", async () => {
  llm = async () => `**Friday** is free. See [your trip](${HOME}/page/abc?x=1#day-2) or [the museum](https://museum.example/open).`;
  await received(say("When am I free?"));
  const { sent, asked: a } = after();
  assert.equal(a[0].text, "When am I free?");
  assert.equal(a[0].chatId, "U1");
  assert.ok(a[0].sentAt > 1800000000000);
  assert.deepEqual(words(sent), [`Friday is free. See your trip: ${HOME}/page/abc?x=1&openExternalBrowser=1#day-2 or the museum: https://museum.example/open.`]);
  assert.equal(line.used, 0);
  assert.equal(openOutside(`Open ${HOME}.`, HOME), `Open ${HOME}/?openExternalBrowser=1.`);
  assert.equal(openOutside(`${HOME}.evil.example/x`, HOME), `${HOME}.evil.example/x`, "another site's address is left alone");
});

test("the same event twice, a group, another service's chat and LINE's empty check are not messages", async () => {
  llm = async () => "Once.";
  const e = say("hi");
  await received(e); await received(e);
  await received(say("hi", {}, {})).then(() => {});
  assert.equal(after().sent.length, 2, "one each for two different messages");
  await received({ ...say("hi"), source: { type: "group", groupId: "G", userId: "U1" } });
  await received({ ...say("hi"), mode: "standby" });
  await received({ ...say("hi"), type: "follow" });
  assert.deepEqual(after(), { sent: [], asked: [] });
});

test("only the person setup's link claimed it for is answered", async () => {
  verdict = { allowed: false, refuse: true, message: "Private." };
  await received(say("let me in"));
  await Promise.all(refused.splice(0));
  assert.deepEqual(after(), { sent: [{ type: "text", text: "Private." }], asked: [] });
  verdict = { allowed: true, claim: true };
  await received(say("Hi Closedhand, it's me (k7qf2-mpx9d)"));
  let a = after();
  assert.deepEqual(a.asked, [{ spent: "line" }]);
  assert.deepEqual(words(a.sent), ["Here on LINE too."]);
  facts = {};
  await received(say("Hi Closedhand, it's me (k7qf2-mpx9d)"));
  assert.equal(asked.shift().spent, "line");
  verdict = { allowed: true };
  assert.deepEqual(after().asked, [{ onboarding: "/start", name: "Hana", here: "LINE" }]);
  facts = { _onboarded: "1" };
});

test("someone writing before it is linked is shown to the person, whose yes links it and answers what they wrote", async () => {
  llm = async () => "Hello, Hana.";
  verdict = { allowed: false, refuse: true, message: "Private." };
  await received(say("hi"));
  assert.equal(asking(), null, "once it is someone's, a stranger is not asked about");
  verdict = { allowed: false, refuse: true, unclaimed: true, message: "Is it yours?" };
  await received(say("Hi"));
  await Promise.all(refused.splice(0));
  assert.deepEqual(words(after().sent), ["Private.", "Is it yours?"]);
  assert.deepEqual(asking(), { id: "U1", name: "Hana", text: "Hi" });
  bound = null;
  assert.equal((await itsMe("U2", true)).status, 409, "only the one shown");
  assert.deepEqual(await itsMe("U1", false), { success: true });
  assert.equal(asking(), null);
  assert.equal(bound, null);
  await received(say("Hi again")); await Promise.all(refused.splice(0)); after();
  binds = false;
  assert.equal((await itsMe("U1", true)).status, 500);
  assert.equal(asking().text, "Hi again", "still there to press again");
  binds = true; bound = "U9";
  assert.equal((await itsMe("U1", true)).status, 409, "never taken from whoever has it");
  bound = null;
  await received(say("Hi again")); await Promise.all(refused.splice(0)); after();
  assert.deepEqual(await itsMe("U1", true), { success: true });
  assert.equal(bound, "U1");
  await new Promise((r) => setTimeout(r, 30));
  const { sent, asked: a } = after();
  assert.deepEqual(words(sent), ["Hello, Hana."]);
  assert.deepEqual(a.map((x) => x.spent || x.text), ["line", "Hi again"]);
  assert.equal((await itsMe("U1", true)).status, 409, "once");
  verdict = { allowed: true };
  line.used = 0;
});

test("pictures sent together are one message, in their order; a voice note, a file and a sticker are read", async () => {
  llm = async () => "Seen.";
  for (const n of [1, 2]) line.content[`p${n}`] = { type: n === 1 ? "image/jpeg" : "image/png", bytes: PNG };
  const pic = (n) => event({ type: "image", id: `p${n}`, imageSet: { id: "S", index: n, total: 2 } });
  await Promise.all([received(pic(2)), received(pic(1))]);
  await new Promise((r) => setTimeout(r, 20));
  let a = after();
  assert.equal(a.asked.length, 1);
  assert.deepEqual(a.asked[0].file.images.map((f) => f.fileName), ["photo.jpg", "photo.png"]);
  assert.deepEqual(words(a.sent), ["Seen."]);
  line.content.v = { type: "audio/x-m4a", bytes: Buffer.alloc(9) };
  await received(event({ type: "audio", id: "v" }));
  assert.equal(after().asked[0].text, "heard 9");
  line.content.f = { type: "application/pdf", bytes: Buffer.alloc(9) };
  await received(event({ type: "file", id: "f", fileName: "lease.pdf" }));
  assert.equal(after().asked[0].file.fileName, "lease.pdf");
  await received(event({ type: "sticker", keywords: ["thanks", "bow"] }));
  assert.equal(after().asked[0].text, "(sent a sticker: thanks, bow)");
  line.content.big = { type: "video/mp4", bytes: PNG, size: 200 * 1024 * 1024 };
  await received(event({ type: "video", id: "big" }));
  assert.match(words(after().sent)[0], /files that big/);
  await received(event({ type: "image", id: "none" }));
  assert.match(words(after().sent)[0], /Couldn't download that image/);
});

test("a reply to a message brings what it said, and a picture replied to comes with it", async () => {
  llm = async () => "The dentist is at 9.";
  await received(say("What's tomorrow?"));
  const id = `out${line.n}`;
  after();
  await received(say("move it", { quotedMessageId: id }));
  assert.equal(after().asked[0].text, '[Replying to: "The dentist is at 9."]\n\nmove it');
  await received(say("what is this?", { quotedMessageId: "long-ago" }));
  assert.equal(after().asked[0].text, "what is this?", "one too old to know is still answered");
  line.content.pic = { type: "image/jpeg", bytes: PNG };
  await received(event({ type: "image", id: "pic" }));
  after();
  await received(say("make it black and white", { quotedMessageId: "pic" }));
  const [a] = after().asked;
  assert.match(a.text, /^\[Replying to: "\(a picture\)"\]/);
  assert.equal(a.file.fileName, "photo.jpg");
});

test("options are buttons, long ones a list, and a press says the words", async () => {
  llm = async (t, o) => { o.onChoices(["Friday 9 am", "Friday 2 pm"]); return "Which slot?"; };
  await received(say("book it"));
  const [m] = after().sent;
  assert.deepEqual(m.quickReply.items.map((i) => i.action.label), ["Friday 9 am", "Friday 2 pm"]);
  llm = async () => "Booked.";
  await received(tap(m.quickReply.items[1].action.data));
  let a = after();
  assert.match(a.asked[0].text, /Friday 2 pm/);
  assert.deepEqual(words(a.sent), ["Booked."]);
  await received(tap("tap:zzzzzzzzzzzz:0"));
  a = after();
  assert.equal(a.asked.length, 0);
  assert.equal(a.sent.length, 1, "one too old says so");
  llm = async (t, o) => { o.onChoices(["The morning ferry with a car", "The evening ferry on foot"]); return "Which ferry?"; };
  await received(say("ferry"));
  const list = after().sent;
  assert.deepEqual(words(list), ["Which ferry?", "flex"]);
  assert.deepEqual(list[1].contents.body.contents.map((c) => c.contents[0].text), ["The morning ferry with a car", "The evening ferry on foot"]);
});

test("a draft has Review and Send, and a place, a code and a picture go as LINE shows them", async () => {
  llm = async () => `Draft to Robin. ${HOME}/draft/d`;
  await received(say("write to Robin"));
  const [card] = after().sent;
  assert.deepEqual(card.quickReply.items.map((i) => [i.action.type, i.action.label]), [["uri", "Review"], ["postback", "Send"]]);
  assert.equal(card.quickReply.items[0].action.uri, `${HOME}/draft/d?openExternalBrowser=1`);
  await received(tap(card.quickReply.items[1].action.data));
  let a = after();
  assert.deepEqual(a.asked, [{ draft: "11111111-1111-4111-8111-111111111111", by: "user-of-U1" }]);
  assert.deepEqual(words(a.sent), ["Not sent: gone"]);
  await sendMessage("U1", "Your code is 482913.", { copy: "482913" });
  assert.deepEqual(after().sent[0].quickReply.items[0].action, { type: "clipboard", label: "Copy code", clipboardText: "482913" });
  llm = async (t, o) => { o.onPicture([{ text: "Porto is 14°C.", png: PNG }]); return "Porto is 14°C."; };
  await received(say("weather"));
  const [image, text] = after().sent;
  assert.equal(text.text, "Porto is 14°C.");
  assert.match(image.originalContentUrl, new RegExp(`^${HOME}/line/file/[0-9a-f]{40}\\.png$`));
  assert.match(image.previewImageUrl, /\.jpg$/);
  assert.deepEqual(fs.readFileSync(path.join(dir, "line-files", image.originalContentUrl.split("/").pop())), PNG);
  await sendFile("U1", Buffer.from("%PDF"), "lease.pdf", "application/pdf", "a-1");
  assert.equal(after().sent[0].text, `📎 lease.pdf\n${HOME}/file/a-1?openExternalBrowser=1`);
});

test("a location answers what waited on it", async () => {
  llm = async () => "Two cafes near you.";
  ctx.pendingLocationRequests["user-of-U1"] = { originalMessage: "cafes near me" };
  await received(event({ type: "location", latitude: 51.5, longitude: -0.1 }));
  assert.equal(after().asked[0].text, "cafes near me");
  await received(event({ type: "location", latitude: 51.5, longitude: -0.1 }));
  assert.equal(after().asked[0].text, "[shared 1 Sample Street]");
});

test("connecting checks the two values with LINE and points it at the personal URL", async () => {
  assert.deepEqual(await connect({ id: ID, secret: SECRET }), { basicId: "@123hana", name: "Hana's Closedhand", on: false, webhook: `${HOME}/line/webhook`, moved: true });
  assert.equal((await connect({ id: ID, secret: SECRET })).moved, false, "already pointed here: nothing to wait for");
  assert.equal(line.hook.endpoint, `${HOME}/line/webhook`);
  line.bad = true;
  assert.deepEqual([(await connect({ id: ID, secret: "cd".repeat(16) })).status, line.hook.endpoint], [400, `${HOME}/line/webhook`]);
  line.bad = false;
  conf.none = true;
  assert.equal((await connect({ id: ID, secret: SECRET })).status, 409);
  delete conf.none;
});

test("LINE's door takes only what LINE signed, and gives pictures only by their name", async () => {
  const at = require.resolve("../webapp/line-door"), passed = [];
  const load2 = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (parent?.filename === at && request === "./config") return stubs["../config"];
    if (parent?.filename === at && request === "./admin") return { getAdminUserId: () => "admin" };
    return load2.call(this, request, parent, ...rest);
  };
  const door = require(at);
  Module._load = load2;
  const routes = {};
  door.mount({ post: (p, raw, fn) => { routes.post = fn; assert.equal(p, "/line/webhook"); }, get: (p, fn) => { routes.get = fn; } }, { raw: () => null });
  const lineFetch = globalThis.fetch;
  globalThis.fetch = async (url, o) => { passed.push([url, o.body && String(o.body), !!o.headers["x-closedhand-token"]]); return { ok: true, status: 200, headers: new Map(), body: null }; };
  const res = () => ({ code: 200, status(c) { this.code = c; return this; }, end() { this.done = true; }, set() {} });
  const body = Buffer.from('{"destination":"U","events":[]}'), good = crypto.createHmac("sha256", SECRET).update(body).digest("base64");
  const post = async (b, sig) => { const r = res(); await routes.post({ body: b, get: () => sig }, r); return r.code; };
  assert.equal(await post(body, good), 200);
  assert.equal(await post(Buffer.from('{"destination":"U","events":[1]}'), good), 401);
  assert.equal(await post(body, undefined), 401);
  assert.equal(await post({}, ""), 401);
  conf.LINE_CHANNEL_SECRET = undefined;
  assert.equal(await post(body, crypto.createHmac("sha256", "").update(body).digest("base64")), 401, "nothing is taken before LINE is set up");
  conf.LINE_CHANNEL_SECRET = SECRET;
  assert.equal(passed.length, 1);
  assert.deepEqual(passed[0].slice(1), [body.toString(), true]);
  for (const name of ["../../secrets", "a.png", `${"a".repeat(40)}.html`]) { const r = res(); await routes.get({ params: { name }, headers: {}, method: "GET" }, r); assert.equal(r.code, 404); }
  assert.equal(passed.length, 1);
  globalThis.fetch = lineFetch;
  // Offered to those LINE is for, by where they live or the language they read; one set up already stays.
  delete conf.LINE_CHANNEL_ID;
  for (const [zone, yes] of [["Asia/Tokyo", true], ["Asia/Taipei", true], ["Asia/Bangkok", true], ["Asia/Jakarta", true], ["Europe/London", false], ["", false]]) assert.equal(await door.offered(zone), yes, zone);
  for (const [lang, yes] of [["ja", true], ["ja-JP", true], ["th-TH", true], ["id-ID", true], ["zh-TW", true], ["zh-Hant-TW", true], ["zh-HK", false], ["zh-CN", false], ["en-GB", false], ["it", false], [null, false]]) assert.equal(await door.offered("Europe/London", null, lang), yes, String(lang));
  conf.LINE_CHANNEL_ID = ID;
  assert.equal(await door.offered("Europe/London"), true);
  // The link carries a secret until the person's chat is linked, then only opens it.
  let linked = [];
  const q = { select: () => q, eq: () => q, limit: async () => ({ data: linked, error: null }) };
  conf.LINE_BASIC_ID = "@123hana";
  const link = await door.link({ from: () => q });
  const code = conf.LINE_CLAIM_SECRET;
  assert.match(code, /^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$/);
  assert.equal(decodeURIComponent(link), `https://line.me/R/oaMessage/@123hana/?Hi Closedhand, it's me (${code})`);
  assert.equal(decodeURIComponent(await door.link({ from: () => q }, "ja")), `https://line.me/R/oaMessage/@123hana/?Closedhand、私です（${code}）`, "the same code in either language");
  linked = [{ platform_user_id: "U1" }];
  assert.equal(await door.link({ from: () => q }), "https://line.me/R/oaMessage/%40123hana/");
  // Another account: the chat linked to the one before goes, or nothing is saved.
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ basicId: "@456new", name: "New", on: true, moved: true }) });
  let gone = null;
  const del = { delete: () => del, eq: () => del, then: (ok) => ok({ error: gone }) };
  gone = { message: "down" };
  assert.equal((await door.connect({ from: () => del }, { id: "9876543210", secret: SECRET })).status, 500);
  assert.equal(conf.LINE_CHANNEL_ID, ID);
  gone = null;
  assert.deepEqual(await door.connect({ from: () => del }, { id: "9876543210", secret: SECRET }), { success: true, name: "New", on: true });
  assert.equal(conf.LINE_CHANNEL_ID, "9876543210");
  assert.ok(Date.now() - conf.LINE_MOVED_AT < 5000);
  globalThis.fetch = lineFetch;
  assert.match((await door.connect(null, { id: "12", secret: SECRET })).error, /ten digits/);
  assert.match((await door.connect(null, { id: ID, secret: "x" })).error, /32 letters/);
});

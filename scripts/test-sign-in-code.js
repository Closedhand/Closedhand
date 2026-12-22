// Signing in through the personal URL takes the password and a code sent to
// the person's chat app (webapp/sign-in-code.js, lib/sign-in-code.js). On the
// computer running Closedhand the password alone still signs in.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { createChallenges, KIND, MAX_TRIES, MAX_CODES_PER_HOUR, CODE_TTL_MS } = require("../webapp/sign-in-code");
const { deliver, register, codeText, resetText, changedText } = require("../lib/sign-in-code");
const { createSessions } = require("../webapp/dashboard-sessions");

test("a code is six random digits that works once", () => {
  const c = createChallenges();
  const { id, code } = c.issue();
  assert.match(code, /^\d{6}$/);
  assert.ok(id.length >= 40, "the browser's challenge id is long and random");
  assert.equal(c.verify(id, code), "ok");
  assert.equal(c.verify(id, code), "gone", "used once, it is gone");
  const codes = new Set(Array.from({ length: 4 }, () => createChallenges().issue().code));
  assert.ok(codes.size > 1, "codes differ");
});

test("a code runs out after ten minutes, and five wrong tries end it", () => {
  let t = 1_000_000;
  const c = createChallenges({ now: () => t });
  const a = c.issue();
  t += CODE_TTL_MS + 1;
  assert.equal(c.verify(a.id, a.code), "gone", "ten minutes on, the right code no longer works");
  const b = c.issue();
  const wrong = b.code === "000000" ? "111111" : "000000";
  for (let i = 1; i < MAX_TRIES; i++) assert.equal(c.verify(b.id, wrong), "wrong");
  assert.equal(c.verify(b.id, wrong), "used-up");
  assert.equal(c.verify(b.id, b.code), "gone", "after the last try even the right code fails");
  assert.equal(c.verify("made-up", "123456"), "gone");
  assert.equal(c.verify(undefined, undefined), "gone");
  const w = c.issue();
  c.withdraw(w.id);
  assert.equal(c.verify(w.id, w.code), "gone", "a code that could not be sent is withdrawn");
});

test("at most five codes go out an hour", () => {
  let t = 5_000_000;
  const c = createChallenges({ now: () => t });
  for (let i = 0; i < MAX_CODES_PER_HOUR; i++) { assert.equal(c.canIssue(), true); c.issue(); }
  assert.equal(c.canIssue(), false);
  t += 60 * 60 * 1000 + 1;
  assert.equal(c.canIssue(), true, "an hour later codes can go out again");
});

test("the code goes to every linked chat app, else to the person's email", async () => {
  const db = (links) => ({ from: () => ({ select: () => ({ eq: async () => ({ data: links, error: null }) }) }) });
  const sent = [];
  const sendToPlatform = async (platform, id, text, options) => { if (platform === "whatsapp" && id === "dead") throw new Error("closed"); sent.push([platform, text, options]); };
  let mailed = null;
  const sendToOwner = async (u, subject, text) => { mailed = { subject, text }; };
  const both = await deliver("u1", "482915", "203.0.113.x", { db: db([{ platform: "telegram", platform_user_id: "1" }, { platform: "whatsapp_linked", platform_user_id: "2" }, { platform: "web", platform_user_id: "3" }]), sendToPlatform, sendToOwner });
  assert.deepEqual(both, ["your Telegram", "your WhatsApp"], "a WhatsApp linked as a device counts as WhatsApp");
  assert.equal(sent.length, 2, "the web chat is not a place to send a sign-in code");
  assert.match(sent[0][1], /Your Closedhand sign-in code is 482915\. It works once, for 10 minutes\./);
  assert.match(sent[0][1], /If you didn't just sign in, someone has your dashboard password \(the attempt came from 203\.0\.113\.x\)\./);
  assert.equal(mailed, null, "no email when a chat app took it");
  // iOS offers codes above the keyboard only from Messages and Mail: in
  // Telegram the code comes with a button that copies it in one tap.
  assert.deepEqual(sent[0][2], { copy: "482915" });
  const messaging = require("fs").readFileSync(require("path").join(__dirname, "..", "lib", "messaging.js"), "utf8");
  assert.match(messaging, /const copy = options\.copy \? \{ reply_markup: \{ inline_keyboard: \[\[\{ text: options\.copyLabel \|\| "Copy code", copy_text: \{ text: String\(options\.copy\) \} \}\]\] \} \} : undefined;\n\s*const tgResult = await ctx\.bot\.sendMessage\(chatId, message, copy\);/);
  sent.length = 0;
  const twice = await deliver("u1", "482915", "", { db: db([{ platform: "whatsapp", platform_user_id: "dead" }, { platform: "whatsapp_linked", platform_user_id: "7" }]), sendToPlatform, sendToOwner });
  assert.deepEqual(twice, ["your WhatsApp"], "a failed WhatsApp route falls through to the linked one");
  const fallback = await deliver("u1", "482915", "", { db: db([{ platform: "whatsapp", platform_user_id: "dead" }]), sendToPlatform, sendToOwner });
  assert.deepEqual(fallback, ["your email"]);
  assert.match(mailed.text, /482915/);
  const none = await deliver("u1", "482915", "", { db: db([]), sendToPlatform, sendToOwner: async () => { throw new Error("off"); } });
  assert.deepEqual(none, []);
  assert.doesNotMatch(codeText("123456", ""), /—/);
});

test("the bot sends a code only for the webapp, and says when it has nowhere to send it", async () => {
  const routes = {};
  const app = { post: (p, fn) => { routes[p] = fn; } };
  const links = [];
  register(app, {
    verifyToken: (t) => (t === "good" ? "u1" : null),
    db: { from: () => ({ select: () => ({ eq: async () => ({ data: links, error: null }) }) }) },
    sendToPlatform: async () => {},
    sendToOwner: async () => { throw new Error("off"); },
  });
  const call = async (token, body) => {
    const out = { status: 200 };
    const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } };
    await routes["/internal/sign-in-code"]({ get: () => token, body }, res);
    return out;
  };
  assert.deepEqual(Object.keys(routes).sort(), ["/internal/password-changed", "/internal/sign-in-code"]);
  assert.equal((await call("bad", { code: "123456" })).status, 401);
  assert.equal((await call("good", { code: "12ab" })).status, 400);
  const nowhere = await call("good", { code: "123456" });
  assert.equal(nowhere.status, 409);
  assert.match(nowhere.body.error, /no chat app or email to send a sign-in code to/);
  links.push({ platform: "telegram", platform_user_id: "9" });
  assert.deepEqual((await call("good", { code: "123456" })).body, { sentTo: ["your Telegram"] });
  assert.match(read("index.js"), /require\("\.\/lib\/sign-in-code"\)\.register\(ctx\.expressApp\);/);
});

test("sessions report their kind, and code sign-ins stay signed in like password ones", async () => {
  const rows = [];
  const db = {
    from: () => {
      const f = {};
      const q = {
        insert: async (r) => { rows.push(r); return { error: null }; },
        select: () => q, eq: (k, v) => { f[k] = v; return q; }, lt: () => q, neq: () => q,
        maybeSingle: async () => ({ data: rows.find((r) => r.token_hash === f.token_hash) || null, error: null }),
        update: (patch) => ({ eq: async (k, v) => { Object.assign(rows.find((r) => r[k] === v) || {}, patch); return { error: null }; } }),
        delete: () => q, then: (ok) => Promise.resolve({ error: null }).then(ok),
      };
      return q;
    },
  };
  let t = Date.UTC(2026, 0, 1);
  const s = createSessions({ db, password: async () => ({ storedHash: "x" }), now: () => t });
  const { token } = await s.start({ kind: KIND });
  assert.deepEqual(await s.check(token), { ok: true, kind: KIND });
  t += 3 * 24 * 60 * 60 * 1000;
  const later = await s.check(token);
  assert.equal(later.kind, KIND);
  assert.ok(later.refreshSec, "a code sign-in is stretched on use, like a password one");
});

test("through the personal URL only a password-and-code session counts, and no door takes a password alone", () => {
  const server = read("webapp/server.js");
  assert.match(server, /if \(r\.ok && fromElsewhere\(req\) && !STRONG_SESSIONS\.has\(r\.kind\)\) return false;/, "old password-only and Telegram sessions sign in again");
  assert.match(server, /const STRONG_SESSIONS = new Set\(\[signInCode\.KIND, passkeys\.KIND\]\);/, "the code's kind, or a passkey's (test-passkeys.js)");
  const login = server.slice(server.indexOf('app.post("/api/login",'), server.indexOf('// --- Reach the dashboard from your phone'));
  assert.ok(login.indexOf("if (fromElsewhere(req)) return sendSignInCode(req, res);") < login.indexOf("_loginFails.delete(ip);"), "the password is only the first step, and the lockout count stays until the code is right");
  assert.match(login, /await startAdminSession\(req, res, \{ kind: signInCode\.KIND \}\)/);
  assert.match(login, /signInRecord\("wrong sign-in code", req\);\n    noteWrongPassword\(ip, req\);/, "wrong codes count towards the lockout");
  assert.match(login, /Path=\/api\/login; HttpOnly; SameSite=Strict/);
  assert.match(server, /if \(fromElsewhere\(req\)\) return res\.status\(403\)\.json\(\{ error: "Sign in with your password and the code Closedhand sends you\." \}\);/, "Telegram's one tap is a single step");
  assert.match(server, /if \(fromElsewhere\(req\)\) return res\.status\(401\)\.json\(\{ error: "Over the internet, sign in on the sign-in page\./, "Basic auth is refused through the personal URL");
  assert.match(server, /await startAdminSession\(req, res, fromElsewhere\(req\) \? \{ kind: signInCode\.KIND \} : undefined\);/, "a password changed through the personal URL keeps that browser signed in");
  assert.match(server, /function lockedOut\(ip, req\) \{\n\s*const rec = _loginFails\.get\(ip\);\n\s*return !!\(rec && rec\.until > Date\.now\(\)\);\n\}/, "only the address that got it wrong, never every address at once");
  const page = read("webapp/views/login.html");
  assert.match(page, /autocomplete="one-time-code"/);
  assert.match(page, /<h1 class="step-title" id="code-title">/, "the code step has its own heading, so the change of screen is seen");
  assert.match(page, /return "Check your " \+/);
  assert.match(page, /showCodeForm\(checkYour\(sentTo\), "Closedhand sent you a " \+ \(again \? "new " : ""\) \+ "6-digit sign-in code\./);
});

test("a Closedhand on a host signs in like the personal URL at its own web address, whatever name a request gives", () => {
  const server = read("webapp/server.js");
  const src = server.slice(server.indexOf("function clientIp("), server.indexOf("function lockedOut("));
  const make = (enabled) => new Function("setupCode", src.replace(/^\/\/.*$/gm, "") + "; return fromElsewhere;")({ enabled });
  const req = (host, peer, from) => ({ headers: { host }, socket: { remoteAddress: peer, ...(from ? { relayFrom: from } : {}) } });
  const docker = make(false), host = make(true);
  assert.equal(docker(req("localhost:3000", "127.0.0.1")), false, "on Docker or the Mac app, localhost signs in with the password");
  assert.equal(docker(req("x.closedhand.com", "127.0.0.1", "203.0.113.9")), true, "the personal URL takes the code");
  assert.equal(host(req("ch.up.railway.app", "10.0.0.4")), true, "the host's web address takes the code");
  assert.equal(host(req("localhost", "10.0.0.4")), true, "a request naming localhost on a host is still from elsewhere");
  assert.match(server, /function setupAllowed\(req\) \{\n\s*if \(setupCode\.enabled\) return setupCode\.passed\(readCookie\(req, setupCode\.COOKIE\)\);\n\s*return addressedLocally\(req\);\n\}/, "before a password, only the setup code opens setup on a host");
});

test("with nowhere to send a code, a Closedhand on a host asks for its setup code", () => {
  const c = createChallenges();
  const { id } = c.issueForSetupCode();
  assert.equal(c.asksForSetupCode(id), true);
  const isSetupCode = (given) => given === "K7M2Q9X4P8R3T6W5";
  assert.equal(c.verify(id, "123456", isSetupCode), "wrong", "a six-digit code doesn't answer it");
  assert.equal(c.verify(id, " K7M2 Q9X4 P8R3 T6W5 ", isSetupCode), "ok", "spaces typed in are ignored");
  assert.equal(c.verify(id, "K7M2Q9X4P8R3T6W5", isSetupCode), "gone", "it works once");
  const sent = c.issue();
  assert.equal(c.asksForSetupCode(sent.id), false);
  assert.equal(c.verify(sent.id, "K7M2Q9X4P8R3T6W5", () => true), "wrong", "a sent code is never answered with the setup code");
  const capped = createChallenges();
  for (let i = 0; i < MAX_CODES_PER_HOUR; i++) capped.issueForSetupCode();
  assert.equal(capped.canIssue(), true, "nothing is sent, so the hourly cap is untouched");
  const server = read("webapp/server.js");
  assert.match(server, /_signInCodes\.withdraw\(id\);\n\s*if \(r\.status === 409 && setupCode\.enabled\) return askForSetupCode\(req, res\);/, "only when the bot has nowhere to send it, and only on a host");
  assert.match(server, /_signInCodes\.verify\(challenge, \(req\.body \|\| \{\}\)\.code, setupCode\.matches\)/);
  const { createSetupCode } = require("../webapp/setup-code");
  const sc = createSetupCode({ code: "K7M2Q9X4P8R3T6W5", secret: "s".repeat(64) });
  assert.equal(sc.matches(" K7M2Q9X4P8R3T6W5 "), true);
  assert.equal(sc.matches("K7M2Q9X4P8R3T6W4"), false);
  assert.equal(createSetupCode({ code: undefined, secret: "s" }).matches(""), false, "without a setup code nothing matches");
  const page = read("webapp/views/login.html");
  assert.match(page, /if \(r\.ok && r\.j\.needsCode && r\.j\.setupCode\) askForSetupCode\(\);/);
});

test("a whole sign-in code signs in as soon as it is typed or pasted, once, and never a setup code", async () => {
  const vm = require("node:vm");
  const html = read("webapp/views/login.html");
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const els = {}, posted = [];
  let submits = 0;
  const el = (id) => els[id] ||= { id, style: {}, value: "", hidden: false, classList: { _on: new Set(), contains(c) { return this._on.has(c); }, toggle(c, on) { on ? this._on.add(c) : this._on.delete(c); } },
    listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; }, focus() {}, removeAttribute() {}, requestSubmit() { submits++; this.listeners.submit({ preventDefault() {} }); } };
  let reply = { ok: false, status: 400, json: async () => ({ error: "That code isn't right." }) };
  vm.runInNewContext(script, { URL, URLSearchParams, location: { origin: "https://my.example.com", search: "", hash: "" },
    document: { getElementById: el, querySelector: () => ({ textContent: "" }), documentElement: { dataset: {} } },
    fetch: async (url, opts) => { posted.push(JSON.parse(opts.body).code); return reply; } });
  const code = el("code"), type = async (v) => { code.value = v; code.listeners.input(); await new Promise((r) => setTimeout(r, 0)); };
  await type("12345");
  assert.equal(submits, 0, "not before the sixth digit");
  await type("123 456");
  assert.deepEqual(posted, ["123456"], "a pasted code with a space signs in at once");
  await type("1234567");
  assert.deepEqual(posted, ["123456"], "never the same wrong code twice");
  await type("654321");
  assert.deepEqual(posted, ["123456", "654321"]);
  code.classList.toggle("long", true);
  await type("123456789012");
  assert.equal(posted.length, 2, "a setup code waits for Sign in");
  assert.match(html, /if \(busy\) return;\n\s*busy = true;/, "one send at a time, the button and Enter included");
});

// With nowhere to send a code, the error sends the person to the computer
// running Closedhand; on that computer its address is a link.
test("a sign-in error naming this computer's address links to it", async () => {
  const vm = require("node:vm");
  const script = [...read("webapp/views/login.html").matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const node = (props) => ({ ...props, kids: [], appendChild(c) { this.kids.push(c); } });
  const els = {};
  const el = (id) => els[id] ||= node({ id, style: {}, value: "", hidden: false, textContent: "", classList: { _on: new Set(), contains(c) { return this._on.has(c); }, toggle(c, on) { on ? this._on.add(c) : this._on.delete(c); } },
    listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; }, focus() {}, removeAttribute() {} });
  const error = "Closedhand has no chat app or email to send a sign-in code to. Sign in on the computer running Closedhand, at http://localhost:3000, and link Telegram or WhatsApp.";
  let reply = { ok: false, json: async () => ({ error }) };
  vm.runInNewContext(script, { URL, URLSearchParams, location: { origin: "https://my.example.com", search: "", hash: "" },
    document: { getElementById: el, querySelector: () => ({ textContent: "" }), documentElement: { dataset: {} }, createElement: (tag) => node({ tag }), createTextNode: (text) => ({ text }) },
    fetch: async () => reply });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  el("login-form").listeners.submit({ preventDefault() {} });
  await tick(); await tick();
  assert.deepEqual(el("err").kids.map((k) => k.tag ? `<${k.tag} ${k.href}>${k.textContent}` : k.text), [
    "Closedhand has no chat app or email to send a sign-in code to. Sign in on the computer running Closedhand, at ",
    "<a http://localhost:3000>http://localhost:3000",
    ", and link Telegram or WhatsApp.",
  ]);
  assert.equal(el("err").style.display, "block");
  reply = { ok: false, json: async () => ({ error: "Wrong password" }) };
  el("login-form").listeners.submit({ preventDefault() {} });
  await tick(); await tick();
  assert.equal(el("err").textContent, "Wrong password", "any other error is plain words");
});

// A reset code is the only step to a new password, and anyone with the
// address can ask for one: six digits, three an hour and five tries each was
// a code guessed in about seven thousand hours, nothing for someone patient.
test("a reset code is ten characters nobody can mistake, typed any way, and never six digits", () => {
  const { RESET_ALPHABET } = require("../webapp/sign-in-code");
  assert.equal(RESET_ALPHABET, "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", "the setup code's and the move code's letters: no 0, O, 1 or I");
  const c = createChallenges({ form: "reset" });
  const codes = Array.from({ length: 50 }, () => c.issue().code);
  for (const code of codes) assert.match(code, /^[A-HJ-NP-Z2-9]{10}$/);
  assert.ok(new Set(codes).size === codes.length, "codes differ");
  const { id, code } = c.issue();
  assert.equal(c.verify(id, "123456"), "wrong", "six digits never answer it");
  assert.equal(c.verify(id, code.slice(0, 9)), "wrong");
  assert.equal(c.verify(id, ` ${code.slice(0, 5).toLowerCase()} ${code.slice(5)} `), "ok", "lower case and the space it is sent with are fine");
  assert.equal(c.verify(id, code), "gone", "once");
  const d = createChallenges({ form: "reset" });
  const two = d.issue();
  assert.equal(d.verify(two.id, two.code.slice(0, 5) + "-" + two.code.slice(5)), "ok");
  assert.match(createChallenges().issue().code, /^\d{6}$/, "a sign-in code is still six digits, after the password");
  const r = require("../lib/sign-in-code").resetText("K7M2QX4P8R", "203.0.113.x");
  assert.match(r, /The reset code is K7M2Q X4P8R\./, "sent in two groups of five");
});

test("at most three reset codes an hour and five a day", () => {
  let t = 10_000_000;
  const c = createChallenges({ perHour: 3, perDay: 5, form: "reset", now: () => t });
  for (let i = 0; i < 3; i++) { assert.equal(c.capReached(), null); c.issue(); }
  assert.equal(c.capReached(), "hour");
  t += 60 * 60 * 1000 + 1;
  c.issue(); c.issue();
  assert.equal(c.capReached(), "day", "five today");
  t += 60 * 60 * 1000 + 1;
  assert.equal(c.canIssue(), false, "still the day's five");
  t += 22 * 60 * 60 * 1000;
  assert.equal(c.canIssue(), true, "a day after the first");
  const server = read("webapp/server.js");
  assert.match(server, /const _resetCodes = signInCode\.createChallenges\(\{ perHour: 3, perDay: 5, form: "reset" \}\);/);
  assert.match(server, /"Closedhand has sent five reset codes today\. Try again tomorrow\."/);
  assert.equal(createChallenges().capReached(), null, "a sign-in code has no daily cap");
});

test("a reset code is capped at three an hour, and says nothing changes without it", async () => {
  const c = createChallenges({ perHour: 3 });
  for (let i = 0; i < 3; i++) c.issue();
  assert.equal(c.canIssue(), false, "three reset codes an hour");
  assert.equal(createChallenges().canIssue(), true);
  assert.equal(resetText("K7M2QX4P8R", "203.0.113.x"), "Someone asked to reset your Closedhand dashboard password (the request came from 203.0.113.x). The reset code is K7M2Q X4P8R. It works once, for 10 minutes.\n\nIf it wasn't you, nothing changes unless this code is used, so don't share it.");
  assert.doesNotMatch(resetText("K7M2QX4P8R", ""), /ignore|—/);
  assert.match(changedText("the computer running Closedhand"), /^Your Closedhand dashboard password was just changed with a reset code \(from the computer running Closedhand\), and every browser that was signed in was signed out\./);
  const routes = {}, sent = [], mailed = [];
  register({ post: (p, fn) => { routes[p] = fn; } }, {
    verifyToken: (t) => (t === "good" ? "u1" : null),
    db: { from: () => ({ select: () => ({ eq: async () => ({ data: [{ platform: "whatsapp_linked", platform_user_id: "7" }], error: null }) }) }) },
    sendToPlatform: async (platform, to, text) => { sent.push([platform, text]); },
    sendToOwner: async (u, subject) => { mailed.push(subject); },
  });
  const call = async (route, token, body) => {
    const out = { status: 200 };
    const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } };
    await routes[route]({ get: () => token, body }, res);
    return out;
  };
  assert.equal((await call("/internal/sign-in-code", "good", { code: "654321", from: "203.0.113.x", purpose: "reset" })).status, 400, "a reset code is never six digits");
  assert.deepEqual((await call("/internal/sign-in-code", "good", { code: "K7M2QX4P8R", from: "203.0.113.x", purpose: "reset" })).body, { sentTo: ["your WhatsApp"] });
  assert.match(sent[0][1], /^Someone asked to reset your Closedhand dashboard password \(the request came from 203\.0\.113\.x\)\. The reset code is K7M2Q X4P8R\./, "a reset code says it is one");
  assert.equal((await call("/internal/password-changed", "bad", {})).status, 401, "only the webapp tells it");
  assert.deepEqual((await call("/internal/password-changed", "good", { from: "203.0.113.x" })).body, { sentTo: ["your WhatsApp"] });
  assert.match(sent[1][1], /was just changed with a reset code \(from 203\.0\.113\.x\)/);
  assert.deepEqual(mailed, [], "chat first; email only when no chat takes it");
});

test("Forgot password sets a new password only with the code, ends every session, and tells the person", () => {
  const server = read("webapp/server.js");
  const reset = server.slice(server.indexOf('app.post("/api/login/reset",'), server.indexOf("// --- Reach the dashboard from your phone"));
  assert.match(server, /const _resetCodes = signInCode\.createChallenges\(\{ perHour: 3, perDay: 5, form: "reset" \}\);/);
  assert.match(reset, /if \(process\.env\.ADMIN_PASSWORD\) return res\.status\(400\)/, "a password fixed in .env is changed there");
  assert.match(reset, /if \(lockedOut\(clientIp\(req\), req\)\)/);
  assert.match(reset, /toBot\("\/internal\/sign-in-code", \{ code, from: resetFrom\(req\), purpose: "reset" \}\)/);
  assert.match(server, /Path=\/api\/login\/reset; HttpOnly; SameSite=Strict/, "its own cookie, apart from the sign-in code's");
  const finish = reset.slice(reset.indexOf('app.post("/api/login/reset/finish",'));
  assert.ok(finish.indexOf("pw.length < 8") < finish.indexOf("_resetCodes.verify("), "a short password doesn't use up a try");
  assert.match(finish, /_resetCodes\.verify\(challenge, \(req\.body \|\| \{\}\)\.code, setupCode\.matches\)/, "only its own challenge: a sign-in code can't reset");
  assert.match(finish, /await setRuntimeConf\(\{ DASHBOARD_PASSWORD_HASH: hashPassword\(pw\) \}\);\n\s*await dashboardSessions\.endAll\(\);\n\s*const token = await startAdminSession\(req, res, fromElsewhere\(req\) \? \{ kind: signInCode\.KIND \} : undefined\);/);
  assert.match(finish, /toBot\("\/internal\/password-changed", \{ from: resetFrom\(req\) \}\)/, "told in chat");
  assert.match(finish, /signInRecord\("wrong reset code", req\);\n\s*noteWrongPassword\(ip, req\);/, "wrong codes count towards the lockout");
});

test("the sign-in page's Forgot password asks for a code, then the code and a new password", async () => {
  const vm = require("node:vm");
  const html = read("webapp/views/login.html");
  assert.match(html, /<button type="button" class="again" id="forgot">Forgot password\?<\/button>/);
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const els = {}, posted = [];
  let focused = null, went = null;
  const el = (id) => els[id] ||= { id, style: {}, value: "", hidden: id === "reset-form", textContent: "", classList: { _on: new Set(), contains(c) { return this._on.has(c); }, toggle(c, on) { on ? this._on.add(c) : this._on.delete(c); } },
    listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; }, focus() { focused = id; }, removeAttribute() {} };
  const replies = [{ ok: true, json: async () => ({ sentTo: ["your WhatsApp"] }) }, { ok: false, json: async () => ({ error: "That code isn't right. Use the latest one Closedhand sent." }) }, { ok: true, json: async () => ({ success: true }) }];
  const location = { origin: "https://my.example.com", search: "", hash: "", pathname: "/login" };
  Object.defineProperty(location, "href", { set(v) { went = v; } });
  vm.runInNewContext(script, { URL, URLSearchParams, location,
    document: { getElementById: el, querySelector: () => ({ textContent: "" }), documentElement: { dataset: {} } },
    fetch: async (url, opts) => { posted.push([url, JSON.parse(opts.body)]); return replies.shift(); } });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  el("forgot").listeners.click();
  await tick(); await tick();
  assert.deepEqual(posted[0], ["/api/login/reset", {}]);
  assert.equal(el("reset-form").hidden, false, "the reset step shows");
  assert.equal(el("login-form").hidden, true);
  assert.equal(el("reset-title").textContent, "Check your WhatsApp");
  assert.equal(focused, "reset-code");
  el("reset-code").value = "k7m2q"; el("reset-code").listeners.input();
  assert.equal(el("reset-code").value, "K7M2Q");
  assert.equal(focused, "reset-code", "not before the whole code");
  el("reset-code").value = "k7m2qx4p8r"; el("reset-code").listeners.input();
  assert.equal(el("reset-code").value, "K7M2Q X4P8R", "shown as it was sent, in two groups");
  assert.equal(focused, "new-pw", "a whole code moves on to the new password");
  el("new-pw").value = "a new password";
  el("reset-form").listeners.submit({ preventDefault() {} });
  await tick(); await tick();
  assert.deepEqual(posted[1], ["/api/login/reset/finish", { code: "K7M2Q X4P8R", password: "a new password" }]);
  assert.equal(el("reset-err").textContent, "That code isn't right. Use the latest one Closedhand sent.");
  el("reset-form").listeners.submit({ preventDefault() {} });
  await tick(); await tick();
  assert.equal(went, "/", "signed in with the new password");
  el("reset-back").listeners.click();
  assert.equal(el("reset-form").hidden, true, "Back to sign in");
});

// The first code can be lost on the way: WhatsApp's connection dropped
// seconds after one went out, and the code screen had only Start again,
// back to the password (2026-12-08). A new code comes for the same challenge.
test("a code that never came is sent again from the code screen, without the password", async () => {
  const c = createChallenges();
  const { id } = c.issue();
  assert.equal(c.waitsForCode(id), true);
  assert.equal(c.waitsForCode("made-up"), false, "only a challenge a right password made");
  const { id: setup } = c.issueForSetupCode();
  assert.equal(c.waitsForCode(setup), false, "a setup code is never sent");
  const server = read("webapp/server.js");
  const route = server.slice(server.indexOf('app.post("/api/login/code/new"'), server.indexOf('app.post("/api/login/code",'));
  assert.match(route, /lockedOut\(clientIp\(req\), req\)/, "a locked-out address gets none");
  assert.match(route, /if \(!_signInCodes\.waitsForCode\(challenge\)\) return res\.status\(400\)\.json\(\{ restart: true/);
  assert.match(route, /_signInCodes\.withdraw\(challenge\);\n\s*return sendSignInCode\(req, res, "new code asked for"\);/, "the old code stops working, and the new one counts towards the caps");

  const vm = require("node:vm");
  const script = [...read("webapp/views/login.html").matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const els = {}, posted = [];
  const el = (id) => els[id] ||= { id, style: {}, value: "", hidden: false, textContent: "", classList: { _on: new Set(), contains(c) { return this._on.has(c); }, toggle(c, on) { on ? this._on.add(c) : this._on.delete(c); } },
    listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; }, focus() {}, removeAttribute() {} };
  const replies = [{ ok: true, json: async () => ({ needsCode: true, sentTo: ["your WhatsApp"] }) }, { ok: true, json: async () => ({ needsCode: true, sentTo: ["your WhatsApp"] }) },
    { ok: false, json: async () => ({ restart: true, error: "That sign-in has run out. Sign in again for a new code." }) }];
  vm.runInNewContext(script, { URL, URLSearchParams, location: { origin: "https://my.example.com", search: "", hash: "" },
    document: { getElementById: el, querySelector: () => ({ textContent: "" }), documentElement: { dataset: {} } },
    fetch: async (url, opts) => { posted.push(url); return replies.shift(); } });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  el("login-form").listeners.submit({ preventDefault() {} });
  await tick(); await tick();
  assert.equal(el("again").textContent, "Send a new code");
  el("again").listeners.click();
  await tick(); await tick();
  assert.deepEqual(posted, ["/api/login", "/api/login/code/new"]);
  assert.equal(el("sent").textContent, "Closedhand sent you a new 6-digit sign-in code. It works for 10 minutes.");
  assert.equal(el("code-form").hidden, false, "still the code screen");
  el("again").listeners.click();
  await tick(); await tick();
  assert.equal(el("login-form").hidden, false, "a sign-in that ran out goes back to the password");
  assert.equal(el("err").textContent, "That sign-in has run out. Sign in again for a new code.");
});

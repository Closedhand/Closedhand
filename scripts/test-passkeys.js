// Passkeys for the dashboard (webapp/passkeys.js): checked by the computer
// running Closedhand itself, saved only just after a sign-in with the
// password and the code, and retired by a new password.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { createPasskeys, KIND, CHALLENGE_MS, OFFER_MS, MAX_KEYS } = require("../webapp/passkeys");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const RP = "sample-person.closedhand.ai";
const ORIGIN = "https://" + RP;
const b64 = (b) => Buffer.from(b).toString("base64url");
const sha256 = (b) => crypto.createHash("sha256").update(b).digest();

// A device as WebAuthn sees it: it makes a key pair for a web address and
// signs what the browser hands it.
function device({ type = "ec", counts = false } = {}) {
  const pair = type === "ec" ? crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    : type === "ed25519" ? crypto.generateKeyPairSync("ed25519")
    : crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const alg = type === "ec" ? -7 : type === "ed25519" ? -8 : -257;
  const id = crypto.randomBytes(16);
  let counter = counts ? 1 : 0;
  let userHandle = null;
  const authData = (rpId, flags, extra = Buffer.alloc(0)) => {
    const c = Buffer.alloc(4); c.writeUInt32BE(counter);
    return Buffer.concat([sha256(rpId), Buffer.from([flags]), c, extra]);
  };
  return {
    id: b64(id),
    setCounter(n) { counter = n; },
    create(options, { origin = ORIGIN, rpId = options.rp.id, flags = 0x45, publicKey = pair.publicKey, algorithm = alg } = {}) {
      userHandle = options.user.id;
      const len = Buffer.alloc(2); len.writeUInt16BE(id.length);
      const attested = Buffer.concat([Buffer.alloc(16), len, id, Buffer.from([0xa0])]);
      return {
        id: b64(id),
        clientDataJSON: b64(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin })),
        authenticatorData: b64(authData(rpId, flags, attested)),
        publicKey: b64(publicKey.export({ format: "der", type: "spki" })),
        publicKeyAlgorithm: algorithm,
      };
    },
    get(options, { origin = ORIGIN, rpId = options.rpId, flags = 0x05, tamper = false, type: kind = "webauthn.get" } = {}) {
      if (counts) counter += 1;
      const clientDataJSON = Buffer.from(JSON.stringify({ type: kind, challenge: options.challenge, origin }));
      const data = authData(rpId, flags);
      const signed = Buffer.concat([data, sha256(clientDataJSON)]);
      let signature = crypto.sign(type === "ed25519" ? null : "sha256", signed, pair.privateKey);
      if (tamper) signature = Buffer.from(signature.map((b, i) => (i === signature.length - 1 ? b ^ 1 : b)));
      return { id: b64(id), clientDataJSON: b64(clientDataJSON), authenticatorData: b64(data), signature: b64(signature), userHandle };
    },
  };
}

function setup() {
  const conf = {};
  let clock = Date.parse("2026-12-08T10:00:00Z");
  const pw = { storedHash: "s17:salt:made-up-hash" };
  const keys = createPasskeys({
    getConf: async (k) => (k in conf ? JSON.parse(JSON.stringify(conf[k])) : undefined),
    setConf: async (patch) => { for (const [k, v] of Object.entries(patch)) conf[k] = JSON.parse(JSON.stringify(v)); },
    password: async () => ({ ...pw }),
    now: () => clock,
  });
  return { keys, conf, pw, later: (ms) => { clock += ms; } };
}
async function saved(t, d, session = "session-a") {
  t.keys.offer(session);
  const options = await t.keys.newOptions({ rpId: RP, session });
  return t.keys.save({ rpId: RP, origin: ORIGIN, session, credential: d.create(options) });
}

test("a passkey saved just after a password-and-code sign-in signs in, checked on this computer", async () => {
  const t = setup(), d = device();
  assert.equal(await t.keys.signInOptions(RP), null, "no passkey yet, so the page asks for the password");
  t.keys.offer("session-a");
  const options = await t.keys.newOptions({ rpId: RP, session: "session-a" });
  assert.deepEqual(options.rp, { id: RP, name: "Closedhand" });
  assert.equal(options.authenticatorSelection.userVerification, "required", "Face ID, Touch ID or the device's passcode, every time");
  assert.equal(options.authenticatorSelection.residentKey, "required", "the device offers it with no name typed");
  assert.equal(options.attestation, "none");
  assert.deepEqual(options.pubKeyCredParams.map((p) => p.alg), [-7, -8, -257]);
  assert.deepEqual(await t.keys.save({ rpId: RP, origin: ORIGIN, session: "session-a", credential: d.create(options) }), { ok: true });
  const kept = t.conf.DASHBOARD_PASSKEYS;
  assert.equal(kept.length, 1);
  assert.deepEqual(Object.keys(kept[0]).sort(), ["added", "alg", "counter", "fp", "id", "publicKey", "rpId", "used"]);
  assert.equal(crypto.createPublicKey({ key: Buffer.from(kept[0].publicKey, "base64url"), format: "der", type: "spki" }).type, "public", "only the public key is kept");

  const get = await t.keys.signInOptions(RP);
  assert.equal(get.rpId, RP);
  assert.deepEqual(get.allowCredentials, [], "any passkey of theirs will do");
  assert.equal(get.userVerification, "required");
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: d.get(get) }), { ok: true });
  assert.ok(t.conf.DASHBOARD_PASSKEYS[0].used, "when it was last used is kept");
  assert.equal(KIND, "passkey");
});

test("a passkey is saved only in the minutes after a sign-in with the password and code, by that session", async () => {
  const t = setup(), d = device();
  assert.equal(await t.keys.newOptions({ rpId: RP, session: "session-a" }), null, "a session not just made by the code can't");
  t.keys.offer("session-a");
  t.later(OFFER_MS + 1000);
  assert.equal(await t.keys.newOptions({ rpId: RP, session: "session-a" }), null, "ten minutes on, it can't");
  t.keys.offer("session-a");
  const options = await t.keys.newOptions({ rpId: RP, session: "session-a" });
  assert.equal((await t.keys.save({ rpId: RP, origin: ORIGIN, session: "session-b", credential: d.create(options) })).ok, false, "another browser's session can't use it");
  assert.deepEqual(await t.keys.save({ rpId: RP, origin: ORIGIN, session: "session-a", credential: d.create(options) }), { ok: true });
  assert.equal(t.keys.offered("session-a"), false, "one passkey per offer");
});

test("each challenge works once, for five minutes, and only for what it was made for", async () => {
  const t = setup(), d = device();
  await saved(t, d);
  const options = await t.keys.signInOptions(RP);
  const answer = d.get(options);
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: answer }), { ok: true });
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: answer }), { ok: false, why: "expired" }, "a signed answer can't be sent again");
  const stale = await t.keys.signInOptions(RP);
  t.later(CHALLENGE_MS + 1000);
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: d.get(stale) }), { ok: false, why: "expired" });
  t.keys.offer("session-a");
  const create = await t.keys.newOptions({ rpId: RP, session: "session-a" });
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: d.get({ challenge: create.challenge, rpId: RP }) }), { ok: false, why: "expired" }, "a challenge for saving doesn't sign in");
});

test("a passkey works only at the web address it was made for, with the person checked, signed by its own key", async () => {
  const t = setup(), d = device();
  await saved(t, d);
  const tries = [
    [{ origin: "https://lookalike.example" }, "another site's page"],
    [{ rpId: "lookalike.example" }, "made for another web address"],
    [{ flags: 0x01 }, "the device didn't check who it was"],
    [{ tamper: true }, "a signature that isn't the key's"],
    [{ type: "webauthn.create" }, "the wrong kind of answer"],
  ];
  for (const [how, why] of tries) {
    const options = await t.keys.signInOptions(RP);
    assert.equal((await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: d.get(options, how) })).ok, false, why);
  }
  const other = device();
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: other.get(await t.keys.signInOptions(RP)) }), { ok: false, why: "unknown" }, "a passkey never saved here");
  assert.equal(await t.keys.signInOptions("another-person.closedhand.ai"), null, "another web address has none");
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: { clientDataJSON: 42 } }), { ok: false, why: "refused" }, "nonsense is refused, not thrown");
});

test("saving checks the address, the person, the key's own id and that the key fits its algorithm", async () => {
  const t = setup(), d = device();
  const tries = [
    [{ origin: "https://lookalike.example" }, "another site's page"],
    [{ rpId: "lookalike.example" }, "made for another web address"],
    [{ flags: 0x41 }, "the device didn't check who it was"],
    [{ publicKey: crypto.generateKeyPairSync("ed25519").publicKey }, "an Ed25519 key called ES256"],
    [{ algorithm: -999 }, "an algorithm not asked for"],
  ];
  for (const [how, why] of tries) {
    t.keys.offer("session-a");
    const options = await t.keys.newOptions({ rpId: RP, session: "session-a" });
    assert.equal((await t.keys.save({ rpId: RP, origin: ORIGIN, session: "session-a", credential: d.create(options, how) })).ok, false, why);
  }
  t.keys.offer("session-a");
  const options = await t.keys.newOptions({ rpId: RP, session: "session-a" });
  const made = d.create(options);
  assert.equal((await t.keys.save({ rpId: RP, origin: ORIGIN, session: "session-a", credential: { ...made, id: device().id } })).ok, false, "an id that isn't the one the device made");
  assert.equal(t.conf.DASHBOARD_PASSKEYS, undefined, "nothing kept");
});

test("Ed25519 and RSA passkeys work as well as the usual kind", async () => {
  for (const type of ["ed25519", "rsa"]) {
    const t = setup(), d = device({ type });
    assert.deepEqual(await saved(t, d), { ok: true }, type);
    assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: d.get(await t.keys.signInOptions(RP)) }), { ok: true }, type);
  }
});

test("a new password retires every passkey; the same password hashed again keeps them", async () => {
  const t = setup(), d = device();
  await saved(t, d);
  const before = { ...t.pw };
  t.pw.storedHash = "s17:salt:hash-of-a-rehashed-password";
  await t.keys.carry(before, { ...t.pw });
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: d.get(await t.keys.signInOptions(RP)) }), { ok: true }, "carried over");
  t.pw.storedHash = "s17:salt:hash-of-a-new-password";
  assert.equal(await t.keys.signInOptions(RP), null, "the page goes back to the password");
  t.keys.offer("session-a");
  const stale = { challenge: (await t.keys.newOptions({ rpId: RP, session: "session-a" })).challenge, rpId: RP };
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: d.get(stale) }), { ok: false, why: "expired" });
  const fresh = device();
  await saved(t, fresh, "session-b");
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: d.get(await t.keys.signInOptions(RP)) }), { ok: false, why: "unknown" }, "so the device may forget it");
  assert.equal(t.conf.DASHBOARD_PASSKEYS.length, 1, "retired passkeys go as a new one is kept");
  t.pw.storedHash = "";
  assert.equal(await t.keys.signInOptions(RP), null, "with no password readable, no passkey signs in");
});

test("a device that counts its signatures never counts back", async () => {
  const t = setup(), d = device({ counts: true });
  await saved(t, d);
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: d.get(await t.keys.signInOptions(RP)) }), { ok: true });
  d.setCounter(0);
  assert.deepEqual(await t.keys.signIn({ rpId: RP, origin: ORIGIN, credential: d.get(await t.keys.signInOptions(RP)) }), { ok: false, why: "refused" }, "a copy of the passkey");
});

test("at most twenty passkeys are kept, the newest", async () => {
  const t = setup();
  const first = device();
  await saved(t, first);
  for (let i = 0; i < MAX_KEYS; i++) await saved(t, device());
  assert.equal(t.conf.DASHBOARD_PASSKEYS.length, MAX_KEYS);
  assert.ok(!t.conf.DASHBOARD_PASSKEYS.some((k) => k.id === first.id));
});

test("through the personal URL a passkey session counts as a password-and-code one, and only the code's session may save one", () => {
  const server = read("webapp/server.js");
  assert.match(server, /const STRONG_SESSIONS = new Set\(\[signInCode\.KIND, passkeys\.KIND\]\);/);
  assert.match(server, /if \(r\.ok && fromElsewhere\(req\) && !STRONG_SESSIONS\.has\(r\.kind\)\) return false;/);
  const code = server.slice(server.indexOf('app.post("/api/login/code", '), server.indexOf("// Passkeys (passkeys.js). The sign-in page"));
  assert.match(code, /_passkeys\.offer\(sessionTokenHash\(await startAdminSession\(req, res, \{ kind: signInCode\.KIND \}\)\)\);/);
  assert.match(server, /const \{ hashToken: sessionTokenHash \} = require\("\.\/dashboard-sessions"\);/);
  assert.equal(typeof require("../webapp/dashboard-sessions").hashToken, "function", "the hash the sessions table keeps");
  assert.match(code, /return res\.json\(\{ success: true, passkeyOffer: true \}\);/);
  const finish = server.slice(server.indexOf('app.post("/api/login/passkey/finish"'), server.indexOf('app.post("/api/login/passkey/new"'));
  assert.match(finish, /if \(lockedOut\(ip, req\)\)/, "the same lockout as the password");
  assert.match(finish, /noteWrongPassword\(ip, req\);/, "a refused passkey counts as a wrong try");
  assert.match(finish, /await startAdminSession\(req, res, \{ kind: passkeys\.KIND \}\);/);
  for (const route of ["/api/login/passkey/new", "/api/login/passkey/save"]) {
    const body = server.slice(server.indexOf(`app.post("${route}"`));
    assert.match(body.slice(0, 200), /if \(!\(await hasAdminSession\(req, res\)\)\) return res\.status\(401\)/, route + " needs the session");
  }
  assert.match(server, /await _passkeys\.carry\(\{ storedHash: stored \}, \{ storedHash: next \}\);/, "a password hashed again keeps its passkeys");
  assert.match(read("webapp/dashboard-sessions.js"), /const STRETCHES = new Set\(\["password", "password\+code", "passkey"\]\);/, "a passkey session stays signed in 30 days from its last use");
});

// The sign-in page in a browser that has passkeys: navigator.credentials
// stands in for the device.
function page({ replies, userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", get, create, platform = true, capabilities = null, notNow = null, front = true } = {}) {
  const script = [...read("webapp/views/login.html").matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const els = {}, posted = [], forgotten = [], stored = {};
  if (notNow) stored.ch_passkey_not_now = String(notNow);
  let went = null, focused = front;
  const onFocus = [];
  const el = (id) => els[id] ||= { id, style: {}, value: "", hidden: ["code-form", "reset-form", "passkey-card", "offer-card"].includes(id), textContent: "",
    classList: { _on: new Set(), contains(c) { return this._on.has(c); }, toggle(c, on) { on ? this._on.add(c) : this._on.delete(c); } },
    listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; }, focus() {}, removeAttribute() {}, requestSubmit() { this.listeners.submit({ preventDefault() {} }); } };
  const location = { origin: ORIGIN, search: "", hash: "", pathname: "/login" };
  Object.defineProperty(location, "href", { set(v) { went = v; } });
  const html = { classList: { _on: new Set(), add(c) { this._on.add(c); }, remove(c) { this._on.delete(c); } }, dataset: {} };
  function PublicKeyCredential() {}
  PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async () => platform;
  if (capabilities) PublicKeyCredential.getClientCapabilities = async () => capabilities;
  PublicKeyCredential.signalUnknownCredential = async (o) => { forgotten.push(o); };
  function AuthenticatorAttestationResponse() {}
  AuthenticatorAttestationResponse.prototype.getPublicKey = () => {};
  vm.runInNewContext(script, {
    URL, URLSearchParams, AbortController, location, Uint8Array,
    window: { addEventListener: (t, fn) => { if (t === "focus") onFocus.push(fn); } },
    atob, btoa, PublicKeyCredential, AuthenticatorAttestationResponse,
    setTimeout, setInterval: () => 0, Date,
    localStorage: { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } },
    navigator: { userAgent, credentials: { get: async (o) => get(o), create: async (o) => create(o) } },
    document: { getElementById: el, querySelector: () => ({ textContent: "" }), documentElement: html, visibilityState: "visible", hasFocus: () => focused },
    fetch: async (url, opts) => { posted.push([url, JSON.parse(opts.body)]); const r = replies.shift(); return { ok: r.ok !== false, json: async () => r.j }; },
  });
  return { el, posted, forgotten, stored, html, went: () => went, focus: () => { focused = true; onFocus.splice(0).forEach((fn) => fn()); } };
}
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const buf = (s) => new Uint8Array(Buffer.from(s)).buffer;

test("with a passkey at this web address, the sign-in page leads with it, and a press signs in", async () => {
  let asked = null;
  const p = page({
    replies: [{ j: { options: { challenge: "Y2hhbGxlbmdl", rpId: RP, userVerification: "required", timeout: 300000 } } }, { j: { options: { challenge: "bmV4dA", rpId: RP } } }, { j: { success: true } }],
    get: (o) => { asked = o; return { id: "a2V5", response: { clientDataJSON: buf("cd"), authenticatorData: buf("ad"), signature: buf("sig"), userHandle: buf("user") } }; },
  });
  assert.ok(p.html.classList._on.has("deciding"), "nothing shows for the moment it takes to ask");
  await tick();
  assert.deepEqual(p.posted[0], ["/api/login/passkey", {}]);
  assert.ok(!p.html.classList._on.has("deciding"));
  assert.equal(p.el("passkey-card").hidden, false);
  assert.equal(p.el("login-form").hidden, true, "the password is a tap away instead");
  assert.equal(p.el("hint").hidden, true);
  p.el("passkey-go").listeners.click();
  await tick();
  assert.equal(Buffer.from(asked.publicKey.challenge).toString(), "challenge");
  assert.equal(asked.publicKey.rpId, RP);
  assert.equal(asked.publicKey.userVerification, "required");
  assert.deepEqual(p.posted[1], ["/api/login/passkey", {}], "the next challenge is fetched at once, as each works once");
  assert.deepEqual(p.posted[2], ["/api/login/passkey/finish", { here: false, credential: { id: "a2V5", clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln", userHandle: "dXNlcg" } }]);
  assert.equal(p.went(), "/");
});

// 2026-12-30: signing in took a press of the button, then one of the device's own
// sheet. Where this browser has used its own passkey, the page asks as it opens.
const HERE = () => ({ j: { here: true, options: { challenge: "Y2g", rpId: RP } } });
const FACE = { id: "a2V5", authenticatorAttachment: "platform", response: { clientDataJSON: buf("cd"), authenticatorData: buf("ad"), signature: buf("sig"), userHandle: null } };
test("where this browser has used its own passkey, the page asks for Face ID as it opens", async () => {
  let asked = 0;
  const p = page({ replies: [HERE(), HERE(), { j: { success: true } }], get: () => { asked++; return FACE; } });
  await tick(10);
  assert.equal(asked, 1, "with no press");
  assert.equal(p.posted[2][1].here, true, "kept for next time");
  assert.equal(p.went(), "/");
});

test("it is asked only of the page in front, and only once", async () => {
  let asked = 0;
  const p = page({ front: false, replies: [HERE(), HERE(), { j: { success: true } }], get: () => { asked++; return FACE; } });
  await tick(10);
  assert.equal(asked, 0);
  p.focus(); p.focus();
  await tick(10);
  assert.equal(asked, 1);
  assert.equal(p.went(), "/");
});

test("a browser that won't ask unasked, or Face ID turned down, leaves the buttons and says nothing", async () => {
  let asked = 0;
  const p = page({ replies: [HERE(), HERE(), HERE(), { j: { success: true } }], get: () => { if (asked++) return FACE; const e = new Error("no"); e.name = "NotAllowedError"; throw e; } });
  await tick(10);
  assert.equal(asked, 1);
  assert.equal(p.el("passkey-card").hidden, false);
  assert.notEqual(p.el("passkey-err").style.display, "block");
  p.el("passkey-go").listeners.click();
  await tick(10);
  assert.equal(p.went(), "/", "the button signs in as before");
});

test("a press ends an ask the browser left waiting: the button asks again, the password takes over", async () => {
  const signals = [];
  const waits = (o) => new Promise((_, no) => { signals.push(o.signal); if (o.signal) o.signal.addEventListener("abort", () => no(Object.assign(new Error("x"), { name: "AbortError" }))); });
  let p = page({ replies: [HERE(), HERE(), HERE(), { j: { success: true } }], get: (o) => (signals.length ? FACE : waits(o)) });
  await tick(10);
  p.el("passkey-go").listeners.click();
  await tick(10);
  assert.ok(signals[0].aborted);
  assert.equal(p.went(), "/");
  signals.length = 0;
  p = page({ replies: [HERE(), HERE()], get: waits });
  await tick(10);
  p.el("passkey-skip").listeners.click();
  await tick(10);
  assert.ok(signals[0].aborted);
  assert.equal(p.el("login-form").hidden, false);
  assert.notEqual(p.el("passkey-err").style.display, "block");
});

test("only this device's own passkey is asked for unasked, and never by the page signing out leads to", () => {
  const server = read("webapp/server.js");
  assert.match(server, /here: !justOut && readCookie\(req, PASSKEY_HERE\) === "1"/);
  assert.match(server.slice(server.indexOf('app.post("/logout"')), /^[\s\S]{0,900}passkeyCookie\(req, res, JUST_OUT, 60\);/);
  assert.match(server, /if \(r\.why === "unknown"\) passkeyHereCookie\(req, res, false\);/);
});

test("a passkey this web address no longer keeps is forgotten by the device, and the password asked for", async () => {
  const p = page({
    replies: [{ j: { options: { challenge: "Y2g", rpId: RP } } }, { j: { options: { challenge: "Y2gy", rpId: RP } } }, { ok: false, j: { unknown: true, error: "That passkey no longer works here. Sign in with your password, then save a new one." } }],
    get: () => ({ id: "b2xk", response: { clientDataJSON: buf("cd"), authenticatorData: buf("ad"), signature: buf("sig"), userHandle: null } }),
  });
  await tick();
  p.el("passkey-go").listeners.click();
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(p.forgotten)), [{ rpId: RP, credentialId: "b2xk" }]);
  assert.equal(p.el("passkey-card").hidden, true);
  assert.equal(p.el("login-form").hidden, false);
  assert.equal(p.el("err").textContent, "That passkey no longer works here. Sign in with your password, then save a new one.");
});

test("turning down Face ID says nothing; Use your password instead shows the password", async () => {
  const p = page({
    replies: [{ j: { options: { challenge: "Y2g", rpId: RP } } }, { j: { options: { challenge: "Y2gy", rpId: RP } } }],
    get: () => { const e = new Error("cancelled"); e.name = "NotAllowedError"; throw e; },
  });
  await tick();
  p.el("passkey-go").listeners.click();
  await tick();
  assert.notEqual(p.el("passkey-err").style.display, "block", "no error for a choice they made");
  p.el("passkey-skip").listeners.click();
  assert.equal(p.el("login-form").hidden, false);
  assert.equal(p.el("hint").hidden, false, "with Forgot password under it");
});

test("with no passkey here the page is the password, as before", async () => {
  const p = page({ replies: [{ j: { none: true } }] });
  await tick();
  assert.equal(p.el("passkey-card").hidden, true);
  assert.equal(p.el("login-form").hidden, false);
  assert.ok(!p.html.classList._on.has("deciding"));
});

test("after the code, the page offers a passkey for next time, by the name the device knows it by", async () => {
  let made = null;
  const options = { challenge: "Y2g", rp: { id: RP, name: "Closedhand" }, user: { id: "dXNlcg", name: "Closedhand", displayName: "Closedhand" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { residentKey: "required", userVerification: "required" }, excludeCredentials: [{ type: "public-key", id: "b2xk" }], attestation: "none", timeout: 300000 };
  const p = page({
    replies: [{ j: { none: true } }, { j: { success: true, passkeyOffer: true } }, { j: { options } }, { j: { success: true } }],
    create: (o) => { made = o; return { id: "bmV3", response: { clientDataJSON: buf("cd"), getAuthenticatorData: () => buf("ad"), getPublicKey: () => buf("pk"), getPublicKeyAlgorithm: () => -7 } }; },
  });
  await tick();
  p.el("code").value = "123456"; p.el("code").listeners.input();
  await tick();
  assert.deepEqual(p.posted[2], ["/api/login/passkey/new", {}]);
  assert.equal(p.went(), null, "not signed in yet: the offer comes first");
  assert.equal(p.el("offer-card").hidden, false);
  assert.equal(p.el("code-form").hidden, true);
  assert.equal(p.el("offer-line").textContent, "Next time, Face ID or Touch ID signs you in, with no password or code.");
  assert.equal(p.el("offer-save").textContent, "Use Face ID or Touch ID", "the button says what it asks for (2026-12-08)");
  p.el("offer-save").listeners.click();
  await tick();
  assert.equal(Buffer.from(made.publicKey.user.id).toString(), "user");
  assert.equal(Buffer.from(made.publicKey.excludeCredentials[0].id).toString(), "old", "not a second one on the same device");
  assert.deepEqual(p.posted[3], ["/api/login/passkey/save", { here: false, credential: { id: "bmV3", clientDataJSON: "Y2Q", authenticatorData: "YWQ", publicKey: "cGs", publicKeyAlgorithm: -7 } }]);
  assert.equal(p.went(), "/");
  assert.deepEqual([...made.publicKey.hints], ["client-device"], "straight to this device's own lock, no chooser first");
});

test("Not now signs in and isn't asked again in this browser for a month; a device that can't make one isn't asked", async () => {
  const options = { challenge: "Y2g", rp: { id: RP }, user: { id: "dXNlcg" }, excludeCredentials: [] };
  const p = page({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", replies: [{ j: { none: true } }, { j: { success: true, passkeyOffer: true } }, { j: { options } }] });
  await tick();
  p.el("code").value = "123456"; p.el("code").listeners.input();
  await tick();
  assert.equal(p.el("offer-line").textContent, "Next time, Windows Hello signs you in, with no password or code.");
  assert.equal(p.el("offer-save").textContent, "Use Windows Hello");
  p.el("offer-skip").listeners.click();
  assert.equal(p.went(), "/");
  assert.ok(Number(p.stored.ch_passkey_not_now) > 0);

  const again = page({ notNow: Date.now() - 24 * 60 * 60 * 1000, replies: [{ j: { none: true } }, { j: { success: true, passkeyOffer: true } }, { j: { ok: true } }] });
  await tick();
  again.el("code").value = "123456"; again.el("code").listeners.input();
  await tick();
  assert.equal(again.went(), "/", "turned down yesterday: straight in");
  assert.deepEqual(again.posted[2], ["/api/login/passkey/new", { skip: "turned-down" }], "and this computer's log says why");
  assert.equal(again.posted.length, 3);

  const none = page({ platform: false, capabilities: { userVerifyingPlatformAuthenticator: false, passkeyPlatformAuthenticator: false, hybridTransport: false },
    replies: [{ j: { none: true } }, { j: { success: true, passkeyOffer: true } }, { j: { ok: true } }] });
  await tick();
  none.el("code").value = "123456"; none.el("code").listeners.input();
  await tick();
  assert.equal(none.went(), "/", "no Face ID, fingerprint, device lock or phone here");
  assert.deepEqual(none.posted[2], ["/api/login/passkey/new", { skip: "no-device" }]);
});

// The setup run of 2026-12-08: a Mac account with no Touch ID set up was
// never offered a passkey, and nothing said why. Where the device has no lock
// of its own, a phone keeps it, reached by the code the browser shows.
test("with no Touch ID or Face ID here, the offer is to keep the passkey on a phone", async () => {
  const options = { challenge: "Y2g", rp: { id: RP }, user: { id: "dXNlcg" }, excludeCredentials: [] };
  let made = null;
  const p = page({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15", platform: false,
    capabilities: { userVerifyingPlatformAuthenticator: false, passkeyPlatformAuthenticator: false, hybridTransport: true },
    create: (o) => { made = o; return { id: "bmV3", response: { clientDataJSON: buf("cd"), attestationObject: buf("ao"), authenticatorData: buf("ad"), getPublicKey: () => buf("pk"), getPublicKeyAlgorithm: () => -7 } }; },
    replies: [{ j: { none: true } }, { j: { success: true, passkeyOffer: true } }, { j: { options } }, { j: { success: true } }] });
  await tick();
  p.el("code").value = "123456"; p.el("code").listeners.input();
  await tick();
  assert.equal(p.el("offer-card").hidden, false);
  assert.equal(p.el("offer-line").textContent, "Next time, your phone signs you in, with no password or code.");
  assert.equal(p.el("offer-save").textContent, "Use your phone");
  p.el("offer-save").listeners.click();
  await tick();
  assert.deepEqual([...made.publicKey.hints], ["hybrid"], "straight to the code to scan");

  const touch = page({ capabilities: { userVerifyingPlatformAuthenticator: true, hybridTransport: true }, replies: [{ j: { none: true } }, { j: { success: true, passkeyOffer: true } }, { j: { options } }] });
  await tick();
  touch.el("code").value = "123456"; touch.el("code").listeners.input();
  await tick();
  assert.equal(touch.el("offer-line").textContent, "Next time, Face ID or Touch ID signs you in, with no password or code.", "its own lock first");
});

test("a passkey offered or not is told in this computer's log, and a reset from elsewhere offers one again", () => {
  const server = read("webapp/server.js");
  assert.match(server, /signInRecord\(`passkey not offered: \$\{PASSKEY_SKIPS\[skip\]\}`, req\);/);
  assert.match(server, /if \(!Object\.prototype\.hasOwnProperty\.call\(PASSKEY_SKIPS, skip\)\) return res\.status\(400\)/, "only the fixed reasons reach the log");
  assert.match(server, /signInRecord\("passkey offered", req\);/);
  assert.match(server, /if \(fromElsewhere\(req\)\) _passkeys\.offer\(sessionTokenHash\(token\)\);/);
  assert.match(server, /return res\.json\(\{ success: true, passkeyOffer: fromElsewhere\(req\) \}\);/);
  assert.match(read("webapp/views/login.html"), /if \(r\.ok\) return r\.j\.passkeyOffer \? offerPasskey\(\) : signedIn\(\);/);
});

test("passkey sign-in is public by design, and the page names it as people know it", () => {
  const gate = read("scripts/test-api-before-gate.js");
  assert.match(gate, /"\/api\/login\/passkey",/);
  assert.match(gate, /"\/api\/login\/passkey\/finish",/);
  const html = read("webapp/views/login.html");
  assert.match(html, />Sign in with a passkey</);
  assert.doesNotMatch(html, />Save a passkey</, "what it asks for, not what it makes");
  assert.match(html, />Use your password instead</);
});

// 2026-12-08: on a Mac, "Save a passkey" brought up macOS saying iCloud
// Keychain must be on, and the page said nothing after it.
test("on a Mac the button is Touch ID, and Safari refusing for iCloud Keychain says what to do", async () => {
  const options = { challenge: "Y2g", rp: { id: RP }, user: { id: "dXNlcg" }, excludeCredentials: [] };
  const p = page({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
    capabilities: { userVerifyingPlatformAuthenticator: true, passkeyPlatformAuthenticator: true, hybridTransport: true },
    create: () => { const e = new Error("iCloud Keychain is off"); e.name = "NotAllowedError"; throw e; },
    replies: [{ j: { none: true } }, { j: { success: true, passkeyOffer: true } }, { j: { options } }] });
  await tick();
  p.el("code").value = "123456"; p.el("code").listeners.input();
  await tick();
  assert.equal(p.el("offer-line").textContent, "Next time, Touch ID signs you in, with no password or code.");
  assert.equal(p.el("offer-save").textContent, "Use Touch ID");
  p.el("offer-save").listeners.click();
  await tick();
  assert.equal(p.el("offer-err").textContent, "Safari keeps passkeys in iCloud Keychain. If it's off, turn it on in System Settings, or choose Not now.");
  assert.equal(p.went(), null, "still there to choose Not now");
});

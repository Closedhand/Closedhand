// Passkeys for signing in to the dashboard: Face ID, Touch ID or a device's
// own lock in place of the password and a code (WebAuthn). The computer
// running Closedhand checks them itself, as it checks the password; nothing
// goes through closedhand.com. Saving one is offered only in the minutes
// after a sign-in with the password and the code, and through the personal
// URL a passkey sign-in counts as that sign-in does (server.js
// hasAdminSession).
//
// The device keeps the private key, and iCloud Keychain or the like carries
// it to the person's other devices. Closedhand keeps the public key, the web
// address it was made for and a fingerprint of the password it was made
// under, in the runtime settings. A new password, set any way at all,
// retires every passkey made before it, as it ends every session, so Forgot
// password is the way to shut out a lost phone.
//
// No library: the browser gives the public key itself (getPublicKey(), as
// SPKI), so nothing here reads CBOR, and Node's crypto checks each
// signature. Only "none" attestation is asked for, since which make of
// device made a passkey changes nothing here.
const crypto = require("crypto");
const { passwordFingerprint } = require("./dashboard-sessions");

const KIND = "passkey"; // the session kind a passkey sign-in makes (dashboard-sessions.js)
const CONF = "DASHBOARD_PASSKEYS";
const USER_CONF = "DASHBOARD_PASSKEY_USER";
const CHALLENGE_MS = 5 * 60 * 1000;
const OFFER_MS = 10 * 60 * 1000;
const MAX_OPEN = 100;
const MAX_KEYS = 20;
// COSE algorithm numbers the browser may pick from, and the key each needs.
const ALGS = {
  "-7": { hash: "sha256", fits: (k) => k.asymmetricKeyType === "ec" && (k.asymmetricKeyDetails || {}).namedCurve === "prime256v1" },
  "-8": { hash: null, fits: (k) => k.asymmetricKeyType === "ed25519" },
  "-257": { hash: "sha256", fits: (k) => k.asymmetricKeyType === "rsa" },
};
// Authenticator data flags: the person was there, the device checked who
// they are (Face ID, a fingerprint, the passcode), and a new key follows.
const UP = 0x01, UV = 0x04, AT = 0x40;

const b64 = (buf) => Buffer.from(buf).toString("base64url");
const unb64 = (s) => Buffer.from(typeof s === "string" ? s : "", "base64url");
const sha256 = (b) => crypto.createHash("sha256").update(b).digest();

function readAuthData(buf) {
  if (buf.length < 37) return null;
  const out = { rpIdHash: buf.subarray(0, 32), flags: buf[32], counter: buf.readUInt32BE(33) };
  if (out.flags & AT) {
    if (buf.length < 55) return null;
    const len = buf.readUInt16BE(53);
    if (buf.length < 55 + len) return null;
    out.credentialId = buf.subarray(55, 55 + len);
  }
  return out;
}
function readClientData(buf) {
  try { const j = JSON.parse(buf.toString("utf8")); return j && typeof j === "object" ? j : null; } catch (_) { return null; }
}
const REFUSED = { ok: false, why: "refused" };
const EXPIRED = { ok: false, why: "expired" };

// getConf: a strict read of the runtime settings, throwing when they can't be
// read, so a passing database hiccup is never taken for "no passkey here".
// password(): resolves { envPassword, storedHash }, as for dashboard-sessions.js.
function createPasskeys({ getConf, setConf, password, now = () => Date.now() }) {
  const open = new Map(); // challenge -> { use: "get" | "create", until, session }
  const offers = new Map(); // hash of a session token -> until when it may save a passkey

  function sweep() {
    for (const [k, c] of open) if (c.until <= now()) open.delete(k);
    for (const [k, until] of offers) if (until <= now()) offers.delete(k);
  }
  function newChallenge(use, session) {
    sweep();
    while (open.size >= MAX_OPEN) open.delete(open.keys().next().value);
    const challenge = b64(crypto.randomBytes(32));
    open.set(challenge, { use, until: now() + CHALLENGE_MS, session });
    return challenge;
  }
  // Each challenge works once, for what it was made for.
  function takeChallenge(clientData, use, session) {
    const key = typeof clientData.challenge === "string" ? clientData.challenge : "";
    const c = open.get(key);
    if (!c || c.until <= now() || c.use !== use || (use === "create" && c.session !== session)) return false;
    open.delete(key);
    return true;
  }
  async function keys() {
    const list = await getConf(CONF);
    return Array.isArray(list) ? list.map((k) => ({ ...k })) : [];
  }
  async function fingerprint() {
    return passwordFingerprint(await password());
  }

  // Options for navigator.credentials.get, or null when no passkey works at
  // this web address. Any passkey of the person's will do (allowCredentials
  // stays empty), so the device offers whichever it holds.
  async function signInOptions(rpId) {
    const fp = await fingerprint();
    if (!fp || !(await keys()).some((k) => k.rpId === rpId && k.fp === fp)) return null;
    return { challenge: newChallenge("get"), rpId, allowCredentials: [], userVerification: "required", timeout: CHALLENGE_MS };
  }

  // { ok: true }, or { ok: false, why }: "expired" (ask for new options),
  // "unknown" (this passkey isn't kept here, or a new password retired it,
  // so the device may forget it) or "refused".
  async function signIn({ rpId, origin, credential }) {
    const c = credential && typeof credential === "object" ? credential : {};
    const clientDataJSON = unb64(c.clientDataJSON), authData = unb64(c.authenticatorData);
    const cd = readClientData(clientDataJSON), ad = readAuthData(authData);
    if (!cd || cd.type !== "webauthn.get") return REFUSED;
    if (!takeChallenge(cd, "get")) return EXPIRED;
    if (cd.origin !== origin || !ad || !ad.rpIdHash.equals(sha256(rpId)) || !(ad.flags & UP) || !(ad.flags & UV)) return REFUSED;
    const fp = await fingerprint();
    if (!fp) return REFUSED;
    const list = await keys();
    const key = list.find((k) => k.id === c.id && k.rpId === rpId && k.fp === fp);
    if (!key) return { ok: false, why: "unknown" };
    if (c.userHandle && c.userHandle !== (await getConf(USER_CONF))) return REFUSED;
    let good = false;
    try {
      const alg = ALGS[String(key.alg)];
      good = crypto.verify(alg.hash, Buffer.concat([authData, sha256(clientDataJSON)]),
        crypto.createPublicKey({ key: unb64(key.publicKey), format: "der", type: "spki" }), unb64(c.signature));
    } catch (_) { good = false; }
    if (!good) return REFUSED;
    // A device that counts its signatures never counts back: one that does
    // is a copy. Passkeys that sync between devices always say 0.
    if (key.counter && ad.counter <= key.counter) return REFUSED;
    key.counter = ad.counter;
    key.used = new Date(now()).toISOString();
    await setConf({ [CONF]: list }).catch(() => {});
    return { ok: true };
  }

  // The minutes after a sign-in with the password and the code, when that
  // session may save a passkey.
  function offer(session) {
    offers.set(session, now() + OFFER_MS);
  }
  function offered(session) {
    sweep();
    return !!session && (offers.get(session) || 0) > now();
  }

  // Options for navigator.credentials.create, or null when this session may
  // not save a passkey now.
  async function newOptions({ rpId, session }) {
    if (!offered(session)) return null;
    let user = await getConf(USER_CONF);
    if (!user) {
      user = b64(crypto.randomBytes(16));
      await setConf({ [USER_CONF]: user });
    }
    const fp = await fingerprint();
    const exclude = (await keys()).filter((k) => k.rpId === rpId && k.fp === fp).map((k) => ({ type: "public-key", id: k.id }));
    return {
      challenge: newChallenge("create", session),
      rp: { id: rpId, name: "Closedhand" },
      user: { id: user, name: "Closedhand", displayName: "Closedhand" },
      pubKeyCredParams: Object.keys(ALGS).map((alg) => ({ type: "public-key", alg: Number(alg) })),
      authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
      excludeCredentials: exclude,
      attestation: "none",
      timeout: CHALLENGE_MS,
    };
  }

  async function save({ rpId, origin, session, credential }) {
    if (!offered(session)) return EXPIRED;
    const c = credential && typeof credential === "object" ? credential : {};
    const clientDataJSON = unb64(c.clientDataJSON), authData = unb64(c.authenticatorData);
    const cd = readClientData(clientDataJSON), ad = readAuthData(authData);
    if (!cd || cd.type !== "webauthn.create") return REFUSED;
    if (!takeChallenge(cd, "create", session)) return EXPIRED;
    if (cd.origin !== origin || !ad || !ad.rpIdHash.equals(sha256(rpId)) || !(ad.flags & UP) || !(ad.flags & UV)) return REFUSED;
    if (!ad.credentialId || !ad.credentialId.length || b64(ad.credentialId) !== c.id) return REFUSED;
    const alg = ALGS[String(c.publicKeyAlgorithm)];
    let key = null;
    try { key = crypto.createPublicKey({ key: unb64(c.publicKey), format: "der", type: "spki" }); } catch (_) { key = null; }
    if (!alg || !key || !alg.fits(key)) return REFUSED;
    const fp = await fingerprint();
    if (!fp) return REFUSED;
    // Passkeys a new password retired go as this one is kept.
    const kept = (await keys()).filter((k) => k.fp === fp && k.id !== c.id);
    const at = new Date(now()).toISOString();
    kept.push({ id: c.id, publicKey: b64(key.export({ format: "der", type: "spki" })), alg: Number(c.publicKeyAlgorithm), rpId, fp, counter: ad.counter, added: at, used: null });
    await setConf({ [CONF]: kept.slice(-MAX_KEYS) });
    offers.delete(session);
    return { ok: true };
  }

  // The stored password was hashed again at a higher cost: the same
  // password, so its passkeys carry on under its new fingerprint.
  async function carry(before, after) {
    const from = passwordFingerprint(before), to = passwordFingerprint(after);
    if (!from || !to || from === to) return;
    const list = await keys();
    if (!list.some((k) => k.fp === from)) return;
    for (const k of list) if (k.fp === from) k.fp = to;
    await setConf({ [CONF]: list });
  }

  return { signInOptions, signIn, offer, offered, newOptions, save, carry };
}

module.exports = { createPasskeys, KIND, CHALLENGE_MS, OFFER_MS, MAX_KEYS };

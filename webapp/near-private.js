// near-private.js: NEAR AI private inference, for any connection whose
// provider is NEAR AI (cloud-api.near.ai). Vendored byte-identically into
// lib/ and webapp/ (scripts/check-vendored-identical.js); model-wire.js sends
// a NEAR request through complete() instead of fetch.
//
// Nothing is sent to NEAR AI until it has proven, on the connection the request
// will travel over or an earlier one that ended at the same TLS key, that:
//   - its gateway runs in an Intel TDX enclave whose quote verifies against
//     Intel's collateral (@phala/dcap-qvl), at an accepted TCB status, not in
//     debug mode, with the measured configuration and event log it reports;
//   - that quote binds a fresh nonce Closedhand chose and the certificate of
//     this TLS connection, so the connection ends inside the gateway's enclave;
//   - every model enclave offered for the model passes the same quote checks,
//     or the same checks on AMD SEV-SNP where it runs there (verifySnpDefault
//     below), and NVIDIA's GPU attestation (NRAS) for the same nonce;
//   - where a model enclave runs NEAR's compose manager, everything it has
//     deployed there is a file published in NEAR's public repository
//     (checkDeployments below).
// Each request is then encrypted end to end to the model enclave's key from
// that proof (NEAR's E2EE v2: X25519, HKDF-SHA256, XChaCha20-Poly1305), with
// tools and tool calls included, so the gateway relays only ciphertext; the
// reply is encrypted to a key made for that one request. Finally the reply's
// signature is checked over the exact bytes sent and received, against the
// signer the proof named. Any check that fails stops the request, and the
// person is told so in one plain sentence; the details go to the log.
// One request is not encrypted that way: a web search, which the gateway has
// to read to run (webSearch below), and which holds only the search's words.
//
// The TLS key of every new connection is read from the connection itself. A key
// already proven is trusted for a day (PROOF_REUSE_MS below); any other is
// proven first.

const crypto = require("crypto");
const tls = require("tls");
const https = require("https");
const fs = require("fs");
const path = require("path");
const { StringDecoder } = require("string_decoder");
const hexBytes = (v) => Buffer.from(String(v || "").replace(/^0x/i, ""), "hex");
const sha = (alg, ...parts) => { const h = crypto.createHash(alg); for (const p of parts) h.update(p); return h.digest(); };
const parsed = (v) => (typeof v === "string" ? JSON.parse(v) : v);

// --- E2EE v2 ------------------------------------------------------------------

// HChaCha20 (draft-irtf-cfrg-xchacha, 2.2): the subkey for XChaCha20.
const rotl = (v, c) => (v << c) | (v >>> (32 - c));
function hchacha20(key, nonce16) {
  const s = new Uint32Array(16);
  s[0] = 0x61707865; s[1] = 0x3320646e; s[2] = 0x79622d32; s[3] = 0x6b206574;
  for (let i = 0; i < 8; i++) s[4 + i] = key.readUInt32LE(i * 4);
  for (let i = 0; i < 4; i++) s[12 + i] = nonce16.readUInt32LE(i * 4);
  const qr = (a, b, c, d) => {
    s[a] += s[b]; s[d] = rotl(s[d] ^ s[a], 16); s[c] += s[d]; s[b] = rotl(s[b] ^ s[c], 12);
    s[a] += s[b]; s[d] = rotl(s[d] ^ s[a], 8); s[c] += s[d]; s[b] = rotl(s[b] ^ s[c], 7);
  };
  for (let i = 0; i < 10; i++) {
    qr(0, 4, 8, 12); qr(1, 5, 9, 13); qr(2, 6, 10, 14); qr(3, 7, 11, 15);
    qr(0, 5, 10, 15); qr(1, 6, 11, 12); qr(2, 7, 8, 13); qr(3, 4, 9, 14);
  }
  const out = Buffer.alloc(32);
  [0, 1, 2, 3, 12, 13, 14, 15].forEach((w, i) => out.writeUInt32LE(s[w], i * 4));
  return out;
}
// XChaCha20-Poly1305: HChaCha20 subkey, then ChaCha20-Poly1305 (IETF) with
// four zero bytes and the nonce's last eight. Returns ciphertext || tag.
function xchachaSeal(key, nonce, plaintext, aad) {
  const c = crypto.createCipheriv("chacha20-poly1305", hchacha20(key, nonce.subarray(0, 16)),
    Buffer.concat([Buffer.alloc(4), nonce.subarray(16, 24)]), { authTagLength: 16 });
  if (aad) c.setAAD(aad, { plaintextLength: plaintext.length });
  return Buffer.concat([c.update(plaintext), c.final(), c.getAuthTag()]);
}
function xchachaOpen(key, nonce, sealed, aad) {
  if (sealed.length < 16) throw new Error("ciphertext too short");
  const d = crypto.createDecipheriv("chacha20-poly1305", hchacha20(key, nonce.subarray(0, 16)),
    Buffer.concat([Buffer.alloc(4), nonce.subarray(16, 24)]), { authTagLength: 16 });
  if (aad) d.setAAD(aad, { plaintextLength: sealed.length - 16 });
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
}

// Ed25519 public key to X25519 (libsodium's crypto_sign_ed25519_pk_to_curve25519):
// u = (1 + y) / (1 - y) mod p.
const P = 2n ** 255n - 19n;
function modpow(b, e) { let r = 1n; b %= P; while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; } return r; }
function edToX25519(edPub) {
  if (!Buffer.isBuffer(edPub) || edPub.length !== 32) throw new Error("an Ed25519 public key is 32 bytes");
  const y = BigInt("0x" + Buffer.from(edPub).reverse().toString("hex")) & ((1n << 255n) - 1n);
  if (y >= P) throw new Error("not an Ed25519 public key");
  const d = (1n - y + P) % P;
  if (d === 0n) throw new Error("not an Ed25519 public key");
  return Buffer.from((((1n + y) * modpow(d, P - 2n)) % P).toString(16).padStart(64, "0"), "hex").reverse();
}

const SPKI_X25519 = Buffer.from("302a300506032b656e032100", "hex");
const PKCS8_X25519 = Buffer.from("302e020100300506032b656e04220420", "hex");
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
const x25519Public = (raw) => crypto.createPublicKey({ key: Buffer.concat([SPKI_X25519, raw]), format: "der", type: "spki" });
const x25519Private = (raw) => crypto.createPrivateKey({ key: Buffer.concat([PKCS8_X25519, raw]), format: "der", type: "pkcs8" });
const ed25519Public = (raw) => crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: "der", type: "spki" });
const fieldKey = (shared) => Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.alloc(0), "ed25519_encryption", 32));

// A key pair for one request: its Ed25519 public key goes to NEAR AI, which
// encrypts the reply to the matching X25519 key; the secret never leaves here.
function clientKeys() {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  const secret = crypto.createHash("sha512").update(Buffer.from(jwk.d, "base64url")).digest().subarray(0, 32);
  secret[0] &= 248; secret[31] &= 127; secret[31] |= 64;
  return { publicHex: Buffer.from(jwk.x, "base64url").toString("hex"), x25519Secret: Buffer.from(secret) };
}

// One field, for a recipient's Ed25519 public key: hex of
// [ephemeral X25519 public key (32)][nonce (24)][ciphertext + tag].
function seal(text, recipientEdPub) {
  const eph = crypto.generateKeyPairSync("x25519");
  const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: x25519Public(edToX25519(recipientEdPub)) });
  const nonce = crypto.randomBytes(24);
  const ephPub = eph.publicKey.export({ format: "der", type: "spki" }).subarray(SPKI_X25519.length);
  return Buffer.concat([ephPub, nonce, xchachaSeal(fieldKey(shared), nonce, Buffer.from(String(text), "utf8"))]).toString("hex");
}
function open(hex, x25519Secret) {
  if (typeof hex !== "string" || !/^[0-9a-f]+$/i.test(hex) || hex.length % 2) throw new Error("an encrypted field is hex");
  const data = Buffer.from(hex, "hex");
  if (data.length < 32 + 24 + 16) throw new Error("an encrypted field is too short");
  const shared = crypto.diffieHellman({ privateKey: x25519Private(x25519Secret), publicKey: x25519Public(data.subarray(0, 32)) });
  return xchachaOpen(fieldKey(shared), data.subarray(32, 56), data.subarray(56)).toString("utf8");
}

// The request with every sensitive field encrypted, as NEAR AI's E2EE with
// X-Encrypt-All-Fields takes it: message content (text parts joined; a
// picture or sound part is refused, since the field format carries text),
// reasoning, names, refusals, tool calls, tool definitions and tool_choice.
// A message's content as NEAR's proxy reads it once opened: text that parses
// as a JSON array becomes the message's parts (inference-proxy encryption.rs),
// so a message with pictures goes as its parts serialized whole, and text that
// would read as parts goes as one text part.
function privateContent(content) {
  if (Array.isArray(content) && content.some((p) => p && p.type !== "text")) return JSON.stringify(content.filter(Boolean));
  const text = Array.isArray(content) ? content.map((p) => p?.text || "").join("\n\n") : content;
  if (typeof text !== "string") return text;
  try { if (Array.isArray(JSON.parse(text))) return JSON.stringify([{ type: "text", text }]); } catch { /* plain text */ }
  return text;
}
function encryptRequest(body, modelEdPub) {
  const enc = (v) => (typeof v === "string" ? seal(v, modelEdPub) : v);
  const out = { ...body, messages: (body.messages || []).map((m) => {
    const msg = { ...m, content: privateContent(m.content) };
    for (const f of ["content", "reasoning_content", "reasoning", "name", "refusal"]) if (typeof msg[f] === "string") msg[f] = enc(msg[f]);
    if (Array.isArray(msg.tool_calls)) msg.tool_calls = msg.tool_calls.map((tc) => ({ ...tc, function: { ...tc.function, name: enc(tc.function?.name), arguments: enc(tc.function?.arguments) } }));
    return msg;
  }) };
  if (Array.isArray(body.tools)) out.tools = body.tools.map((t) => ({ ...t, function: {
    ...t.function, name: enc(t.function?.name), description: enc(t.function?.description),
    ...(t.function?.parameters !== undefined ? { parameters: seal(JSON.stringify(t.function.parameters), modelEdPub) } : {}),
  } }));
  if (body.tool_choice && typeof body.tool_choice === "object" && body.tool_choice.function?.name) {
    out.tool_choice = { ...body.tool_choice, function: { ...body.tool_choice.function, name: enc(body.tool_choice.function.name) } };
  }
  return out;
}
// A picture request: only the description is private (NEAR's proxy opens
// "prompt" for the images endpoint and seals each picture and revised prompt
// in its reply, inference-proxy encryption.rs).
function encryptImageRequest(body, modelEdPub) {
  return { ...body, prompt: seal(body.prompt, modelEdPub) };
}
function decryptImageResponse(json, x25519Secret) {
  const dec = (v) => (typeof v === "string" && v ? open(v, x25519Secret) : v);
  return { ...json, data: (json.data || []).map((d) => ({ ...d, b64_json: dec(d.b64_json), revised_prompt: dec(d.revised_prompt) })) };
}
function decryptResponse(json, x25519Secret) {
  const dec = (v) => (typeof v === "string" && v ? open(v, x25519Secret) : v);
  return { ...json, choices: (json.choices || []).map((c) => {
    const msg = { ...(c.message || {}) };
    for (const f of ["content", "reasoning_content", "reasoning", "refusal"]) msg[f] = dec(msg[f]);
    if (Array.isArray(msg.tool_calls)) msg.tool_calls = msg.tool_calls.map((tc) => ({ ...tc, function: { ...tc.function, name: dec(tc.function?.name), arguments: dec(tc.function?.arguments) } }));
    return { ...c, message: msg };
  }) };
}
// One piece of a reply that comes as it is written: NEAR's proxy seals every
// string a piece carries on its own (a few words of the answer or of its
// reasoning, a tool's name, a stretch of its arguments).
function decryptPiece(json, x25519Secret) {
  const dec = (v) => (typeof v === "string" && v ? open(v, x25519Secret) : v);
  return { ...json, choices: (json.choices || []).map((c) => {
    if (!c.delta) return c;
    const delta = { ...c.delta };
    for (const f of ["content", "reasoning_content", "reasoning", "refusal"]) if (f in delta) delta[f] = dec(delta[f]);
    if (Array.isArray(delta.tool_calls)) delta.tool_calls = delta.tool_calls.map((tc) => (tc.function ? { ...tc, function: { ...tc.function,
      ...("name" in tc.function ? { name: dec(tc.function.name) } : {}), ...("arguments" in tc.function ? { arguments: dec(tc.function.arguments) } : {}) } } : tc));
    return { ...c, delta };
  }) };
}

// --- The proof ------------------------------------------------------------------


// TCB statuses accepted: current, or needing only software hardening or a
// configuration change. Out of date or revoked platforms are refused (the
// verifier itself refuses revoked ones).
const ACCEPTED_TCB = ["UpToDate", "SWHardeningNeeded", "ConfigurationNeeded", "ConfigurationAndSWHardeningNeeded"];

function replayRtmr3(eventLog) {
  let rtmr3 = Buffer.alloc(48);
  for (const event of parsed(eventLog) || []) {
    if (event.imr !== 3) continue;
    const type = Buffer.alloc(4);
    type.writeUInt32LE(event.event_type);
    const digest = sha("sha384", type, ":", Buffer.from(String(event.event), "utf8"), ":", hexBytes(event.event_payload));
    if (event.digest && !hexBytes(event.digest).equals(digest)) throw new Error(`event ${event.event} does not match its digest`);
    rtmr3 = sha("sha384", rtmr3, digest);
  }
  return rtmr3;
}

// One NEAR report (the gateway's or a model's), per NEAR's quote, nonce and
// signer rules. `td` comes from the verified quote, and an SEV-SNP enclave's
// report data and compose hash from its verified report, never from the HTTP
// fields. A dstack attestation, where there is one, is the evidence (a TDX one
// carries its quote), never passed over for the Intel quote beside it.
async function checkReport(report, nonceHex, verifyQuote, peerSpkiHex, verifySnp = deps.verifySnp) {
  if (!report || report.signing_algo !== "ed25519") throw new Error("the report is not for ed25519");
  const dstack = report.dstack_attestation == null ? null : decodeDstack(report.dstack_attestation);
  const snp = dstack?.platform === "sev-snp" ? await verifySnp(dstack) : null;
  let td = null;
  if (!snp) {
    const quoted = await verifyQuote(dstack ? dstack.quote : hexBytes(report.intel_quote));
    if (!ACCEPTED_TCB.includes(quoted.status)) throw new Error(`TCB status ${quoted.status} is not accepted`);
    td = quoted.td;
    if (Buffer.from(td.tdAttributes)[0] & 1) throw new Error("the enclave is in debug mode");
  }
  const identity = hexBytes(report.signing_address);
  if (identity.length !== 32) throw new Error("the signing identity is not an Ed25519 key");
  const fingerprint = report.tls_cert_fingerprint;
  if (peerSpkiHex !== undefined && String(fingerprint || "").toLowerCase() !== peerSpkiHex.toLowerCase()) throw new Error(DISOWNED);
  const bound = fingerprint ? sha("sha256", identity, hexBytes(fingerprint)) : Buffer.concat([identity, Buffer.alloc(32 - identity.length)]);
  if (!Buffer.from(snp ? snp.reportData : td.reportData).equals(Buffer.concat([bound, hexBytes(nonceHex)]))) throw new Error("the quote does not bind the signer and nonce");
  if (String(report.request_nonce || "").toLowerCase() !== nonceHex.toLowerCase()) throw new Error("the echoed nonce differs");
  const compose = parsed(report.info?.tcb_info)?.app_compose;
  if (typeof compose !== "string") throw new Error("the measured configuration is missing");
  if (snp) {
    if (!sha("sha256", Buffer.from(compose, "utf8")).equals(snp.composeHash)) throw new Error("the launch configuration's compose hash does not match the configuration");
    return { address: identity.toString("hex"), algo: "ed25519", measured: snp.measured, ...(snp.unread ? { unread: true } : {}) };
  }
  if (!Buffer.from(td.mrConfigId).equals(Buffer.concat([Buffer.from([1]), sha("sha256", Buffer.from(compose, "utf8")), Buffer.alloc(15)]))) throw new Error("MRCONFIGID does not match the configuration");
  if (!replayRtmr3(report.event_log).equals(Buffer.from(td.rtMr3))) throw new Error("the event log does not match RTMR3");
  return { address: identity.toString("hex"), algo: "ed25519", measured: measuredOf(td) };
}

// An enclave's measurements, its instance included (RTMR3 measures it), so
// two quotes that agree on them come from the same enclave.
const measuredOf = (td) => ["mrTd", "rtMr0", "rtMr1", "rtMr2", "rtMr3", "mrConfigId"].map((k) => (td[k] ? Buffer.from(td[k]).toString("hex") : "")).join(":");

// --- AMD SEV-SNP enclaves ---------------------------------------------------------
//
// An enclave may run on AMD SEV-SNP rather than Intel TDX (dstack 0.6; NEAR AI's
// DeepSeek V4.1 Flash 1214 does, from December 2026). Its report then carries
// dstack's attestation (`dstack_attestation`) and no Intel quote, and it is
// checked as NEAR AI's own gateway checks one (nearai/cloud-api,
// docs/security/dstack-model-attestation.md; ported from nearai/nearai-cloud-verifier
// ts/snp_verifier.ts, MIT):
//   - the report is signed by its chip's key (VCEK), which AMD's ASK signs,
//     which AMD's root key (ARK, pinned below) signs, each certificate in date
//     and the ASK not on AMD's current revocation list;
//   - that VCEK is for this very chip at this very firmware, and the firmware
//     is at least the floor below in its reported, committed and launch versions;
//   - no debugging, no migration agent, VMPL 0, signed by an unmasked VCEK;
//   - HOST_DATA binds dstack's launch configuration, whose compose hash is the
//     SHA-256 of the configuration the report shows (checkReport);
//   - the report data the chip signed is what dstack reports, and it binds the
//     signer and nonce as a TDX quote's does (checkReport).
// A dstack attestation that is present decides: a bad one is never passed over
// for the Intel quote. Only AMD's Turin CPUs with a firmware floor known here
// are accepted, as on NEAR AI's gateway; any other refuses the enclave.

// AMD's ASK and ARK for Turin, as AMD's key server gives them
// (kdsintf.amd.com/vcek/v1/Turin/cert_chain, the same as NEAR AI pins).
const TURIN_CHAIN = `-----BEGIN CERTIFICATE-----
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
-----END CERTIFICATE-----
-----BEGIN CERTIFICATE-----
MIIGYzCCBBKgAwIBAgIDAwAAMEYGCSqGSIb3DQEBCjA5oA8wDQYJYIZIAWUDBAIC
BQChHDAaBgkqhkiG9w0BAQgwDQYJYIZIAWUDBAICBQCiAwIBMKMDAgEBMHsxFDAS
BgNVBAsMC0VuZ2luZWVyaW5nMQswCQYDVQQGEwJVUzEUMBIGA1UEBwwLU2FudGEg
Q2xhcmExCzAJBgNVBAgMAkNBMR8wHQYDVQQKDBZBZHZhbmNlZCBNaWNybyBEZXZp
Y2VzMRIwEAYDVQQDDAlBUkstVHVyaW4wHhcNMjMwNTE1MjAwMzEyWhcNNDgwNTE1
MjAwMzEyWjB7MRQwEgYDVQQLDAtFbmdpbmVlcmluZzELMAkGA1UEBhMCVVMxFDAS
BgNVBAcMC1NhbnRhIENsYXJhMQswCQYDVQQIDAJDQTEfMB0GA1UECgwWQWR2YW5j
ZWQgTWljcm8gRGV2aWNlczESMBAGA1UEAwwJQVJLLVR1cmluMIICIjANBgkqhkiG
9w0BAQEFAAOCAg8AMIICCgKCAgEAwaAriB7EIuVc4ZB1wD3YfDxL+9eyS7+izm0J
j3W772NINCWl8Bj3w/JD2ZjmbRxWdIq/4d9iarCKorXloJUB1jRdgxqccTx1aOoi
g4+2w1XhVVJT7K457wT5ZLNJgQaxqa9Etkwjd6+9sOhlCDE9l43kQ0R2BikVJa/u
yyVOSwEk5w5tXKOuG9jvq6QtAMJasW38wlqRDaKEGtZ9VUgGon27ZuL4sTJuC/az
z9/iQBw8kEilzOl95AiTkeY5jSEBDWbAqnZk5qlM7kISKG20kgQm14mhNKDI2p2o
ua+zuAG7i52epoRF2GfU0TYk/yf+vCNB2tnechFQuP2e8bLk95ZdqPi9/UWw4JXj
tdEA4u2JYplSSUPQVAXKt6LVqujtJcM59JKr2u0XQ75KwxcMp15gSXhBfInvPAwu
AY4dEwwGqT8oIg4esPHwEsmChhYeDIxPG9R4fx9O0q6p8Gb+HXlTiS47P9YNeOpi
dOUKzDl/S1OvyhDtSL8LJc24QATFydo/iD/KUdvFTRlD0crkAMkZLoWQ8hLDGc6B
ZJXsdd7Zf2e4UW3tI/1oh/2t23Ot3zyhTcv5gDbABu0LjVe98uRnS15SMwK//lJt
9e5BqKvgABkSoABf+B4VFtPVEX0ygrYaFaI9i5ABrxnVBmzXpRb21iI1NlNCfOGU
PIhVpWECAwEAAaN+MHwwDgYDVR0PAQH/BAQDAgEGMB0GA1UdDgQWBBRkoF9x4wwK
ZNg7deUBWZ4r7gYDRDAPBgNVHRMBAf8EBTADAQH/MDoGA1UdHwQzMDEwL6AtoCuG
KWh0dHBzOi8va2RzaW50Zi5hbWQuY29tL3ZjZWsvdjEvVHVyaW4vY3JsMEYGCSqG
SIb3DQEBCjA5oA8wDQYJYIZIAWUDBAICBQChHDAaBgkqhkiG9w0BAQgwDQYJYIZI
AWUDBAICBQCiAwIBMKMDAgEBA4ICAQA/i6Mz4IETMK8YU/HxP7Bfej5i4aXhenJo
TuiDX0nqx5CDJm9ELhskxAkJ/oLA1O92UoLybfFk4gEpKFtyfiUYex9LogZj5ix0
sb2qfSSy9CRnOktGqfpel4e3KAhLgF5n2qZrqyq/8EPPldtSjEXn78sZMlIlUcQK
SnnNCQZVFpktDfDiEiGNuitux3ghHUrcVuxSbZcrXDbsbMF7NDdfLUUS9TijrL33
lrCXJs7m8kggGyCusiRQKHli1AEswiA4xU+8xsZrByYTopiGYtbJK8s0UCCXylyO
uKSubvdAnMDJ5GDD0+DX46LSfv7fgGNSG+LOBWdif7KoQf9cIhKJtxGxZCn/tvHm
wMzu4Jnx8N2vRnT+8DpBqhxtNvdXmrZUelSeQakx4djMKvmTR8Gd25EnC4RppCkj
bmPxY3zPd1X7raalTn34EOF9DeLsC9JfzkDuojxpHWMm30wKnDo20mlDQk/zKCDa
2Zc+YjtsTZCrTbvdgCukTKNZOUUVlWRu+sO/OwrmS2p16seHTIqHEbE1LntPv3gk
CcHGDSUAKx9c0Aol+Dj9xpb2nmGqoDeJ59Ja6REkHCdw5TduXyqqMqfD1AX0/QDN
devCMKlWBRCQ7DFlog3H1a+r/kuMUZ/Ij9yyKlSgYZMJ4VgNKDgTQdcsAL0MCEMr
zpacMwFusA==
-----END CERTIFICATE-----`;
const AMD_KDS = "https://kdsintf.amd.com/vcek/v1/Turin";
// The lowest firmware accepted, by CPU family, model and stepping, as NEAR AI's
// gateway has it (cloud-api CPU_MIN_TCBS): SEV-SNP firmware 1.58.10, microcode 0x0B002176.
const SNP_FLOOR = { "1a:02:01": { fmc: 1, bootloader: 3, tee: 3, snp: 8, microcode: 118 } };
const SNP_REPORT_LEN = 0x4a0, SNP_SIGNED_LEN = 0x2a0;
const HOST_DATA_DOMAIN = Buffer.from("dstack-mr-config-v3:\0", "latin1");
const OID = { ecdsaSha384: "1.2.840.10045.4.3.3", rsaPss: "1.2.840.113549.1.1.10", mgf1: "1.2.840.113549.1.1.8", sha384: "2.16.840.1.101.3.4.2.2",
  basic: "2.5.29.19", bootloader: "1.3.6.1.4.1.3704.1.3.1", tee: "1.3.6.1.4.1.3704.1.3.2", snp: "1.3.6.1.4.1.3704.1.3.3", microcode: "1.3.6.1.4.1.3704.1.3.8",
  fmc: "1.3.6.1.4.1.3704.1.3.9", hwid: "1.3.6.1.4.1.3704.1.4" };
const GUID = { ask: "4ab7b379bbac4fe4a02f05aef327c782", vcek: "63da758de6644564adc5f4b93be8accd", vlek: "a8074bc2a25a483eaae639c045a0b8a1" };

// DER, as far as certificates and revocation lists need.
function der(d, at = 0) {
  if (at + 2 > d.length) throw new Error("malformed DER");
  let len = d[at + 1], pos = at + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (!n || n > 4 || pos + n > d.length) throw new Error("malformed DER");
    len = d.readUIntBE(pos, n);
    pos += n;
  }
  if (pos + len > d.length) throw new Error("malformed DER");
  return { tag: d[at], value: d.subarray(pos, pos + len), raw: d.subarray(at, pos + len), end: pos + len };
}
function derItems(v) { const out = []; for (let at = 0; at < v.length;) { const t = der(v, at); out.push(t); at = t.end; } return out; }
function derWhole(d) { const t = der(d); if (t.end !== d.length) throw new Error("malformed DER"); return t; }
function derOid(v) {
  if (!v.length || v[v.length - 1] & 0x80) throw new Error("malformed DER");
  const arcs = [];
  for (let n = 0, i = 0; i < v.length; i++) { n = n * 128 + (v[i] & 0x7f); if (!(v[i] & 0x80)) { arcs.push(n); n = 0; } }
  return [...(arcs[0] < 80 ? [Math.floor(arcs[0] / 40), arcs[0] % 40] : [2, arcs[0] - 80]), ...arcs.slice(1)].join(".");
}
function derUint(t) {
  if (t.tag !== 2 || !t.value.length || t.value[0] & 0x80) throw new Error("malformed DER");
  let s = 0;
  while (s < t.value.length - 1 && !t.value[s]) s++;
  return t.value.subarray(s);
}
const derSmall = (t) => { const b = derUint(t); if (b.length > 6) throw new Error("malformed DER"); return b.readUIntBE(0, b.length); };
function derTime(t) {
  let s = t.value.toString("latin1");
  if (t.tag === 0x17 && /^\d{12}Z$/.test(s)) s = (Number(s.slice(0, 2)) >= 50 ? "19" : "20") + s;
  else if (!(t.tag === 0x18 && /^\d{14}Z$/.test(s))) throw new Error("malformed DER time");
  return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));
}
function derExtensions(list) {
  const out = new Map();
  for (const e of list) {
    const p = derItems(e.value);
    if (e.tag !== 0x30 || p.length < 2 || p.length > 3 || p[0].tag !== 6 || p[p.length - 1].tag !== 4) throw new Error("malformed certificate extension");
    const id = derOid(p[0].value);
    if (out.has(id)) throw new Error("a certificate extension is repeated");
    out.set(id, { critical: p.length === 3 && !(p[1].value.length === 1 && p[1].value[0] === 0), value: p[p.length - 1].value });
  }
  return out;
}

// Only ECDSA with SHA-384, or RSASSA-PSS with SHA-384, MGF1-SHA-384 and a
// 48-byte salt, as AMD signs.
function amdSigned(spki, alg, tbs, signature) {
  const p = derItems(alg.value), id = p[0]?.tag === 6 ? derOid(p[0].value) : "";
  let pss = false;
  if (id === OID.rsaPss && p.length === 2) {
    const f = new Map(derItems(p[1].value).map((t) => [t.tag, t]));
    const hashOf = (t) => derOid(derItems(derItems(t.value)[0].value)[0].value);
    const mgf = f.has(0xa1) ? derItems(derItems(f.get(0xa1).value)[0].value) : [];
    pss = f.has(0xa0) && hashOf(f.get(0xa0)) === OID.sha384 && mgf.length === 2 && derOid(mgf[0].value) === OID.mgf1
      && derOid(derItems(mgf[1].value)[0].value) === OID.sha384 && f.has(0xa2) && derSmall(derItems(f.get(0xa2).value)[0]) === 48
      && (!f.has(0xa3) || derSmall(derItems(f.get(0xa3).value)[0]) === 1);
  }
  if (!pss && !(id === OID.ecdsaSha384 && p.length === 1)) throw new Error("an AMD signature uses an algorithm not accepted");
  const key = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
  if (key.asymmetricKeyType !== (pss ? "rsa" : "ec")) throw new Error("an AMD signature does not fit its key");
  const ok = crypto.verify("sha384", tbs, pss ? { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 48 } : key, signature);
  if (!ok) throw new Error("an AMD certificate or revocation list is not signed by its issuer");
}
const derBits = (t) => { if (t.tag !== 3 || t.value[0] !== 0) throw new Error("malformed DER"); return t.value.subarray(1); };

function amdCert(d) {
  const top = derItems(derWhole(d).value);
  if (top.length !== 3) throw new Error("malformed certificate");
  const f = derItems(top[0].value), i = f[0]?.tag === 0xa0 ? 1 : 0;
  if (f.length < i + 6) throw new Error("malformed certificate");
  const [serial, alg, issuer, validity, subject, spki] = f.slice(i, i + 6);
  if (!alg.raw.equals(top[1].raw)) throw new Error("malformed certificate");
  const [from, to] = derItems(validity.value).map(derTime);
  const ext = f.slice(i + 6).find((t) => t.tag === 0xa3);
  return { der: d, tbs: top[0].raw, alg: top[1], signature: derBits(top[2]), serial: derUint(serial).toString("hex"), issuer: issuer.raw,
    subject: subject.raw, from, to, spki: spki.raw, ext: ext ? derExtensions(derItems(derWhole(ext.value).value)) : new Map() };
}
function isAmdCa(c) {
  const b = c.ext.get(OID.basic);
  const p = b ? derItems(derWhole(b.value).value) : [];
  return p[0]?.tag === 1 && !(p[0].value.length === 1 && p[0].value[0] === 0);
}
const pemBlocks = (text) => [...String(text).matchAll(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/g)].map((m) => Buffer.from(m[1].replace(/\s+/g, ""), "base64"));
const asDer = (b) => (b.toString("latin1").trimStart().startsWith("-----BEGIN") ? pemBlocks(b.toString("latin1"))[0] : b);

// The pinned ARK, and an ASK only once that ARK has signed it (AMD may rotate the ASK).
let turinRoots = null;
function amdRoots(askDer) {
  if (!turinRoots) {
    const [ask, ark] = pemBlocks(TURIN_CHAIN).map(amdCert);
    amdSigned(ark.spki, ark.alg, ark.tbs, ark.signature);
    turinRoots = { ark, ask };
  }
  const { ark } = turinRoots;
  const ask = !askDer || askDer.equals(turinRoots.ask.der) ? turinRoots.ask : amdCert(askDer);
  if (!isAmdCa(ark) || !isAmdCa(ask) || !ark.subject.equals(ark.issuer) || !ask.issuer.equals(ark.subject)) throw new Error("AMD's ASK is not issued by AMD's ARK");
  if (ask !== turinRoots.ask) amdSigned(ark.spki, ask.alg, ask.tbs, ask.signature);
  return { ark, ask };
}

// AMD's revocation list for the ASK, signed by the ARK and current.
function revokedAsk(roots, d, now) {
  const top = derItems(derWhole(d).value);
  if (top.length !== 3) throw new Error("malformed AMD revocation list");
  const t = derItems(top[0].value);
  let i = t[0]?.tag === 2 ? 1 : 0;
  const [alg, issuer, thisUpdate] = t.slice(i, i += 3);
  const nextUpdate = t[i] && (t[i].tag === 0x17 || t[i].tag === 0x18) ? t[i++] : null;
  const revoked = [];
  let critical = false;
  for (const x of t.slice(i)) {
    if (x.tag === 0x30) for (const entry of derItems(x.value)) {
      const p = derItems(entry.value);
      revoked.push(derUint(p[0]).toString("hex"));
      if (p[2]) for (const e of derExtensions(derItems(p[2].value)).values()) critical ||= e.critical;
    } else if (x.tag === 0xa0) for (const e of derExtensions(derItems(derWhole(x.value).value)).values()) critical ||= e.critical;
    else throw new Error("malformed AMD revocation list");
  }
  if (!alg || !alg.raw.equals(top[1].raw) || !issuer.raw.equals(roots.ark.subject)) throw new Error("AMD's revocation list is not AMD's");
  amdSigned(roots.ark.spki, top[1], top[0].raw, derBits(top[2]));
  if (!nextUpdate || !(derTime(thisUpdate) <= now && now < derTime(nextUpdate))) throw new Error("AMD's revocation list is not current");
  if (critical) throw new Error("AMD's revocation list has a critical extension not understood");
  return { revoked: revoked.includes(roots.ask.serial), until: derTime(nextUpdate) };
}

// dstack's attestation, in either of its encodings: SCALE (version 0) or
// MessagePack (version 1). A TDX one gives its quote; an SEV-SNP one its
// report, certificates, launch configuration and report data.
function decodeDstack(hex) {
  if (typeof hex !== "string" || !hex || hex.length % 2 || !/^[0-9a-f]+$/i.test(hex) || hex.length > 4 * 1024 * 1024) throw new Error("the dstack attestation is not readable");
  const d = Buffer.from(hex, "hex");
  let at = 0;
  const take = (n) => { if (n < 0 || at + n > d.length) throw new Error("the dstack attestation is cut short"); return d.subarray(at, at += n); };
  if (d[0] === 0) {
    const compact = () => {
      const b = take(1)[0], mode = b & 3;
      if (mode === 0) return b >> 2;
      if (mode === 1) return (b | (take(1)[0] << 8)) >> 2;
      if (mode === 2) return (b + take(3).readUIntLE(0, 3) * 256) >>> 2;
      const n = (b >> 2) + 4;
      if (n > 4) throw new Error("the dstack attestation is not readable");
      return take(n).readUIntLE(0, n);
    };
    const bytes = () => Buffer.from(take(compact()));
    const text = () => new TextDecoder("utf-8", { fatal: true }).decode(take(compact()));
    take(1);
    const kind = take(1)[0];
    if (kind === 0) return { platform: "tdx", quote: bytes() };
    if (kind !== 3) throw new Error(`the dstack attestation is for a platform not supported (${kind})`);
    const report = bytes(), certs = [];
    for (let n = compact(); n > 0; n--) certs.push(bytes());
    const mrConfig = text();
    for (let n = compact(); n > 0; n--) { text(); bytes(); }
    const reportData = Buffer.from(take(64));
    text();
    if (at !== d.length) throw new Error("the dstack attestation has more than it should");
    return { platform: "sev-snp", report, certs, mrConfig, reportData };
  }
  // MessagePack, as far as dstack's envelope needs.
  const value = (depth = 0) => {
    if (depth > 16) throw new Error("the dstack attestation is not readable");
    const b = take(1)[0], uint = (n) => (n === 8 ? Number(take(8).readBigUInt64BE(0)) : take(n).readUIntBE(0, n));
    const list = (n) => Array.from({ length: n }, () => value(depth + 1));
    const map = (n) => { const o = Object.create(null); for (let i = 0; i < n; i++) { const k = value(depth + 1); if (typeof k !== "string" || k in o) throw new Error("the dstack attestation is not readable"); o[k] = value(depth + 1); } return o; };
    const str = (n) => new TextDecoder("utf-8", { fatal: true }).decode(take(n));
    if (b <= 0x7f) return b;
    if (b >= 0xe0) return b - 256;
    if (b <= 0x8f) return map(b & 15);
    if (b <= 0x9f) return list(b & 15);
    if (b <= 0xbf) return str(b & 31);
    if (b === 0xc0) return null;
    if (b === 0xc2 || b === 0xc3) return b === 0xc3;
    if (b >= 0xc4 && b <= 0xc6) return Buffer.from(take(uint(1 << (b - 0xc4))));
    if (b >= 0xcc && b <= 0xcf) return uint(1 << (b - 0xcc));
    if (b >= 0xd9 && b <= 0xdb) return str(uint(1 << (b - 0xd9)));
    if (b === 0xdc || b === 0xdd) return list(uint(b === 0xdc ? 2 : 4));
    if (b === 0xde || b === 0xdf) return map(uint(b === 0xde ? 2 : 4));
    throw new Error("the dstack attestation is not readable");
  };
  const env = value();
  if (at !== d.length || env?.version !== 1 || env.stack?.kind !== "dstack" || !env.platform?.data) throw new Error("the dstack attestation is not readable");
  const bin = (v, n) => { const b = Buffer.isBuffer(v) ? v : Array.isArray(v) && v.every((x) => Number.isInteger(x) && x >= 0 && x < 256) ? Buffer.from(v) : null; if (!b || (n && b.length !== n)) throw new Error("the dstack attestation is not readable"); return b; };
  const body = env.platform.data;
  if (env.platform.kind === "tdx") return { platform: "tdx", quote: bin(body.quote) };
  if (env.platform.kind !== "sev-snp") throw new Error(`the dstack attestation is for a platform not supported (${env.platform.kind})`);
  if (typeof body.mr_config !== "string" || !Array.isArray(body.cert_chain ?? [])) throw new Error("the dstack attestation is not readable");
  return { platform: "sev-snp", report: bin(body.report), certs: (body.cert_chain ?? []).map((c) => bin(c)), mrConfig: body.mr_config, reportData: bin(env.stack.data?.report_data, 64) };
}

// The certificates the guest gave: an ASK and VCEK, or its kernel's table of them.
function guestCerts(certs) {
  if (certs.length === 2) return { ask: asDer(certs[0]), vcek: asDer(certs[1]) };
  if (certs.length !== 1) return certs.length ? null : {};
  const table = certs[0], found = {};
  for (let at = 0; at + 24 <= table.length; at += 24) {
    const entry = table.subarray(at, at + 24);
    if (entry.equals(Buffer.alloc(24))) {
      if (!found.ask || !found.vcek) break;
      return found;
    }
    const start = entry.readUInt32LE(16), size = entry.readUInt32LE(20), guid = entry.subarray(0, 16).toString("hex");
    if (start < 24 || !size || start + size > table.length) break;
    const kind = guid === GUID.ask ? "ask" : guid === GUID.vcek ? "vcek" : guid === GUID.vlek ? "vlek" : null;
    if (kind === "vlek") throw new Error("the report is signed by a VLEK, not accepted");
    if (kind && found[kind]) break;
    if (kind) found[kind] = asDer(table.subarray(start, start + size));
  }
  throw new Error("the SEV-SNP certificate table is not readable");
}

// AMD's key server, for a VCEK the guest did not give and for the revocation
// list. A VCEK never changes for one chip at one firmware, so each is kept, on
// disk too where there is a storage folder; the list is kept until AMD's next
// one is due. AMD refuses an address that asks often (HTTP 429): with each
// VCEK fetched again at every start, a few starts in a row left no way to
// prove the enclave, and no chat (2026-12-24). A kept one is trusted no more
// than a fetched one: it is checked the same way, and one that fails is
// fetched afresh. Refused, it waits and asks again, twice.
const vceks = new Map();
let amdList = null, amdListGoing = null, amdListSaid = false;
async function fetchAmdDefault(url, ms = 15000) {
  if (!url.startsWith(AMD_KDS + "/")) throw new Error("not AMD's key server");
  const res = await fetch(url, { signal: AbortSignal.timeout(ms), redirect: "error" });
  if (!res.ok) { await res.body?.cancel?.().catch(() => {}); throw Object.assign(new Error(`AMD's key server answered HTTP ${res.status}`), { status: res.status, afterMs: Number(res.headers.get("retry-after")) * 1000 || 0 }); }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > 1024 * 1024) throw new Error("AMD's key server sent too much");
  return bytes;
}

async function vcekFor(url, get, check, { dir, waitMs = 5000 }) {
  const file = dir && path.join(dir, "amd-certs", crypto.createHash("sha256").update(url).digest("hex") + ".der");
  if (file) {
    try { const kept = fs.readFileSync(file); check(kept); return kept; } catch { /* none kept, or not a good one */ }
  }
  let der;
  for (let attempt = 0; !der; attempt++) {
    try { der = asDer(await get(url)); }
    catch (e) {
      if (e.status !== 429 || attempt >= 2) throw e;
      await wait(Math.min(15000, e.afterMs || waitMs * (attempt + 1)));
    }
  }
  check(der);
  if (file) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const part = `${file}.${process.pid}`;
      fs.writeFileSync(part, der);
      fs.renameSync(part, file);
    } catch (e) { console.warn(`[near] AMD's certificate wasn't kept: ${String(e.message).slice(0, 100)}`); }
  }
  return der;
}

// Whether AMD's current list revokes the ASK. A list that can't be had or
// doesn't check out is no evidence either way (only AMD can sign one): null,
// and that proof goes ahead, said once in the log, and the next one asks again.
async function askRevoked(roots, get, now) {
  if (!(amdList && now < amdList.until && amdList.ask === roots.ask.serial)) {
    amdListGoing ||= (async () => {
      try {
        amdList = { ...revokedAsk(roots, await get(`${AMD_KDS}/crl`, 5000), now), ask: roots.ask.serial };
        amdListSaid = false;
      } catch (e) {
        amdList = null;
        if (!amdListSaid) console.warn(`[near] AMD's revocation list couldn't be checked just now (${String(e.message).slice(0, 80)}); this proof goes ahead and the next one checks again`);
        amdListSaid = true;
      } finally { amdListGoing = null; }
    })();
    await amdListGoing;
  }
  return amdList && amdList.ask === roots.ask.serial ? amdList.revoked : null;
}

const tcbOf = (raw) => ({ fmc: raw[0], bootloader: raw[1], tee: raw[2], snp: raw[3], microcode: raw[7] });
const TCB_PARTS = ["fmc", "bootloader", "tee", "snp", "microcode"];
const bit = (v, n) => ((BigInt(v) >> BigInt(n)) & 1n) === 1n;

// One SEV-SNP report from dstack, checked in full. Returns the report data the
// chip signed, the compose hash its launch configuration names, and its
// measurements. `fetch` and `now` are AMD's key server and the time (tests).
async function verifySnpDefault(ev, { fetch: get = fetchAmdDefault, now = Date.now(), dir = process.env.STORAGE_DIR, waitMs } = {}) {
  const r = ev.report;
  if (!Buffer.isBuffer(r) || r.length !== SNP_REPORT_LEN) throw new Error("the SEV-SNP report is not readable");
  if (r.readUInt32LE(0) !== 5) throw new Error(`SEV-SNP report version ${r.readUInt32LE(0)} is not supported`);
  if (r.readUInt32LE(0x34) !== 1) throw new Error("the SEV-SNP report is not signed with ECDSA P-384");
  const cpu = [r[0x188], r[0x189], r[0x18a]].map((b) => b.toString(16).padStart(2, "0")).join(":");
  const floor = SNP_FLOOR[cpu];
  if (!floor) throw new Error(`the AMD CPU ${cpu} has no known firmware floor`);
  const policy = r.readBigUInt64LE(0x08), vmpl = r.readUInt32LE(0x30), platform = r.readBigUInt64LE(0x40), keyInfo = r.readUInt32LE(0x48);
  const chipId = r.subarray(0x1a0, 0x1e0), reported = tcbOf(r.subarray(0x180, 0x188));

  // The chip's key, and the chain to AMD's pinned root.
  const given = guestCerts(ev.certs || []);
  if (!given) throw new Error("the SEV-SNP certificates are not readable");
  const roots = amdRoots(given.ask);
  const signedByAmd = (cert) => {
    if (!cert.issuer.equals(roots.ask.subject)) throw new Error("the VCEK is not issued by AMD's ASK");
    amdSigned(roots.ask.spki, cert.alg, cert.tbs, cert.signature);
    for (const c of [cert, roots.ask, roots.ark]) if (!(c.from <= now && now <= c.to)) throw new Error("an AMD certificate is out of date");
  };
  let vcekDer = given.vcek;
  if (!vcekDer) {
    if (!chipId.subarray(8).equals(Buffer.alloc(56))) throw new Error("the chip id is not a Turin chip id");
    const url = `${AMD_KDS}/${chipId.subarray(0, 8).toString("hex")}?blSPL=${reported.bootloader}&teeSPL=${reported.tee}&snpSPL=${reported.snp}&ucodeSPL=${reported.microcode}&fmcSPL=${reported.fmc}`;
    if (!vceks.has(url)) {
      if (vceks.size >= 256) vceks.delete(vceks.keys().next().value);
      const got = vcekFor(url, get, (der) => signedByAmd(amdCert(der)), { dir, waitMs });
      got.catch(() => vceks.delete(url));
      vceks.set(url, got);
    }
    vcekDer = await vceks.get(url);
  }
  const vcek = amdCert(vcekDer);
  signedByAmd(vcek);

  // Revocation: a list AMD signed, still current, without the ASK on it.
  const revoked = await askRevoked(roots, get, now);
  if (revoked) throw new Error("AMD has revoked its ASK");

  // The report's signature by that VCEK: ECDSA P-384 over its first 0x2A0
  // bytes, r and s little-endian.
  const key = crypto.createPublicKey({ key: vcek.spki, format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "secp384r1") throw new Error("the VCEK is not a P-384 key");
  const sig = r.subarray(SNP_SIGNED_LEN, SNP_SIGNED_LEN + 144);
  if (sig.subarray(48, 72).some(Boolean) || sig.subarray(120, 144).some(Boolean)) throw new Error("the SEV-SNP report's signature is not readable");
  const rs = Buffer.concat([Buffer.from(sig.subarray(0, 48)).reverse(), Buffer.from(sig.subarray(72, 120)).reverse()]);
  if (!crypto.verify("sha384", r.subarray(0, SNP_SIGNED_LEN), { key, dsaEncoding: "ieee-p1363" }, rs)) throw new Error("the SEV-SNP report is not signed by its chip");

  // That VCEK is this chip's, at this firmware.
  const ext = (id) => { const e = vcek.ext.get(id); if (!e) throw new Error("the VCEK lacks an AMD extension"); return e.value; };
  let hwid = ext(OID.hwid);
  if (hwid.length === 10 && hwid[0] === 4 && hwid[1] === 8) hwid = hwid.subarray(2);
  if (hwid.length !== 8 || !chipId.subarray(0, 8).equals(hwid) || !chipId.subarray(8).equals(Buffer.alloc(56))) throw new Error("the VCEK is for another chip");
  const certTcb = { fmc: OID.fmc, bootloader: OID.bootloader, tee: OID.tee, snp: OID.snp, microcode: OID.microcode };
  for (const part of TCB_PARTS) {
    const v = derSmall(derWhole(ext(certTcb[part])));
    if (v !== reported[part]) throw new Error("the VCEK is for other firmware");
  }

  // The guest's policy, and the firmware floor in all three versions.
  if (bit(policy, 19)) throw new Error("the enclave allows debugging");
  if (bit(policy, 18)) throw new Error("the enclave allows a migration agent");
  if (vmpl !== 0 || ((keyInfo >> 2) & 7) !== 0 || bit(keyInfo, 1)) throw new Error("the report is not a VMPL 0 report signed by an unmasked VCEK");
  if ((bit(platform, 0) && !bit(policy, 16)) || (bit(policy, 23) && !bit(platform, 3)) || (bit(policy, 24) && !bit(platform, 4))) throw new Error("the platform does not meet the enclave's policy");
  for (const at of [0x180, 0x1e0, 0x1f0]) {
    const tcb = tcbOf(r.subarray(at, at + 8));
    if (TCB_PARTS.some((p) => tcb[p] < floor[p])) throw new Error("the AMD firmware is below the accepted floor");
  }
  const measurement = r.subarray(0x90, 0xc0);
  if (measurement.equals(Buffer.alloc(48))) throw new Error("the SEV-SNP report has no launch measurement");

  // HOST_DATA binds dstack's launch configuration, which names the compose hash.
  const hostData = r.subarray(0xc0, 0xe0);
  if (!sha("sha256", HOST_DATA_DOMAIN, Buffer.from(ev.mrConfig, "utf8")).equals(hostData)) throw new Error("HOST_DATA does not match the launch configuration");
  let config;
  try { config = JSON.parse(ev.mrConfig); } catch { config = null; }
  const composeHash = /^[0-9a-f]{64}$/.test(config?.compose_hash || "") ? Buffer.from(config.compose_hash, "hex") : null;
  if (config?.version !== 3 || config.key_provider !== "kms" || !composeHash) throw new Error("the launch configuration is not one dstack makes");
  const reportData = Buffer.from(r.subarray(0x50, 0x90));
  if (!Buffer.isBuffer(ev.reportData) || !reportData.equals(ev.reportData)) throw new Error("dstack's report data differs from the chip's");
  return { reportData, composeHash, unread: revoked === null, measured: ["snp", measurement.toString("hex"), hostData.toString("hex"), chipId.toString("hex")].join(":") };
}

// --- What a model enclave runs ----------------------------------------------------
//
// A model enclave's measured configuration may run NEAR's compose manager
// (github.com/nearai/compose-manager), which then deploys the model's own
// services, each from a file in NEAR's public repository of deployments
// (github.com/nearai/cvm-compose-files), and keeps a log of every deployment
// that it binds into a quote of its own: report data is the SHA-256 of the
// log in canonical form (keys sorted at every level, no spaces), then the
// nonce (compose-manager src/main.rs, attestation_report and
// canonicalize_actions; NEAR's inference-sdk checks it the same way,
// rs/src/compose_manager.rs). So where one runs, the proof also holds that:
//   - every image in the measured configuration is fixed by its digest, and
//     none can be swapped through a setting NEAR may give at deployment;
//   - the log's quote passes the same checks, comes from this very enclave
//     and binds the log and the nonce;
//   - every deployment in the log, past ones too (services keep running from
//     a deployment made before the manager last restarted), is a file in
//     NEAR's repository, byte for byte.
// A file that is not there, or differs, refuses the enclave. GitHub out of
// reach is no evidence either way: that proof goes ahead, said once in the
// log, and the next proof asks again. A file found once is remembered, so
// GitHub is asked only when NEAR deploys a new version, while Intel's and
// NVIDIA's checks of the same proof run.
const COMPOSE_FILES = "https://raw.githubusercontent.com/nearai/cvm-compose-files/";
const published = new Map();
const looking = new Map();
let unreachableSaid = false;
const DIGEST = /@sha256:[0-9a-f]{64}$/;
const sortedKeys = (v) => (Array.isArray(v) ? v.map(sortedKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortedKeys(v[k])])) : v);

// The measured configuration's compose file, and the settings NEAR may give
// it at deployment.
function manifestOf(compose) {
  try {
    const m = JSON.parse(compose);
    if (m && typeof m === "object") return { file: String(m.docker_compose_file || ""), settable: Array.isArray(m.allowed_envs) ? m.allowed_envs : [] };
  } catch { /* compose text on its own */ }
  return { file: String(compose || ""), settable: [] };
}

function imagesPinned({ file, settable }) {
  for (const [, raw] of file.matchAll(/^\s*image:\s*(.+?)\s*$/gm)) {
    const value = raw.replace(/^["']|["']$/g, "");
    const swap = value.match(/^\$\{(\w+)(?::?-(.*))?\}$/);
    if (swap && settable.includes(swap[1])) throw new Error(`the image ${value} can be changed at deployment`);
    if (!DIGEST.test(swap ? swap[2] || "" : value)) throw new Error(`the image ${value} is not fixed by its digest`);
  }
}

// Every file the log names, as published. Throws only on clear evidence;
// unread is called for one that could not be read.
async function deployedFrom(actions, deps, unread) {
  const versions = new Map();
  for (const a of actions) {
    if (a?.action !== "compose_up" && a?.action !== "compose_stage") continue;
    const file = String(a.file || "");
    if (!/^[0-9a-f]{40}$/.test(a.commit) || !/^[\w.-]+(\/[\w.-]+)*$/.test(file) || file.split("/").includes("..") || !/^[0-9a-f]{64}$/.test(a.file_sha256)) {
      throw new Error(`deployment ${a.tag || a.timestamp} does not name a published file`);
    }
    versions.set(a.commit + "/" + file, a.file_sha256);
  }
  await Promise.all([...versions].map(async ([where, sha256]) => {
    if (published.get(where) === sha256) return;
    let answer = looking.get(where);
    if (!answer) {
      answer = within(deps.fetchPublished(COMPOSE_FILES + where), 10000, "GitHub took too long").catch(() => ({ status: 0 })).finally(() => looking.delete(where));
      looking.set(where, answer);
    }
    const { status, bytes } = await answer;
    if (status === 404) throw new Error(`deployment ${where} is not in NEAR's public repository`);
    if (status !== 200) {
      if (!unreachableSaid) console.warn("[near] NEAR's public deployment files couldn't be read just now; this proof goes ahead and the next one checks again");
      unreachableSaid = true;
      unread();
      return;
    }
    if (sha("sha256", bytes).toString("hex") !== sha256) throw new Error(`deployment ${where} differs from NEAR's published file`);
    published.set(where, sha256);
    unreachableSaid = false;
  }));
}

// The compose manager's part of one model enclave's proof: null when its
// configuration runs none, else the measurements of the log's quote.
async function checkDeployments(report, nonceHex, deps, unread = () => {}) {
  const manifest = manifestOf(parsed(report?.info?.tcb_info)?.app_compose);
  if (!/^\s+compose-manager:\s*$/m.test(manifest.file)) return null;
  const log = report.compose_manager_attestation;
  if (!log || !Array.isArray(log.actions)) throw new Error("the enclave runs a compose manager but gave no log of its deployments");
  imagesPinned(manifest);
  const started = log.actions.filter((a) => a?.action === "compose_manager_started").at(-1);
  if (started && !DIGEST.test(String(started.image || ""))) throw new Error("the compose manager's own image is not fixed by its digest");
  if (String(log.nonce || "").toLowerCase() !== nonceHex.toLowerCase()) throw new Error("the deployment log is for another nonce");
  const hash = sha("sha256", JSON.stringify(sortedKeys(log.actions)));
  if (hash.toString("hex") !== String(log.actions_hash || "").toLowerCase()) throw new Error("the deployment log does not match its hash");
  const files = deployedFrom(log.actions, deps, unread);
  files.catch(() => {});
  const { status, td } = await deps.verifyQuote(hexBytes(log.quote));
  if (!ACCEPTED_TCB.includes(status)) throw new Error(`the deployment log's TCB status ${status} is not accepted`);
  if (Buffer.from(td.tdAttributes)[0] & 1) throw new Error("the deployment log's enclave is in debug mode");
  if (!Buffer.from(td.reportData).equals(Buffer.concat([hash, hexBytes(nonceHex)]))) throw new Error("the deployment log's quote does not bind the log and nonce");
  if (log.report_data && !hexBytes(log.report_data).equals(Buffer.from(td.reportData))) throw new Error("the deployment log's report data differs from its quote");
  await files;
  return measuredOf(td);
}

// The whole proof for one connection: gateway bound to this TLS connection,
// and every model enclave offered for the model, GPUs included. Every part is
// checked at once: one after another, each enclave waited on NVIDIA's check
// of the one before, and NEAR offers the same enclave more than once. All
// are settled before any is said to have failed, in the order they come
// here, so a failure reads the same however the checks happen to finish.
// took: the slowest of each part, for the log, and whether a public list could
// not be read (ProvenAgent prove).
async function checkEvidence(body, nonceHex, peerSpkiHex, deps, took = {}) {
  // A report naming another TLS key is refused before any quote is checked:
  // refusing needs no trust in it, and the quotes take seconds. The key it
  // names goes with the refusal, for passing over others (ProvenAgent).
  const named = String(body.gateway_attestation?.tls_cert_fingerprint || "").toLowerCase();
  if (peerSpkiHex !== undefined && named !== peerSpkiHex.toLowerCase()) throw Object.assign(new Error(DISOWNED), { named: named || null });
  const candidates = body.model_attestations || [];
  const going = took.going = {};
  const timed = (part, work) => {
    const t = Date.now();
    going[part] = (going[part] || 0) + 1;
    const done = () => { took[part] = Math.max(took[part] || 0, Date.now() - t); going[part]--; };
    work.then(done, done);
    return work;
  };
  const checks = [timed("gateway", checkReport(body.gateway_attestation, nonceHex, deps.verifyQuote, peerSpkiHex, deps.verifySnp)),
    ...candidates.map((m) => checkModelEnclave(m, nonceHex, deps, timed, () => { took.unread = true; }))];
  const settled = await Promise.allSettled(checks);
  if (settled[0].value?.unread) took.unread = true;
  const failed = settled.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
  if (!candidates.length) throw new Error("no model enclave was offered");
  const [gateway, ...models] = settled.map((r) => r.value);
  return { gateway: { address: gateway.address, algo: gateway.algo }, models, modelKey: models[0].publicKey };
}

// One model enclave: its quote, its GPU by NVIDIA and what it has deployed,
// checked at once and judged in that order.
async function checkModelEnclave(m, nonceHex, deps, timed, unread) {
  const gpu = parsed(m.nvidia_payload);
  const fits = !!gpu && String(gpu.nonce || "").toLowerCase() === nonceHex.toLowerCase();
  const quote = timed("quote", checkReport(m, nonceHex, deps.verifyQuote, undefined, deps.verifySnp));
  const attested = fits ? timed("GPU", Promise.resolve().then(() => deps.attestGpu(gpu))) : null;
  const deployed = timed("deployments", checkDeployments(m, nonceHex, deps, unread));
  for (const p of [quote, attested, deployed]) if (p) p.catch(() => {});
  const signer = await quote;
  if (signer.unread) unread();
  if (!fits) throw new Error("GPU evidence is missing or for another nonce");
  if (!(await attested)) throw new Error("NVIDIA did not attest the GPU");
  const measured = await deployed;
  if (measured && measured !== signer.measured) throw new Error("the deployment log comes from another enclave");
  const pub = hexBytes(m.signing_public_key);
  if (pub.length !== 32) throw new Error("the model key is not an Ed25519 key");
  return { address: signer.address, algo: signer.algo, publicKey: pub };
}

// Intel's quote check, with collateral from Intel's PCS (signed by Intel, so
// Phala's PCCS serves only if Intel's is out of reach). Each has its own time:
// the library's fetch has none, and one that stalled while setup's first sync
// filled the connection held every proof after it, all sharing that fetch,
// until each ran out at two minutes (2026-12-08).
const COLLATERAL_WAIT_MS = 20000;
async function fetchCollateral(dcap, quote, waitMs = COLLATERAL_WAIT_MS) {
  try { return await within(dcap.getCollateral(dcap.INTEL_PCS_URL, quote), waitMs, "Intel's collateral took too long"); }
  catch (e) {
    if (!/fetch|network|ENOTFOUND|ECONN|ETIMEDOUT|timeout|too long|HTTP/i.test(String(e.message))) throw e;
    return within(dcap.getCollateral(dcap.PHALA_PCCS_URL, quote), waitMs, "Phala's collateral took too long");
  }
}
// The collateral (Intel's revocation lists, TCB info and quoting enclave
// identity) is the same for every quote from one machine, and fetching it
// was half of each new connection's proof: about 3 of 6 seconds, paid again
// whenever NEAR AI had closed an idle connection. Kept an hour per machine,
// by the certificate chain in its quotes. Every quote is still checked in
// full against it; one that fails is checked again on freshly fetched
// collateral, so an expired list is never the reason a proof fails. Quotes
// from one machine checked at once (an enclave offered twice) share a fetch.
const COLLATERAL_FOR_MS = 3600 * 1000;
const collaterals = new Map();
const fetching = new Map();
async function verifyQuoteDefault(quote) {
  const dcap = require("@phala/dcap-qvl");
  const now = () => Math.floor(Date.now() / 1000);
  let machine = null;
  try {
    const parsedQuote = dcap.Quote.parse(quote);
    if (parsedQuote.innerCertType() === dcap.constants.PCK_ID_PCK_CERT_CHAIN) machine = sha("sha256", Buffer.from(parsedQuote.rawCertChain())).toString("hex");
  } catch { /* fetched for this quote alone */ }
  const kept = machine && collaterals.get(machine);
  let verified = null;
  if (kept && Date.now() - kept.at < COLLATERAL_FOR_MS) {
    try { verified = await dcap.verify(quote, kept.collateral, now()); } catch { collaterals.delete(machine); }
  }
  if (!verified) {
    let fetched = machine && fetching.get(machine);
    if (!fetched) {
      fetched = fetchCollateral(dcap, quote);
      if (machine) { fetching.set(machine, fetched); fetched.then(() => fetching.delete(machine), () => fetching.delete(machine)); }
    }
    const collateral = await fetched;
    verified = await dcap.verify(quote, collateral, now());
    if (machine) collaterals.set(machine, { at: Date.now(), collateral });
  }
  const td = verified.report.asTd10();
  if (!td) throw new Error("the quote is not a TDX quote");
  return { status: verified.status, td };
}
async function fetchPublishedDefault(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
  if (!res.ok) { await res.body?.cancel?.().catch(() => {}); return { status: res.status }; }
  return { status: 200, bytes: Buffer.from(await res.arrayBuffer()) };
}
async function attestGpuDefault(payload) {
  const res = await fetch("https://nras.attestation.nvidia.com/v3/attest/gpu", {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) return false;
  const out = await res.json().catch(() => null);
  const jwt = Array.isArray(out) && Array.isArray(out[0]) && out[0][0] === "JWT" ? out[0][1] : null;
  if (typeof jwt !== "string") return false;
  try { return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8"))["x-nvidia-overall-att-result"] === true; }
  catch { return false; }
}

// --- Transport ------------------------------------------------------------------

// A promise given ms to settle, else rejected with the message.
function within(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(timer));
}

// One HTTP/1.1 exchange on a raw TLS socket, leaving it open and clean for the
// request that follows: the proof and the request travel on one connection.
function exchange(socket, request, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0), head = null, need = null, chunks = [], done = false;
    const finish = (err, val) => { if (done) return; done = true; clearTimeout(timer); socket.removeListener("data", onData); socket.removeListener("error", onError); socket.removeListener("close", onClose); err ? reject(err) : resolve(val); };
    const timer = setTimeout(() => finish(new Error("the proof took too long")), timeoutMs);
    const onError = (e) => finish(e);
    const onClose = () => finish(new Error("the connection closed during the proof"));
    function parse() {
      if (!head) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const lines = buf.subarray(0, end).toString("latin1").split("\r\n");
        const status = Number((lines[0].match(/^HTTP\/1\.1 (\d{3})/) || [])[1]);
        const headers = {};
        for (const l of lines.slice(1)) { const i = l.indexOf(":"); if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); }
        head = { status, headers };
        buf = buf.subarray(end + 4);
        if (/close/i.test(headers.connection || "")) return finish(new Error("the gateway would close the proven connection"));
        if (headers["content-length"] !== undefined) need = Number(headers["content-length"]);
        else if (!/chunked/i.test(headers["transfer-encoding"] || "")) return finish(new Error("the proof has no length"));
      }
      if (need !== null) {
        if (buf.length < need) return;
        if (buf.length > need) return finish(new Error("unexpected bytes after the proof"));
        return finish(null, { ...head, body: buf });
      }
      for (;;) { // chunked
        const eol = buf.indexOf("\r\n");
        if (eol < 0) return;
        const size = parseInt(buf.subarray(0, eol).toString("latin1"), 16);
        if (!Number.isFinite(size)) return finish(new Error("a malformed chunk"));
        if (size === 0) {
          const end = buf.indexOf("\r\n\r\n", eol);
          if (end < 0) return;
          if (buf.length > end + 4) return finish(new Error("unexpected bytes after the proof"));
          return finish(null, { ...head, body: Buffer.concat(chunks) });
        }
        if (buf.length < eol + 2 + size + 2) return;
        chunks.push(buf.subarray(eol + 2, eol + 2 + size));
        buf = buf.subarray(eol + 2 + size + 2);
      }
    }
    function onData(d) { buf = Buffer.concat([buf, d]); try { parse(); } catch (e) { finish(e); } }
    socket.on("data", onData); socket.once("error", onError); socket.once("close", onClose);
    socket.write(request);
  });
}

// An HTTPS agent for one connection and model whose every new connection is
// proven before Node's HTTP client may use it.
//
// A proof is bound to the gateway's TLS key, which its enclave holds and never
// lets out, so a later connection that ends at the same key ends in the same
// proven enclave, and one that ends at any other key is proven before anything
// is sent. So a proof is reused for a day. What a day can leave unseen is a
// change that keeps the keys: Intel, AMD or NVIDIA marking the hardware out of
// date, or something NEAR AI deploys beside the model. A proof that went ahead
// with a public list out of reach is reused for PROOF_DOUBTED_MS only.
// At ten minutes, 161 proofs in a week held requests up a median of 3.8 s each.
// Connections opening while a proof for their key is under way wait for it
// rather than run their own.
//
// A model enclave can go before the day is out, and its key with it. NEAR AI
// then refuses the request (421, nothing read), and it is asked again at once
// on a fresh proof; a reply that fails its checks forgets the proofs too
// (privately below). A server error, or no answer in a minute, forgets those
// older than PROOF_DOUBTED_MS, so nothing is held to an enclave in trouble.
const PROOF_REUSE_MS = 24 * 3600 * 1000;
const PROOF_DOUBTED_MS = 10 * 60 * 1000;
// A proven machine is connected to by its address this long, then by the next.
const ADDRESS_MS = 10 * 60 * 1000;
// A TLS key whose own connection brought a report naming another key is not
// the enclave's: NEAR AI serves from several machines, and while it renews
// its certificates one can answer with a key its enclave does not hold. That
// key is passed over for a while, each connection that meets it closed after
// the handshake, and a new one opened at once, which may reach a machine that
// proves itself, for as long as a connection may take to pass over them: a
// count of tries ran out on bad luck alone when half the machines could not.
// The report that refused it names the key the enclave does hold, so any
// other key met after it is passed over too, without a proof of its own; and
// a machine that has proven itself is connected to by its address from then
// on, its certificate still checked against NEAR AI's name. Neither steers
// anything but which machine is tried: nothing is sent on a connection that
// has not proven itself. Before, each such machine cost a full proof and the
// request waited 3 then 10 seconds to try again (2026-12-10: four in five
// connections reached one of two renewed machines, and only one in five the
// machine whose key the enclave held).
const DISOWNED = "the TLS certificate is not the one the enclave holds";
const DISOWNED_MS = 5 * 60 * 1000;
const DISOWNED_FOR_MS = 10 * 1000;
class ProvenAgent extends https.Agent {
  constructor(state) { super({ keepAlive: true, maxSockets: 8, maxFreeSockets: 4, scheduling: "lifo" }); this.state = state; this.evidence = new WeakMap(); this.proofs = new Map(); this.forgotten = new WeakSet(); this.disowned = new Map(); this.named = null; this.address = null; this.addresses = null; this.turn = 0; }
  // NEAR AI's addresses, looked up once a minute. A new connection after a
  // refused one goes to the next of them: asked for by name again, the
  // computer's own lookup kept giving the same address, and ten seconds of
  // new connections all reached the same renewed machine (2026-12-10).
  async addressesOf(host) {
    const a = this.addresses;
    if (a && Date.now() - a.at < 60000) return a.list;
    const list = (await require("dns").promises.lookup(host, { all: true })).map((x) => x.address);
    this.addresses = { list, at: Date.now() };
    return list;
  }
  // Proofs at least this old are dropped, and so is every connection resting on
  // one: those idle now, one in use once its reply is in (keepSocketAlive).
  forget(olderThan = 0) {
    for (const [spki, p] of this.proofs) {
      if (olderThan && (p.pending || Date.now() - p.at < olderThan)) continue;
      if (p.evidence) this.forgotten.add(p.evidence);
      this.proofs.delete(spki);
    }
    for (const s of Object.values(this.freeSockets).flat()) if (this.forgotten.has(this.evidence.get(s))) s.destroy();
  }
  keepSocketAlive(socket) { return !this.forgotten.has(this.evidence.get(socket)) && super.keepSocketAlive(socket); }
  isDisowned(spki) {
    const at = this.disowned.get(spki);
    if (at && Date.now() - at < (this.state.deps.disownedMs ?? DISOWNED_MS)) return true;
    this.disowned.delete(spki);
    // A key other than the one the latest report named, never proven.
    const n = this.named;
    return !!n && Date.now() - n.at < (this.state.deps.disownedMs ?? DISOWNED_MS) && n.key !== spki && !this.proofs.has(spki);
  }
  prove(socket, spki, handshake = 0) {
    const { host, apiKey, model, deps } = this.state;
    const kept = this.proofs.get(spki);
    if (kept && (kept.pending || Date.now() - kept.at < (kept.unread ? PROOF_DOUBTED_MS : deps.proofReuseMs ?? PROOF_REUSE_MS))) return kept.pending || Promise.resolve(kept.evidence);
    const nonce = crypto.randomBytes(32).toString("hex");
    const q = new URLSearchParams({ model, provider: "near", signing_algo: "ed25519", include_tls_fingerprint: "true", nonce });
    const t0 = Date.now(), took = {};
    let report = null;
    // The whole proof, checks included, has its time: one that never ends would
    // hold every new connection that shares it.
    const pending = within(exchange(socket, `GET ${this.state.prefix}/attestation/report?${q} HTTP/1.1\r\nHost: ${host}\r\nAuthorization: Bearer ${apiKey}\r\nAccept: application/json\r\nAccept-Encoding: identity\r\nx-no-aliasing: true\r\nConnection: keep-alive\r\n\r\n`, deps.proofTimeoutMs || 60000)
      .then((res) => {
        report = Date.now() - t0;
        if (res.status !== 200) throw Object.assign(new Error(`the proof request returned HTTP ${res.status}`), { status: res.status });
        return checkEvidence(JSON.parse(res.body.toString("utf8")), nonce, spki, deps, took);
      }), 2 * (deps.proofTimeoutMs || 60000), "the proof took too long")
      .then((evidence) => { proofTook(deps, handshake, Date.now() - t0, report, took, evidence.models.length); this.proofs.set(spki, { at: Date.now(), evidence, unread: !!took.unread }); return evidence; },
        (e) => { proofTook(deps, handshake, Date.now() - t0, report, took, 0, e); this.proofs.delete(spki); throw e; });
    this.proofs.set(spki, { pending });
    return pending;
  }
  createConnection(options, callback) {
    const { host, port, deps } = this.state;
    let called = false, timer = null, socket = null;
    const cb = (err, s) => { if (!called) { called = true; clearTimeout(timer); callback(err, s); } };
    const opened = Date.now();
    // A connection neither secured nor proven in its time is given up: a
    // stalled handshake would otherwise wait for good, holding one of the eight
    // places every request after it queues for.
    timer = setTimeout(() => { socket?.destroy(); cb(new Error("the connection took too long")); }, 3 * (deps.proofTimeoutMs || 60000));
    const more = () => !called && Date.now() - opened < (deps.disownedForMs ?? DISOWNED_FOR_MS);
    // An address that could not be reached is not tried again by this
    // connection; once none is left, the name is, and its error is the answer.
    const unreachable = new Set();
    const attempt = async () => {
      const pinned = this.address && Date.now() - this.address.at < (deps.addressMs ?? ADDRESS_MS) ? this.address.ip : null;
      let ip = pinned && !unreachable.has(pinned) ? pinned : null;
      if (!ip) {
        const list = (await this.addressesOf(host).catch(() => [])).filter((a) => !unreachable.has(a));
        ip = list.length ? list[this.turn++ % list.length] : null;
      }
      if (called) return;
      const s = socket = tls.connect({ host: ip || host, port, servername: host, ALPNProtocols: ["http/1.1"], ...(deps.ca ? { ca: deps.ca } : {}) });
      const failed = (e) => {
        if (ip === this.address?.ip) this.address = null;
        if (ip && more()) { unreachable.add(ip); return go(); }
        cb(e);
      };
      s.once("error", failed);
      s.once("secureConnect", async () => {
        let spki = null;
        try {
          const cert = s.getPeerCertificate(true);
          if (!cert || !cert.raw) throw new Error("no certificate");
          spki = sha("sha256", new crypto.X509Certificate(cert.raw).publicKey.export({ type: "spki", format: "der" })).toString("hex");
          if (this.isDisowned(spki)) throw new Error(DISOWNED);
          this.evidence.set(s, await this.prove(s, spki, Date.now() - opened));
          s.removeListener("error", failed);
          if (s.remoteAddress) this.address = { ip: s.remoteAddress, at: Date.now() };
          this.named = { key: spki, at: Date.now() };
          cb(null, s);
        } catch (e) {
          s.removeListener("error", failed);
          s.destroy();
          if (ip === this.address?.ip) this.address = null;
          if (spki && e.message === DISOWNED) {
            if (!this.disowned.has(spki)) this.disowned.set(spki, Date.now());
            if (e.named) this.named = { key: e.named, at: Date.now() };
            if (more()) return go();
            // None proved in time: the next connection starts afresh.
            this.named = null;
          }
          cb(e);
        }
      });
    };
    const go = () => attempt().catch((e) => cb(e));
    go();
  }
}

// Where a slow proof's time went, in one line: the connection's handshake,
// NEAR AI's report, then the slowest of each check made at once (the
// gateway's quote, each model enclave's quote, NVIDIA's check of its GPU,
// its deployments). Said only past a few seconds, as timing() below is.
function proofTook(deps, handshake, ms, report, took, enclaves, error) {
  if (handshake + ms <= (deps.proofSaidPastMs ?? 3000)) return;
  const s = (t) => (t / 1000).toFixed(1) + "s";
  const parts = [`handshake ${s(handshake)}`];
  if (report == null) parts.push(`no report after ${s(ms)}`);
  else {
    const kinds = ["gateway", "quote", "GPU", "deployments"];
    const checks = kinds.filter((k) => took[k] != null).map((k) => `${k} ${s(took[k])}`);
    // A check still going when the proof ran out is the one to look at: it
    // has no time of its own to show (2026-12-08, deployments never ended).
    const going = kinds.filter((k) => took.going?.[k] > 0);
    if (going.length) checks.push(`${going.join(" and ")} still going`);
    parts.push(`report ${s(report)}`, `checks ${s(ms - report)}${checks.length ? ` (${checks.join(", ")}${enclaves ? `; ${enclaves} model enclave${enclaves === 1 ? "" : "s"}` : ""})` : ""}`);
  }
  console.log(`[near] proof${error ? " failed" : ""}: ${s(handshake + ms)} in all: ${parts.join(", ")}${error ? `: ${String(error.message).slice(0, 80)}` : ""}`);
}

const UNPROVEN = "NEAR AI couldn't prove its enclave just now, so nothing was sent. Try again in a minute.";
const UNSIGNED = "NEAR AI's reply couldn't be checked as coming from its enclave, so it wasn't used. Try again in a minute.";
const states = new Map();
function stateFor(conn, model, deps) {
  const url = new URL(conn.baseUrl);
  const key = [url.origin, url.pathname, crypto.createHash("sha256").update(String(conn.apiKey || "")).digest("hex"), model].join("|");
  let st = states.get(key);
  if (!st || st.deps !== deps) {
    st = { host: url.hostname, port: Number(url.port) || 443, prefix: url.pathname.replace(/\/+$/, ""), apiKey: conn.apiKey, model, deps };
    st.agent = new ProvenAgent(st);
    states.set(key, st);
  }
  return st;
}

// Where a slow request's time went: waiting for a connection (each new one
// proves the enclave first), then for the first word, then the rest. Said
// only past a few seconds. The first reply of a setup run waited 20s and the
// log could not say for what (2026-12-07).
const busy = (agent) => Object.values(agent.sockets || {}).reduce((n, list) => n + list.length, 0);
function timing(st, options) {
  const t0 = Date.now(), before = busy(st.agent), what = /attestation/.test(options.path || "") ? "proof" : "request";
  let connected = 0, first = 0;
  const s = (ms) => (ms / 1000).toFixed(1) + "s";
  return {
    connected() { connected = Date.now() - t0; },
    first() { if (!first) first = Date.now() - t0; },
    done() { const all = Date.now() - t0; if (connected > 3000 || all > 20000) console.log(`[near] ${what}: ${s(connected)} for a connection (${before} busy), first word at ${s(first)}, ${s(all)} in all`); },
    stopped() { const all = Date.now() - t0; if (all > 3000) console.log(`[near] ${what} stopped after ${s(all)}, ${connected ? `${s(connected)} for a connection${first ? `, first word at ${s(first)}` : ", no word yet"}` : `still waiting for a connection (${before} busy)`}`); },
  };
}

function send(st, options, build, onData) {
  return new Promise((resolve, reject) => {
    const req = https.request({ agent: st.agent, host: st.host, port: st.port, servername: st.host, ...options });
    const clock = timing(st, options);
    let sent = null;
    req.once("socket", (socket) => {
      clock.connected();
      const evidence = st.agent.evidence.get(socket);
      if (!evidence) return req.destroy(new Error("an unproven connection"));
      try { sent = build ? build(evidence) : null; } catch (e) { return req.destroy(e); }
      if (sent?.headers) for (const [k, v] of Object.entries(sent.headers)) req.setHeader(k, v);
      req.end(sent?.bytes);
    });
    req.once("response", (res) => {
      const parts = [];
      res.on("data", (d) => { clock.first(); parts.push(d); if (onData && res.statusCode >= 200 && res.statusCode < 300) onData(d, sent); });
      res.once("end", () => { clock.done(); resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(parts), evidence: st.agent.evidence.get(req.socket), sent }); });
      res.once("error", reject);
      res.once("close", () => { if (!res.complete) reject(new Error("the reply was cut short")); });
    });
    req.once("error", reject);
    if (options.signal) options.signal.addEventListener("abort", () => { clock.stopped(); req.destroy(options.signal.reason || new Error("aborted")); }, { once: true });
  });
}

const DEFAULT_DEPS = { verifyQuote: verifyQuoteDefault, verifySnp: verifySnpDefault, attestGpu: attestGpuDefault, fetchPublished: fetchPublishedDefault };
// Tests give stand-ins for Intel's, AMD's, NVIDIA's and GitHub's answers, a certificate to trust
// and shorter waits; nothing else ever changes these.
let deps = DEFAULT_DEPS;
function useDeps(d) { deps = d ? { ...DEFAULT_DEPS, ...d } : DEFAULT_DEPS; }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A reply written out as it is made (stream: true) comes as server-sent
// events, one JSON piece in each. Returns what to give the bytes to as they
// arrive; each whole piece goes to `each`, whose own trouble stops nothing.
function pieces(each) {
  const decoder = new StringDecoder("utf8");
  let rest = "", warned = false;
  return (bytes, sent) => {
    rest += decoder.write(bytes);
    for (let m; (m = /\r?\n\r?\n/.exec(rest));) {
      const event = rest.slice(0, m.index);
      rest = rest.slice(m.index + m[0].length);
      const data = event.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      if (!data || data === "[DONE]") continue;
      let piece;
      try { piece = JSON.parse(data); } catch { continue; }
      try { each(piece, sent); } catch (e) { if (!warned) console.warn(`[near] a piece was not taken: ${String(e.message).slice(0, 120)}`); warned = true; }
    }
  };
}

// A request to NEAR AI, privately: sent only on a proven connection, its
// private fields encrypted to the model enclave, the reply's signature checked
// over the exact bytes and its fields decrypted. Resolves to a fetch-like
// response whose json() is the decrypted, verified reply; rejects with a plain
// sentence when the proof or the reply's signature fails, the check that
// failed beside it (reason) for the log and the maintainer.
//
// sealed: the request was encrypted elsewhere, to a model enclave's key that
// warm gave out and for a reply key only its sender holds ({ modelKey,
// clientKey }, hex): closedhand.com's page does this in a visitor's browser
// (relay below). It goes as it came, only on a connection whose proof names
// that key, and its reply is returned still encrypted once signed for.
//
// onChunk (with stream: true in the body): each piece of the reply is handed
// over as it arrives, decrypted here unless sealed, before the signature can
// be checked, which covers the whole stream and so comes last. What is shown
// from the pieces is therefore taken back if this rejects, and nothing in them
// is acted on before it resolves; nobody but the holder of the reply key could
// read them either way.
async function privately(conn, model, endpoint, body, encrypt, decrypt, options = {}) {
  const { signal, sealed, onChunk, hint, again } = options, askedAt = Date.now();
  if (signal?.aborted) throw signal.reason;
  const st = stateFor(conn, model, deps);
  const auth = { Authorization: "Bearer " + conn.apiKey, "Content-Type": "application/json", Accept: onChunk ? "text/event-stream" : "application/json", "Accept-Encoding": "identity" };
  let result, streamId = null, unread = null;
  try {
    result = await send(st, { method: "POST", path: st.prefix + endpoint, headers: auth, signal }, (evidence) => {
      const keys = sealed ? null : clientKeys();
      const modelKey = sealed ? evidence.models.map((m) => m.publicKey).find((k) => k.toString("hex") === sealed.modelKey) : evidence.modelKey;
      if (!modelKey) throw Object.assign(new Error("encrypted to a key this connection's proof does not name"), { provenKey: evidence.modelKey.toString("hex") });
      const bytes = Buffer.from(JSON.stringify(sealed ? body : encrypt(body, modelKey)), "utf8");
      return { bytes, keys, headers: {
        "Content-Length": bytes.length, "X-Signing-Algo": "ed25519", "X-Client-Pub-Key": sealed ? sealed.clientKey : keys.publicHex,
        "X-Model-Pub-Key": modelKey.toString("hex"), "X-Encryption-Version": "2", "X-Encrypt-All-Fields": "true", "x-no-aliasing": "true",
        ...(hint ? { "x-session-id": hint } : {}),
      } };
    }, onChunk && pieces((piece, sent) => {
      streamId = streamId || piece.id;
      let mine = piece;
      // A piece that does not open is no part of the reply: the reply is refused once it ends.
      if (!sealed) { try { mine = decryptPiece(piece, sent.keys.x25519Secret); } catch (e) { unread = unread || e; return; } }
      onChunk(mine);
    }));
  } catch (e) {
    if (signal?.aborted) {
      if (Date.now() - askedAt > 60000) st.agent.forget(PROOF_DOUBTED_MS);
      throw signal.reason;
    }
    // Encrypted to a key the enclave has since replaced: nothing went, and the
    // sender is given the proven key to encrypt to again.
    if (e.provenKey) throw Object.assign(new Error(e.message), { status: 409, code: "near_other_key", key: e.provenKey });
    console.warn(`[near] not sent: ${String(e.message).slice(0, 200)}`);
    // The key refused (as one NEAR has only just made is, for a few seconds):
    // nothing went, and it is said as any provider's refusal is, so callers
    // can tell a refused key from an enclave that could not be proven.
    if (e.status === 401 || e.status === 403) return { ok: false, status: e.status, headers: { get: () => null }, json: async () => ({}) };
    st.agent.forget();
    throw Object.assign(new Error(UNPROVEN), { status: 503, code: "near_unproven", reason: String(e.message).slice(0, 200) });
  }
  const headers = { get: (n) => result.headers[String(n).toLowerCase()] ?? null };
  if (result.status < 200 || result.status >= 300) {
    // No enclave holds that key any more: nothing read it, so it goes again to
    // the one a fresh proof names, once.
    if (result.status === 421) {
      st.agent.forget();
      if (!again) return privately(conn, model, endpoint, body, encrypt, decrypt, { ...options, again: true });
    } else if (result.status >= 500) st.agent.forget(PROOF_DOUBTED_MS);
    // Errors come back in the clear; model-wire reads them as for any provider.
    return { ok: false, status: result.status, headers, json: async () => JSON.parse(result.raw.toString("utf8") || "{}") };
  }
  let reply;
  try {
    if (unread) throw new Error("a piece of the reply could not be opened");
    const json = onChunk ? { id: streamId } : JSON.parse(result.raw.toString("utf8"));
    await checkSignature(st, json.id, model, result.sent.bytes, result.raw, result.evidence, signal);
    reply = sealed || onChunk ? json : decrypt(json, result.sent.keys.x25519Secret);
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    st.agent.forget();
    console.warn(`[near] reply not used: ${String(e.message).slice(0, 200)}`);
    throw Object.assign(new Error(UNSIGNED), { status: 502, code: "near_unsigned", reason: String(e.message).slice(0, 200) });
  }
  return { ok: true, status: result.status, headers, json: async () => reply };
}

// A chat completion, privately. With options.onChunk the reply is asked for as
// it is written: each piece is handed over decrypted as it arrives, and the
// caller puts the reply together from them once this resolves.
function complete(conn, body, options) {
  const { conversation, ...rest } = options || {};
  return privately(conn, body.model, "/chat/completions", { ...body, stream: !!rest.onChunk }, encryptRequest, decryptResponse, { hint: conversation ? conversationHint(conversation) : routingHint(body), ...rest });
}

// NEAR AI's gateway sends a request to a server that already holds the start
// of its prompt only when it can tell which requests share one: from the
// prompt when it can read it, and otherwise from an x-session-id header
// (cloud-api, services/src/completions/affinity.rs; honoured for encrypted
// requests since cloud-api #1507). Without one, an encrypted request went to
// whichever server was free, and a prompt another server held was read again
// at fifty times the price of reading it from that server's cache. The hint
// is what the gateway keys an open prompt by: the first 256 bytes of the
// system prompt and of the first user message, so each conversation keeps
// to a server of its own. A chat names its conversation instead
// (conversationHint): Closedhand puts what it found for a message in front
// of that message only while it is the newest, so a new conversation's
// first message read differently on its second turn, and that turn went to
// another server and read everything again (2026-12-12). Keyed on the system prompt alone, every
// conversation was sent to one server, and as NEAR moves work off a busy
// server (placement, pin_holds), conversations at the same time pushed each
// other off it and were read again (2026-12-12). It is a keyed hash, under a
// key made fresh each run: it says which requests share a start, never what
// the start is.
const HINT_KEY = crypto.randomBytes(32);
function routingHint(body) {
  const text = (m) => (typeof m?.content === "string" ? m.content
    : Array.isArray(m?.content) ? m.content.filter((p) => p?.type === "text").map((p) => p.text || "").join("") : "");
  const messages = body?.messages || [];
  const system = text(messages.find((m) => m?.role === "system" || m?.role === "developer"));
  const user = text(messages.find((m) => m?.role === "user"));
  if (!system && !user) return null;
  const start = (t) => Buffer.from(t, "utf8").subarray(0, 256);
  return crypto.createHmac("sha256", HINT_KEY).update(String(body.model || "")).update("\0").update(start(system)).update("\0").update(start(user)).digest("hex").slice(0, 32);
}
function conversationHint(name) {
  return crypto.createHmac("sha256", HINT_KEY).update("conversation\0").update(String(name)).digest("hex").slice(0, 32);
}

// A picture from a description, privately. NEAR AI's gateway rebuilds a
// picture request from its own fields, in its own order (cloud-api
// ImageGenerationParams), before the enclave hashes and signs it, so it is
// sent in exactly that form and the signature covers the bytes sent.
function image(conn, { model, prompt, n = 1, size }, options) {
  return privately(conn, model, "/images/generations", { model, prompt, n, size, response_format: "b64_json" }, encryptImageRequest, decryptImageResponse, options);
}

// A chat completion whose messages were encrypted elsewhere (privately above,
// sealed), passed on as it came. Its reply's fields stay encrypted. With
// options.onChunk the reply is asked for as it is written, and each piece
// handed over as it arrives.
function relay(conn, body, sealed, options) {
  return privately(conn, body.model, "/chat/completions", { ...body, stream: !!options?.onChunk }, null, null, { ...options, sealed });
}

// A web search, run by NEAR AI's gateway itself, which passes it to Brave.
// The gateway has to read a search to run it, so unlike a chat this is not
// encrypted to a model enclave: it goes on a connection proven to end inside
// the gateway's enclave, holds the words of the search and nothing else, and
// never travels with a conversation. The chat's own model only hands the words
// on: a censored one refused to look up what cocaine feels like. The results
// come in the stream before it writes anything, and the request ends there,
// so nobody waits for, or pays for, an answer that isn't used (2026-12-24).
// Resolves to the results as text; rejects when no search ran.
const SEARCH_WITHIN_MS = 10000;
async function webSearch(conn, query, { model = conn.model, withinMs = SEARCH_WITHIN_MS } = {}) {
  const st = stateFor(conn, conn.model, deps), stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new Error("took too long")), withinMs);
  let found = null;
  const bytes = Buffer.from(JSON.stringify({ model, stream: true, max_tokens: 300, chat_template_kwargs: { enable_thinking: false },
    messages: [{ role: "system", content: "Call web_context_search once, with the user's words exactly as the query. Write nothing else." }, { role: "user", content: query }],
    tools: [{ type: "web_context_search" }] }), "utf8");
  try {
    const res = await send(st, { method: "POST", path: st.prefix + "/chat/completions", signal: stop.signal,
      headers: { Authorization: "Bearer " + conn.apiKey, "Content-Type": "application/json", Accept: "text/event-stream", "Accept-Encoding": "identity" } },
    () => ({ bytes, headers: { "Content-Length": bytes.length } }), pieces((piece) => {
      const delta = piece.choices?.[0]?.delta || {}, result = delta.nearai_tool_result;
      if (result) { if (result.status === "ok" && typeof result.output === "string") found = result.output; stop.abort(new Error("the search failed")); }
    }));
    if (found == null) throw new Error(res.status === 200 ? "no search ran" : `HTTP ${res.status}`);
  } catch (e) { if (found == null) throw stop.signal.aborted ? stop.signal.reason : e; }
  finally { clearTimeout(timer); }
  return found;
}

// A connection opened and proven ahead of a request, so a reply does not wait
// for the proof: nothing goes but the proof and a request for the model list.
// Returns the model enclave's key from that proof, hex.
async function warm(conn, model) {
  const st = stateFor(conn, model, deps);
  const res = await send(st, { method: "GET", path: st.prefix + "/models", headers: { Authorization: "Bearer " + conn.apiKey, Accept: "application/json", "Accept-Encoding": "identity" } });
  return res.evidence.modelKey.toString("hex");
}

// The reply's signature, over the exact bytes received, by the signer the
// proof named: the model enclave's, or the gateway's when it is the one that
// signs. Unavailable for a short while is retried, then refused.
let rewrittenSaid = 0;
async function checkSignature(st, chatId, model, requestBytes, responseBytes, evidence, signal) {
  if (!chatId) throw new Error("the reply has no id to check");
  let sig = null;
  for (let attempt = 0; attempt < 6 && !sig; attempt++) {
    if (attempt) await wait((deps.signatureWaitMs ?? 500) * attempt);
    const q = new URLSearchParams({ signing_algo: "ed25519" });
    const res = await send(st, { method: "GET", path: `${st.prefix}/signature/${encodeURIComponent(chatId)}?${q}`, headers: { Authorization: "Bearer " + st.apiKey, Accept: "application/json", "Accept-Encoding": "identity" }, signal });
    if (res.status === 404) continue;
    if (res.status !== 200) throw new Error(`the signature request returned HTTP ${res.status}`);
    const got = JSON.parse(res.raw.toString("utf8"));
    if (got && typeof got.text === "string" && !got.error_code) sig = got;
  }
  if (!sig) throw new Error("no signature for the reply");
  const sent = sha("sha256", requestBytes).toString("hex"), got = sha("sha256", responseBytes).toString("hex");
  const text = String(sig.text || "");
  let signer;
  if (sig.signature_kind === "provider_tee") {
    // The model enclave signs the request as it reached it, and from 3
    // December 2026 that was NEAR AI's gateway's rewritten copy (inference-proxy
    // #403 went live before cloud-api #1477, which passes requests on
    // untouched), so every reply was refused. What makes a reply this
    // request's holds without that hash: the request is sealed to the proven
    // enclave whole, so the gateway reads and changes none of what it says;
    // the reply is signed by that enclave over the exact bytes received; and
    // it opens only with this request's own one-time key, so it answers no
    // other request. The gateway could still drop or reorder sealed messages,
    // or change a setting sent in the clear, such as max_tokens.
    const [, signedModel, signedRequest, signedReply] = text.match(/^(.*):([0-9a-f]{64}):([0-9a-f]{64})$/) || [];
    if (signedModel !== model) throw new Error("the signature names another model");
    if (signedReply !== got) throw new Error("the signature covers another reply");
    if (signedRequest !== sent && Date.now() - rewrittenSaid > 3600000) {
      rewrittenSaid = Date.now();
      console.log("[near] the enclave signed the gateway's copy of the request; the reply is used");
    }
    // Copies of one model enclave share its key, so the proof can name the
    // same signer more than once; each copy was proven, and the address is the
    // key the signature is checked against.
    const matches = evidence.models.filter((m) => m.algo === sig.signing_algo && m.address === String(sig.signing_address || "").replace(/^0x/i, "").toLowerCase());
    if (!matches.length) throw new Error("the signer is not a proven model enclave");
    signer = matches[0];
  } else if (sig.signature_kind === "gateway") {
    // The gateway signs the exact bytes it was sent and returned.
    if (evidence.gateway.algo !== sig.signing_algo || evidence.gateway.address !== String(sig.signing_address || "").replace(/^0x/i, "").toLowerCase()) throw new Error("the signer is not the proven gateway");
    if (text !== `${sent}:${got}`) throw new Error("the signature covers other bytes");
    signer = evidence.gateway;
  } else throw new Error("the signature names no known signer");
  const sigBytes = hexBytes(sig.signature);
  if (sigBytes.length !== 64) throw new Error("the signature is not an Ed25519 signature");
  if (!crypto.verify(null, Buffer.from(sig.text, "utf8"), ed25519Public(Buffer.from(signer.address, "hex")), sigBytes)) throw new Error("the signature does not verify");
}

// Which of NEAR AI's models can be proven, for the list people choose from:
// those whose attestation report names a model enclave. Models NEAR passes on
// to other companies run outside one ("TEE attestation is not supported for
// external providers"), and an enclave model whose proof fails is left out
// too; complete() above would refuse either. Text models NEAR marks ready are
// asked, eight at a time, once a day per key.
const PROVEN_FOR_MS = 24 * 3600 * 1000;
const proven = new Map();
async function provenModels(conn, models) {
  const id = crypto.createHash("sha256").update(conn.baseUrl + "|" + String(conn.apiKey || "")).digest("hex");
  let known = proven.get(id);
  if (!known || Date.now() - known.at > PROVEN_FOR_MS) { known = { at: Date.now(), ok: new Map() }; proven.set(id, known); }
  const text = models.filter((m) => {
    const into = m.metadata?.input_modalities, out = m.metadata?.output_modalities;
    return (!Array.isArray(into) || into.includes("text")) && (!Array.isArray(out) || out.includes("text")) && m.metadata?.is_ready !== false;
  });
  const todo = text.filter((m) => !known.ok.has(m.id));
  let asked = 0;
  for (let i = 0; i < todo.length; i += 8) {
    await Promise.all(todo.slice(i, i + 8).map(async (m) => {
      try {
        const res = await fetch(`${conn.baseUrl}/attestation/report?model=${encodeURIComponent(m.id)}&signing_algo=ed25519`,
          { headers: { Authorization: "Bearer " + conn.apiKey }, signal: AbortSignal.timeout(15000), redirect: "error" });
        const body = res.ok ? await res.json() : null;
        if (!res.ok) await res.body?.cancel?.().catch(() => {});
        known.ok.set(m.id, Array.isArray(body?.model_attestations) && body.model_attestations.length > 0);
        asked++;
      } catch { /* not kept: asked again next time */ }
    }));
  }
  if (todo.length && !asked) throw Object.assign(new Error("Could not check which NEAR AI models are private just now. Try again in a minute."), { status: 503 });
  // Each as it says it reads: pictures are sent privately too (encryptRequest).
  return text.filter((m) => known.ok.get(m.id));
}

// Whether a connection goes to NEAR AI: by name, or by its address.
function isNear(conn) {
  if (conn?.provider === "near") return true;
  try { return new URL(conn?.baseUrl).hostname === "cloud-api.near.ai"; } catch { return false; }
}

module.exports = { isNear, complete, routingHint, relay, image, webSearch, warm, provenModels, useDeps, verifyQuoteDefault, verifySnpDefault, decodeDstack, fetchCollateral, hchacha20, xchachaSeal, xchachaOpen, edToX25519, clientKeys, seal, open, encryptRequest, decryptResponse, replayRtmr3, checkReport, checkEvidence, checkDeployments, ACCEPTED_TCB };

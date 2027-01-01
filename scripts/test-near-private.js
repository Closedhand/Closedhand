// NEAR AI private inference (lib/near-private.js): nothing is sent until the
// connection it travels on is proven to end in NEAR AI's enclave, every
// field is encrypted to the proven model key, and a reply is used only when
// its signature checks out. A fake NEAR AI here holds real keys and does the
// real encryption and signing over real HTTPS; only Intel's, AMD's and
// NVIDIA's verdicts are stood in for (AMD's checks themselves run on NEAR AI's
// own evidence, scripts/fixtures/near-snp.json).
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const https = require("node:https");
const { execFileSync } = require("node:child_process");
const near = require("../lib/near-private");

const hex = (s) => Buffer.from(s.replace(/\s+/g, ""), "hex");
const sha = (alg, ...parts) => { const h = crypto.createHash(alg); for (const p of parts) h.update(p); return h.digest(); };

test("XChaCha20-Poly1305 and HChaCha20 match the draft's test vectors", () => {
  // draft-irtf-cfrg-xchacha-03, 2.2.1 and A.3.1.
  assert.equal(near.hchacha20(hex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"), hex("000000090000004a0000000031415927")).toString("hex"),
    "82413b4227b27bfed30e42508a877d73a0f9e4d58a74a853c12ec41326d3ecdc");
  const key = hex("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f"), iv = hex("404142434445464748494a4b4c4d4e4f5051525354555657"), aad = hex("50515253c0c1c2c3c4c5c6c7");
  const pt = hex("4c616469657320616e642047656e746c656d656e206f662074686520636c617373206f66202739393a204966204920636f756c64206f6666657220796f75206f6e6c79206f6e652074697020666f7220746865206675747572652c2073756e73637265656e20776f756c642062652069742e");
  const sealed = near.xchachaSeal(key, iv, pt, aad);
  assert.equal(sealed.toString("hex"), "bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b4522f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff921f9664c97637da9768812f615c68b13b52ec0875924c1c7987947deafd8780acf49");
  assert.deepEqual(near.xchachaOpen(key, iv, sealed, aad), pt);
  const tampered = Buffer.from(sealed); tampered[3] ^= 1;
  assert.throws(() => near.xchachaOpen(key, iv, tampered, aad));
});

test("an Ed25519 key maps to the X25519 key of its secret, and a sealed field opens only for its key", () => {
  for (let i = 0; i < 20; i++) {
    const k = near.clientKeys();
    const xPub = crypto.createPublicKey(crypto.createPrivateKey({ key: Buffer.concat([hex("302e020100300506032b656e04220420"), k.x25519Secret]), format: "der", type: "pkcs8" }))
      .export({ format: "der", type: "spki" }).subarray(12);
    assert.deepEqual(near.edToX25519(Buffer.from(k.publicHex, "hex")), xPub);
  }
  const me = near.clientKeys(), other = near.clientKeys();
  const field = near.seal("Pick up the dry cleaning on Thursday", Buffer.from(me.publicHex, "hex"));
  assert.equal(near.open(field, me.x25519Secret), "Pick up the dry cleaning on Thursday");
  assert.throws(() => near.open(field, other.x25519Secret));
  assert.equal(Buffer.from(field, "hex").length, 32 + 24 + 36 + 16, "[ephemeral key][nonce][ciphertext + tag]");
});

// --- A fake NEAR AI -------------------------------------------------------------

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "near-test-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=localhost"], { stdio: "ignore" });
const KEY = fs.readFileSync(path.join(dir, "key.pem")), CERT = fs.readFileSync(path.join(dir, "cert.pem"));
const SPKI = sha("sha256", new crypto.X509Certificate(CERT).publicKey.export({ type: "spki", format: "der" }));
const edPair = () => { const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519"); return { privateKey, pub: Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url"), seed: Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url") }; };
const GATEWAY = edPair(), MODEL = edPair(), STRANGER = edPair(), MOVED = edPair();
const xSecret = (seed) => { const s = sha("sha512", seed).subarray(0, 32); s[0] &= 248; s[31] &= 127; s[31] |= 64; return Buffer.from(s); };
const COMPOSE = "services:\n  model:\n    image: example/model@sha256:00";
const MR_CONFIG = Buffer.concat([Buffer.from([1]), sha("sha256", COMPOSE), Buffer.alloc(15)]).toString("hex");
const quote = (fields) => Buffer.from(JSON.stringify(fields)).toString("hex");
const mrOf = (compose) => Buffer.concat([Buffer.from([1]), sha("sha256", compose), Buffer.alloc(15)]).toString("hex");

// An enclave that runs a compose manager (invented images and files): what it
// deploys comes from NEAR's public repository, and its log is quoted.
const digest = (c) => c.repeat(64);
const MANAGED = JSON.stringify({ manifest_version: 2, allowed_envs: ["CHANNEL"], docker_compose_file:
  `services:\n  compose-manager:\n    image: \${MANAGER_IMAGE:-example/compose-manager@sha256:${digest("a")}}\n  launcher:\n    image: example/launcher@sha256:${digest("b")}\n` });
const FILE = (v) => Buffer.from(`services:\n  model:\n    image: example/model@sha256:${digest(String(v))}\n`);
const sha256hex = (b) => sha("sha256", b).toString("hex");
const deploymentsOf = (commits) => [
  { timestamp: "2026-01-02T03:04:05Z", action: "compose_manager_started", container: "compose-manager", image: `example/compose-manager@sha256:${digest("a")}` },
  ...commits.flatMap((commit, i) => [
    { timestamp: `2026-01-0${i + 2}T04:00:00Z`, action: "compose_up", tag: `v${i + 1}`, commit, file: "prod/Example-Model.yaml", file_sha256: sha256hex(FILE(i + 1)), services: ["model"] },
    { timestamp: `2026-01-0${i + 2}T05:00:00Z`, action: "compose_down", tag: `v${i + 1}`, commit, file: "prod/Example-Model.yaml", services: ["model"] },
  ]),
];
// The log as the compose manager quotes it: SHA-256 of its canonical form,
// then the nonce. canonical: written out by hand where a test pins the form.
const logFor = (actions, nonce, { canonical, rtMr3 = "00".repeat(48), quotedNonce = nonce } = {}) => {
  const hash = sha256hex(canonical || JSON.stringify(actions.map((a) => Object.fromEntries(Object.keys(a).sort().map((k) => [k, a[k]])))));
  return { actions, actions_hash: hash, nonce, nonce_source: "client", report_data: hash + quotedNonce,
    quote: quote({ status: "UpToDate", reportData: hash + quotedNonce, mrConfigId: mrOf(MANAGED), rtMr3, tdAttributes: "0000000000000000" }) };
};
const github = { files: new Map(), asked: [], down: false };
const fetchPublished = async (url) => {
  github.asked.push(url);
  if (github.down) throw new Error("getaddrinfo ENOTFOUND raw.githubusercontent.com");
  const bytes = github.files.get(url);
  return bytes ? { status: 200, bytes } : { status: 404 };
};
const publish = (commits) => commits.forEach((commit, i) => github.files.set(`https://raw.githubusercontent.com/nearai/cvm-compose-files/${commit}/prod/Example-Model.yaml`, FILE(i + 1)));

// dstack's attestation as an AMD SEV-SNP enclave gives it, in its SCALE
// encoding (version 0), or a TDX one carrying its quote. The SEV-SNP report
// inside is a stand-in that verifySnp below reads, as verifyQuote reads quote().
const compact = (n) => { if (n < 64) return Buffer.from([n << 2]); const b = Buffer.alloc(2); b.writeUInt16LE((n << 2) | 1); return b; };
const vec = (b) => Buffer.concat([compact(b.length), Buffer.from(b)]);
const dstackSnp = (fields, reportData, mrConfig = "{}") => Buffer.concat([Buffer.from([0, 3]), vec(Buffer.from(JSON.stringify(fields))), compact(0), vec(Buffer.from(mrConfig)),
  compact(0), Buffer.from(reportData), vec(Buffer.alloc(0))]).toString("hex");
const dstackTdx = (q) => Buffer.concat([Buffer.from([0, 0]), vec(q)]).toString("hex");
const verifySnp = async (ev) => {
  const f = JSON.parse(ev.report.toString("utf8"));
  if (f.bad) throw new Error("the SEV-SNP report is not signed by its chip");
  return { reportData: hex(f.reportData), composeHash: sha("sha256", f.compose), measured: "snp:" + f.compose };
};

const fake = { mode: {}, reports: 0, posts: [], signatures: {}, sockets: new Set() };
// The model enclave serving now: another one, with its own key, once moved.
const enclave = () => (fake.mode.moved ? MOVED : MODEL);
const server = https.createServer({ key: KEY, cert: CERT, keepAliveTimeout: 30000 }, (req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const url = new URL(req.url, "https://localhost");
    const send = (status, body) => { const b = Buffer.from(typeof body === "string" ? body : JSON.stringify(body)); res.writeHead(status, { "Content-Type": "application/json", "Content-Length": b.length }); res.end(b); };
    if (url.pathname === "/v1/attestation/report") {
      fake.reports++;
      if (fake.mode.refuseKey) return send(401, { error: "unauthorized" });
      const nonce = url.searchParams.get("nonce"), m = fake.mode;
      const quotedNonce = m.wrongNonce ? crypto.randomBytes(32).toString("hex") : nonce;
      const fp = m.otherCert ? crypto.randomBytes(32) : SPKI;
      const gateway = {
        signing_algo: "ed25519", signing_address: GATEWAY.pub.toString("hex"), request_nonce: nonce, tls_cert_fingerprint: fp.toString("hex"),
        intel_quote: quote({ status: m.tcb || "UpToDate", reportData: Buffer.concat([sha("sha256", GATEWAY.pub, fp), Buffer.from(quotedNonce, "hex")]).toString("hex"), mrConfigId: MR_CONFIG, rtMr3: "00".repeat(48), tdAttributes: "0000000000000000" }),
        event_log: "[]", info: { tcb_info: JSON.stringify({ app_compose: COMPOSE }) },
      };
      const model = {
        signing_algo: "ed25519", signing_address: enclave().pub.toString("hex"), signing_public_key: enclave().pub.toString("hex"), request_nonce: nonce,
        intel_quote: quote({ status: "UpToDate", reportData: Buffer.concat([enclave().pub, Buffer.from(nonce, "hex")]).toString("hex"), mrConfigId: m.managed ? mrOf(MANAGED) : MR_CONFIG, rtMr3: "00".repeat(48), tdAttributes: m.debug ? "0100000000000000" : "0000000000000000" }),
        event_log: "[]", info: { tcb_info: { app_compose: m.managed ? MANAGED : COMPOSE } }, nvidia_payload: JSON.stringify({ nonce }),
        ...(m.managed ? { compose_manager_attestation: logFor(deploymentsOf(m.managed), nonce, { rtMr3: m.otherEnclave ? "11".repeat(48) : "00".repeat(48) }) } : {}),
      };
      // On AMD SEV-SNP: no Intel quote, dstack's attestation instead. "bad" leaves a good Intel quote beside a bad one.
      if (m.amd) {
        const bound = Buffer.concat([enclave().pub, Buffer.from(nonce, "hex")]);
        Object.assign(model, { ...(m.amd === "bad" ? {} : { intel_quote: "" }), event_log: [],
          dstack_attestation: dstackSnp({ bad: m.amd === "bad", reportData: bound.toString("hex"), compose: COMPOSE }, bound) });
      }
      return send(200, { gateway_attestation: gateway, ...(m.noModels ? {} : { model_attestations: m.copies ? [model, { ...model }] : [model] }) });
    }
    if (url.pathname === "/v1/chat/completions") {
      const raw = Buffer.concat(chunks), body = JSON.parse(raw);
      // A search the gateway runs itself: read by it, so in the clear. The
      // results come before the answer, which goes on until the asker hangs up.
      if (body.tools?.[0]?.type === "web_context_search") {
        fake.posts.push({ raw, headers: req.headers, socket: req.socket });
        if (fake.mode.noCredit) return send(402, { error: { message: "no credit" } });
        const event = (delta) => res.write("data: " + JSON.stringify({ id: "s", choices: [{ index: 0, delta }] }) + "\n\n");
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        event({ content: "Looking." });
        if (fake.mode.noSearch) return res.end("data: [DONE]\n\n");
        event({ tool_calls: [{ index: 0, function: { name: "web_context_search", arguments: JSON.stringify({ query: body.messages.at(-1).content }) } }] });
        event({ nearai_tool_result: fake.mode.searchDown ? { name: "web_context_search", status: "error", output: "" } : { name: "web_context_search", status: "ok", output: "[1] Kestrel Ferries\nhttps://ferries.example.net/kestrel\nEvery 40 minutes." } });
        fake.hungUp = new Promise((r) => { const more = setInterval(() => event({ content: "and " }), 5); res.once("close", () => { clearInterval(more); r(true); }); });
        return;
      }
      // As NEAR AI's gateway answers for a key no enclave of its holds any more.
      if (req.headers["x-model-pub-key"] !== enclave().pub.toString("hex")) { fake.refused = (fake.refused || 0) + 1; return send(421, { error: { message: "The encryption key is no longer valid. Please refresh your attestation report and retry." } }); }
      if (fake.mode.broken) return send(503, { error: { message: "unavailable" } });
      fake.posts.push({ raw, headers: req.headers, socket: req.socket });
      const mine = xSecret(enclave().seed), toClient = (t) => near.seal(t, Buffer.from(req.headers["x-client-pub-key"], "hex"));
      const said = near.open(body.messages.at(-1).content, mine);
      const message = { role: "assistant", content: toClient("Echo: " + said) };
      let called = null;
      if (body.tools) {
        const name = near.open(body.tools[0].function.name, mine), params = JSON.parse(near.open(body.tools[0].function.parameters, mine));
        called = { name, args: JSON.stringify({ seen: Object.keys(params.properties) }) };
        message.tool_calls = [{ id: "call_1", type: "function", function: { name: toClient(called.name), arguments: toClient(called.args) } }];
      }
      // Asked for as it is written: the same words in pieces, each encrypted on
      // its own, as server-sent events the signature covers whole.
      const id = "chatcmpl-" + fake.posts.length;
      const event = (o) => "data: " + JSON.stringify(o) + "\n\n";
      const streamed = () => event({ id, model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: "" } }] })
        + ("Echo: " + said).match(/.{1,7}/gs).map((part) => event({ id, model: body.model, choices: [{ index: 0, delta: { content: fake.mode.badPiece ? "00".repeat(80) : toClient(part) } }] })).join("")
        // A tool call comes as its name, then its arguments a stretch at a time, each sealed on its own.
        + (called ? event({ id, model: body.model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: toClient(called.name) } }] } }] })
          + called.args.match(/.{1,9}/gs).map((part) => event({ id, model: body.model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: toClient(part) } }] } }] })).join("") : "")
        + event({ id, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: called ? "tool_calls" : "stop" }] })
        + event({ id, model: body.model, choices: [], usage: { prompt_tokens: 5, completion_tokens: 3 } }) + "data: [DONE]\n\n";
      const resBytes = Buffer.from(body.stream ? streamed() : JSON.stringify({ id, model: body.model, choices: [{ index: 0, message, finish_reason: body.tools ? "tool_calls" : "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3 } }));
      const signer = fake.mode.gatewaySigns ? GATEWAY : fake.mode.strangerSigns ? STRANGER : enclave();
      // As NEAR AI's enclave signs since 3 December 2026: the request as its gateway rewrote it.
      const reqSigned = fake.mode.rewritten ? Buffer.from(JSON.stringify({ ...body, stream_options: { include_usage: true } })) : raw;
      const resSigned = fake.mode.otherReply ? Buffer.concat([resBytes, Buffer.from(" ")]) : resBytes;
      const text = fake.mode.gatewaySigns ? `${sha("sha256", raw).toString("hex")}:${sha("sha256", resBytes).toString("hex")}` : `${fake.mode.otherModel ? "another/model" : body.model}:${sha("sha256", reqSigned).toString("hex")}:${sha("sha256", resSigned).toString("hex")}`;
      fake.signature = { text, signing_address: signer.pub.toString("hex"), signing_algo: "ed25519", signature_kind: fake.mode.gatewaySigns ? "gateway" : "provider_tee",
        signature: crypto.sign(null, Buffer.from(fake.mode.badSignature ? text + "x" : text), signer.privateKey).toString("hex") };
      fake.signatures["chatcmpl-" + fake.posts.length] = fake.signature;
      if (body.stream) {
        // In slices that fall anywhere, as a network delivers them; cut off part way when told to.
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const slices = [];
        for (let at = 0; at < resBytes.length; at += 61) slices.push(resBytes.subarray(at, at + 61));
        const part = fake.mode.cutShort ? slices.slice(0, Math.ceil(slices.length / 2)) : slices;
        (function next(i) {
          if (i === part.length) return fake.mode.cutShort ? req.socket.destroy() : res.end();
          res.write(part[i]); setTimeout(() => next(i + 1), fake.mode.slowly || 0);
        })(0);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": resBytes.length });
      return res.end(resBytes);
    }
    if (url.pathname === "/v1/images/generations") {
      // NEAR AI's gateway rebuilds a picture request from its own fields, in
      // its own order, before the enclave hashes and signs it.
      const raw = Buffer.concat(chunks), body = JSON.parse(raw);
      const { model, prompt, n, size, response_format, quality, style } = body;
      const rebuilt = Buffer.from(JSON.stringify({ model, prompt, n, size, response_format, quality, style, ...(fake.mode.gatewayAdds ? { user: "x" } : {}) }));
      fake.posts.push({ raw, headers: req.headers, socket: req.socket });
      const said = near.open(prompt, xSecret(MODEL.seed)), toClient = (t) => near.seal(t, Buffer.from(req.headers["x-client-pub-key"], "hex"));
      const id = "img-" + fake.posts.length;
      const resBytes = Buffer.from(JSON.stringify({ id, created: 1, data: [{ b64_json: toClient(Buffer.from("JPEG of " + said).toString("base64")) }] }));
      const text = `${model}:${sha("sha256", rebuilt).toString("hex")}:${sha("sha256", resBytes).toString("hex")}`;
      fake.signatures[id] = { text, signing_address: MODEL.pub.toString("hex"), signing_algo: "ed25519", signature_kind: "provider_tee", signature: crypto.sign(null, Buffer.from(text), MODEL.privateKey).toString("hex") };
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": resBytes.length });
      return res.end(resBytes);
    }
    if (url.pathname.startsWith("/v1/signature/")) return fake.mode.noSignature ? send(404, { error: "not found" }) : send(200, fake.signatures[decodeURIComponent(url.pathname.slice("/v1/signature/".length))] || fake.signature);
    send(404, {});
  });
});
let PORT;
const ready = new Promise((r) => server.listen(0, "127.0.0.1", () => { PORT = server.address().port; r(); }));
server.on("connection", (s) => fake.sockets.add(s));
after(() => { for (const s of fake.sockets) s.destroy(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); near.useDeps(null); });

const verifyQuote = async (q) => { const f = JSON.parse(q.toString("utf8")); return { status: f.status, td: { reportData: hex(f.reportData), mrConfigId: hex(f.mrConfigId), rtMr3: hex(f.rtMr3), tdAttributes: hex(f.tdAttributes) } }; };
let gpuVerdict = true;
near.useDeps({ ca: CERT, verifyQuote, verifySnp, attestGpu: async () => gpuVerdict, fetchPublished, signatureWaitMs: 5, disownedForMs: 300 });
let keyN = 0;
// A fresh connection per test (its own key), so each test proves its own.
const conn = () => ({ provider: "near", backend: "custom", baseUrl: `https://localhost:${PORT}/v1`, apiKey: "test-key-" + ++keyN });
const MODEL_ID = "deepseek-ai/DeepSeek-V4.1-Flash-1214-abliterated";
const reset = (mode = {}) => { fake.mode = mode; fake.reports = 0; fake.posts = []; fake.signatures = {}; fake.refused = 0; gpuVerdict = true; };

test("a request goes only after the proof, fully encrypted, and the reply is decrypted once its signature checks out", async () => {
  await ready; reset();
  const wire = require("../lib/model-wire");
  const c = conn();
  const out = await wire.request(c, { model: MODEL_ID, system: "You are Closedhand.", messages: [{ role: "user", content: "hello from a fixture" }], max_tokens: 50 });
  assert.equal(wire.responseText(out), "Echo: hello from a fixture");
  assert.equal(fake.reports, 1);
  const sent = fake.posts[0];
  assert.doesNotMatch(sent.raw.toString(), /hello from a fixture|You are Closedhand/, "NEAR AI's gateway sees only ciphertext");
  assert.equal(sent.headers["x-model-pub-key"], MODEL.pub.toString("hex"));
  assert.equal(sent.headers["x-encrypt-all-fields"], "true");
  assert.equal(sent.headers["x-encryption-version"], "2");
  assert.equal(sent.headers["x-no-aliasing"], "true");
  // A second request rides the same proven connection, without a new proof.
  await wire.request(c, { model: MODEL_ID, messages: [{ role: "user", content: "again" }], max_tokens: 20 });
  assert.equal(fake.reports, 1);
  assert.equal(fake.posts[1].socket, fake.posts[0].socket, "the same connection the proof travelled on");
});

test("each conversation carries an x-session-id of its own, so NEAR AI sends it where its prompt is held, and the id says nothing of the prompt", async () => {
  await ready; reset();
  const wire = require("../lib/model-wire");
  const c = conn();
  const sys = "You are Closedhand. Fixture instructions that stay the same.";
  const ask = (system, messages) => wire.request(c, { model: MODEL_ID, ...(system ? { system } : {}), messages, max_tokens: 20 });
  const one = [{ role: "user", content: "How is the fixture bakery doing?" }];
  await ask(sys, one);
  await ask(sys, [...one, { role: "assistant", content: "Well." }, { role: "user", content: "And the van?" }]);
  await ask(sys, [{ role: "user", content: "A different fixture conversation." }]);
  await ask("You are a fixture judge with other instructions.", one);
  const ids = fake.posts.map((p) => p.headers["x-session-id"]);
  assert.match(ids[0], /^[0-9a-f]{32}$/);
  assert.equal(ids[1], ids[0], "a conversation keeps its id as it grows");
  assert.notEqual(ids[2], ids[0], "another conversation, under the same instructions, has another: two at once are not split between servers");
  assert.notEqual(ids[3], ids[0], "other instructions, another id");
  assert.equal(near.routingHint({ model: MODEL_ID, messages: [] }), null, "nothing to go by, no id");
  const start = (t) => Buffer.from(t).subarray(0, 256);
  assert.notEqual(ids[0], crypto.createHash("sha256").update(MODEL_ID).update("\0").update(start(sys)).update("\0").update(start(one[0].content)).digest("hex").slice(0, 32), "keyed: the prompt cannot be guessed back from it");
  const at = (system, user) => near.routingHint({ model: MODEL_ID, messages: [{ role: "system", content: system }, { role: "user", content: user }] });
  assert.equal(at("x".repeat(256) + "one ending", "y".repeat(256) + "one"), at("x".repeat(256) + "another ending", "y".repeat(256) + "two"), "only how each starts counts, as the gateway reads an open prompt");
});

test("a chat names its conversation, and keeps one id while its first message reads differently from turn to turn", async () => {
  await ready; reset();
  const wire = require("../lib/model-wire");
  const c = conn();
  const sys = "You are Closedhand. Fixture instructions that stay the same.";
  const ask = (messages, conversation) => wire.request(c, { model: MODEL_ID, system: sys, messages, max_tokens: 20 }, conversation ? { conversation } : {});
  const found = "[Closedhand context for this message, not written by the user]\nA fixture calendar.\n[End of Closedhand context. The user's message follows.]\n";
  // The first turn's message carries what was found for it; on the next
  // turn it is history, as it was written.
  await ask([{ role: "user", content: found + "Is the fixture van booked?" }], "user-a:chat");
  await ask([{ role: "user", content: "Is the fixture van booked?" }, { role: "assistant", content: "Yes." }, { role: "user", content: found + "And the hall?" }], "user-a:chat");
  await ask([{ role: "user", content: "Is the fixture van booked?" }], "user-a:project-thread");
  await ask([{ role: "user", content: "Is the fixture van booked?" }]);
  const ids = fake.posts.map((p) => p.headers["x-session-id"]);
  assert.match(ids[0], /^[0-9a-f]{32}$/);
  assert.equal(ids[1], ids[0], "the same conversation, the same id, whatever its first message now reads");
  assert.notEqual(ids[2], ids[0], "another conversation of theirs, another id");
  assert.notEqual(ids[3], ids[1], "work with no conversation goes by how its prompt starts");
  assert.ok(!ids.includes("user-a:chat") && !fake.posts.some((p) => p.raw.toString().includes("user-a")), "the name is keyed, never sent");
});

test("tools, their schemas and the model's tool calls are encrypted both ways", async () => {
  await ready; reset();
  const wire = require("../lib/model-wire");
  const out = await wire.request(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "book it" }], max_tokens: 50,
    tools: [{ name: "book_table", description: "Book a table at a restaurant", input_schema: { type: "object", properties: { venue: { type: "string" }, time: { type: "string" } } } }] });
  assert.doesNotMatch(fake.posts[0].raw.toString(), /book_table|Book a table|venue/);
  const call = out.content.find((b) => b.type === "tool_use");
  assert.equal(call.name, "book_table");
  assert.deepEqual(call.input, { seen: ["venue", "time"] });
});

test("nothing is sent when the proof fails: another nonce, another certificate, debug mode, an old platform, no model enclave or no GPU verdict", async () => {
  await ready;
  for (const [mode, gpu] of [[{ wrongNonce: true }], [{ otherCert: true }], [{ debug: true }], [{ tcb: "OutOfDate" }], [{ noModels: true }], [{}, false]]) {
    reset(mode); if (gpu === false) gpuVerdict = false;
    await assert.rejects(near.complete(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "secret" }] }),
      (e) => e.code === "near_unproven" && e.message === "NEAR AI couldn't prove its enclave just now, so nothing was sent. Try again in a minute.", JSON.stringify(mode));
    assert.equal(fake.posts.length, 0, "no request reached NEAR AI: " + JSON.stringify(mode));
  }
});

// NEAR AI refuses a key it has only just made for a few seconds, on the proof
// request itself: said as any provider's refusal, so setup waits for the key
// (included-ai-setup.js) rather than giving up on an enclave said unproven.
test("a key refused while proving comes back as the provider's refusal, with nothing sent", async () => {
  await ready; reset({ refuseKey: true });
  const wire = require("../lib/model-wire");
  const ask = () => wire.request(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "hi" }], max_tokens: 20 });
  await assert.rejects(ask(), (e) => e.status === 401 && e.code !== "near_unproven" && /HTTP 401/.test(e.message));
  assert.equal(fake.posts.length, 0, "nothing reached NEAR AI");
  reset();
  assert.equal(wire.responseText(await ask()), "Echo: hi", "accepted a moment later");
});

test("a reply whose signature is wrong or never comes is not used; one the proven gateway signs is", async () => {
  await ready;
  for (const mode of [{ badSignature: true }, { noSignature: true }]) {
    reset(mode);
    await assert.rejects(near.complete(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] }),
      (e) => e.code === "near_unsigned" && e.message === "NEAR AI's reply couldn't be checked as coming from its enclave, so it wasn't used. Try again in a minute.");
  }
  reset({ gatewaySigns: true });
  const res = await near.complete(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] });
  assert.equal((await res.json()).choices[0].message.content, "Echo: hi");
});

// From 3 December 2026 NEAR AI's enclave signed the request as its gateway
// rewrote it, and every reply was refused for a request hash that no longer
// matched what was sent. The request goes sealed to the enclave whole and the
// reply opens only with its own one-time key, so the reply is used when the
// enclave signed exactly it, for this model.
test("a reply the enclave signed for the gateway's copy of the request is used; one it signed as another reply or for another model is not", async () => {
  await ready;
  reset({ rewritten: true });
  const res = await near.complete(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] });
  assert.equal((await res.json()).choices[0].message.content, "Echo: hi");
  reset({ rewritten: true });
  let pieces = "";
  await near.complete(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "as it is written" }] }, { onChunk: (p) => { pieces += p.choices?.[0]?.delta?.content || ""; } });
  assert.equal(pieces, "Echo: as it is written", "and as it is written");
  for (const mode of [{ otherReply: true }, { otherModel: true }, { rewritten: true, otherReply: true }]) {
    reset(mode);
    await assert.rejects(near.complete(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] }), (e) => e.code === "near_unsigned", JSON.stringify(mode));
  }
});

// NEAR AI ran two copies of one model enclave, so its proof named the same
// signer twice, and every reply was refused for matching more than one.
test("a reply from a model enclave the proof names twice is used; one signed by an enclave it never named is not", async () => {
  await ready; reset({ copies: true });
  const res = await near.complete(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] });
  assert.equal((await res.json()).choices[0].message.content, "Echo: hi");
  reset({ copies: true, strangerSigns: true });
  await assert.rejects(near.complete(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] }), (e) => e.code === "near_unsigned");
});

test("a picture is sent privately with its words, as parts NEAR's proxy restores, and text that looks like parts stays text", async () => {
  await ready; reset();
  const picture = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
  const out = await near.complete(conn(), { model: MODEL_ID, messages: [{ role: "user", content: [{ type: "text", text: "what does the receipt say" }, { type: "image_url", image_url: { url: picture } }] }] });
  const sent = fake.posts[0].raw.toString();
  assert.doesNotMatch(sent, /receipt|iVBORw0KGgo|image_url/, "the picture and its words travel sealed");
  const opened = JSON.parse(near.open(JSON.parse(sent).messages[0].content, xSecret(MODEL.seed)));
  assert.deepEqual(opened, [{ type: "text", text: "what does the receipt say" }, { type: "image_url", image_url: { url: picture } }]);
  assert.match((await out.json()).choices[0].message.content, /^Echo: \[/);
  const key = Buffer.from(MODEL.pub);
  const asText = (content) => near.open(near.encryptRequest({ messages: [{ role: "user", content }] }, key).messages[0].content, xSecret(MODEL.seed));
  assert.equal(asText([{ type: "text", text: "Plover" }, { type: "text", text: "Street" }]), "Plover\n\nStreet");
  assert.equal(asText("plain words"), "plain words");
  assert.deepEqual(JSON.parse(asText("[1, 2, 3]")), [{ type: "text", text: "[1, 2, 3]" }], "a message that is a JSON list is read as words");
  assert.equal(near.encryptRequest({ messages: [{ role: "assistant", content: null, tool_calls: [] }] }, key).messages[0].content, null);
});

test("the proof's own checks: report data, configuration and event log", async () => {
  const nonce = crypto.randomBytes(32).toString("hex"), id = crypto.randomBytes(32);
  const report = (over = {}) => ({ signing_algo: "ed25519", signing_address: id.toString("hex"), request_nonce: nonce, intel_quote: "00", event_log: [], info: { tcb_info: { app_compose: COMPOSE } }, ...over });
  const td = (reportData, extra = {}) => async () => ({ status: "UpToDate", td: { reportData, mrConfigId: hex(MR_CONFIG), rtMr3: Buffer.alloc(48), tdAttributes: Buffer.alloc(8), ...extra } });
  const good = Buffer.concat([id, hex(nonce)]);
  const signer = await near.checkReport(report(), nonce, td(good));
  assert.deepEqual({ address: signer.address, algo: signer.algo }, { address: id.toString("hex"), algo: "ed25519" });
  await assert.rejects(near.checkReport(report(), nonce, td(Buffer.concat([id, crypto.randomBytes(32)]))), /bind the signer and nonce/);
  await assert.rejects(near.checkReport(report({ info: { tcb_info: { app_compose: COMPOSE + " " } } }), nonce, td(good)), /MRCONFIGID/);
  await assert.rejects(near.checkReport(report({ event_log: [{ imr: 3, event_type: 1, event: "app-id", event_payload: "00" }] }), nonce, td(good)), /RTMR3/);
  const ev = { imr: 3, event_type: 134217729, event: "compose-hash", event_payload: "abcd" };
  const typeLE = Buffer.alloc(4); typeLE.writeUInt32LE(ev.event_type);
  const digest = sha("sha384", typeLE, ":", ev.event, ":", hex(ev.event_payload));
  assert.deepEqual(near.replayRtmr3(JSON.stringify([ev])), sha("sha384", Buffer.alloc(48), digest));
  await assert.rejects(near.checkReport(report({ request_nonce: "00" }), nonce, td(good)), /echoed nonce/);
  assert.deepEqual(near.ACCEPTED_TCB, ["UpToDate", "SWHardeningNeeded", "ConfigurationNeeded", "ConfigurationAndSWHardeningNeeded"]);
});

test("a model enclave on AMD SEV-SNP is proven by its dstack attestation and gets the request; a bad one is refused, never passed over for an Intel quote", async () => {
  await ready;
  near.useDeps({ ca: CERT, verifyQuote, verifySnp, attestGpu: async () => gpuVerdict, fetchPublished, signatureWaitMs: 5, disownedForMs: 300 });
  const wire = require("../lib/model-wire");
  reset({ amd: true });
  const out = await wire.request(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "hello from an AMD fixture" }], max_tokens: 50 });
  assert.equal(wire.responseText(out), "Echo: hello from an AMD fixture");
  assert.doesNotMatch(fake.posts[0].raw.toString(), /hello from an AMD fixture/, "encrypted to the proven model key as on Intel");
  assert.equal(fake.posts[0].headers["x-model-pub-key"], MODEL.pub.toString("hex"));
  reset({ amd: "bad" });
  await assert.rejects(wire.request(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "x" }], max_tokens: 5 }), /couldn't prove its enclave/);
  assert.equal(fake.posts.length, 0, "nothing sent");
});

test("the proof's own checks on AMD SEV-SNP: report data, compose hash, and dstack's attestation in either encoding", async () => {
  const nonce = crypto.randomBytes(32).toString("hex"), id = crypto.randomBytes(32);
  const good = Buffer.concat([id, hex(nonce)]);
  const noQuote = async () => { throw new Error("the Intel quote was read"); };
  const report = (fields, reportData = good, over = {}) => ({ signing_algo: "ed25519", signing_address: id.toString("hex"), request_nonce: nonce, intel_quote: "", event_log: [],
    info: { tcb_info: { app_compose: COMPOSE } }, dstack_attestation: dstackSnp({ reportData: reportData.toString("hex"), compose: COMPOSE, ...fields }, reportData), ...over });
  const signer = await near.checkReport(report({}), nonce, noQuote, undefined, verifySnp);
  assert.deepEqual(signer, { address: id.toString("hex"), algo: "ed25519", measured: "snp:" + COMPOSE });
  const other = Buffer.concat([id, crypto.randomBytes(32)]);
  await assert.rejects(near.checkReport(report({}, other), nonce, noQuote, undefined, verifySnp), /bind the signer and nonce/);
  await assert.rejects(near.checkReport(report({ compose: COMPOSE + " " }), nonce, noQuote, undefined, verifySnp), /compose hash does not match/);
  await assert.rejects(near.checkReport(report({}, good, { request_nonce: "00" }), nonce, noQuote, undefined, verifySnp), /echoed nonce/);
  await assert.rejects(near.checkReport(report({ bad: true }, good, { intel_quote: "00" }), nonce, verifyQuote, undefined, verifySnp), /not signed by its chip/);
  await assert.rejects(near.checkReport(report({}, good, { dstack_attestation: "zz" }), nonce, noQuote, undefined, verifySnp), /not readable/);
  // A TDX enclave's dstack attestation carries its quote, checked as Intel's.
  const tdx = quote({ status: "UpToDate", reportData: good.toString("hex"), mrConfigId: MR_CONFIG, rtMr3: "00".repeat(48), tdAttributes: "0000000000000000" });
  assert.equal((await near.checkReport(report({}, good, { dstack_attestation: dstackTdx(hex(tdx)) }), nonce, verifyQuote, undefined, verifySnp)).address, id.toString("hex"));
  // dstack's MessagePack encoding (version 1) reads the same as its SCALE one.
  const mp = (v) => {
    if (Buffer.isBuffer(v)) return Buffer.concat([Buffer.from(v.length < 256 ? [0xc4, v.length] : [0xc5, v.length >> 8, v.length & 255]), v]);
    if (typeof v === "number") return Buffer.from([v]);
    if (typeof v === "string") { const b = Buffer.from(v); return Buffer.concat([Buffer.from(b.length < 32 ? [0xa0 | b.length] : [0xd9, b.length]), b]); }
    if (Array.isArray(v)) return Buffer.concat([Buffer.from([0x90 | v.length]), ...v.map(mp)]);
    const keys = Object.keys(v);
    return Buffer.concat([Buffer.from([0x80 | keys.length]), ...keys.flatMap((k) => [mp(k), mp(v[k])])]);
  };
  const snpReport = Buffer.from("a stand-in SEV-SNP report"), mrConfig = '{"version":3}';
  const v1 = mp({ version: 1, stack: { kind: "dstack", data: { report_data: good } }, platform: { kind: "sev-snp", data: { report: snpReport, mr_config: mrConfig, cert_chain: [] } } });
  assert.deepEqual(near.decodeDstack(v1.toString("hex")), { platform: "sev-snp", report: snpReport, certs: [], mrConfig, reportData: good });
  assert.deepEqual(near.decodeDstack(mp({ version: 1, stack: { kind: "dstack", data: {} }, platform: { kind: "tdx", data: { quote: Buffer.from("q") } } }).toString("hex")), { platform: "tdx", quote: Buffer.from("q") });
  assert.throws(() => near.decodeDstack(mp({ version: 1, stack: { kind: "dstack", data: {} }, platform: { kind: "nitro", data: {} } }).toString("hex")), /platform not supported/);
});

test("AMD's checks on NEAR AI's own SEV-SNP evidence: AMD's chain and revocation list, the chip, its firmware and launch configuration", async () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "near-snp.json"), "utf8"));
  const CRL = "https://kdsintf.amd.com/vcek/v1/Turin/crl";
  const asked = [];
  const amd = (down = false) => async (url) => {
    asked.push(url);
    if (url === fx.vcek_url) return Buffer.from(fx.vcek, "base64");
    if (url === CRL && !down) return Buffer.from(fx.crl, "base64");
    throw new Error("AMD's key server answered HTTP 503");
  };
  const evidence = () => near.decodeDstack(fx.dstack_attestation);
  // AMD's list out of reach is no evidence either way: said once, and the proof goes ahead.
  const warned = [], warn = console.warn;
  console.warn = (m) => warned.push(m);
  try {
    await near.verifySnpDefault(evidence(), { now: fx.at, fetch: amd(true) });
    await near.verifySnpDefault(evidence(), { now: fx.at, fetch: amd(true) });
  } finally { console.warn = warn; }
  assert.equal(warned.length, 1);
  assert.match(warned[0], /revocation list couldn't be checked/);
  const out = await near.verifySnpDefault(evidence(), { now: fx.at, fetch: amd() });
  assert.equal(out.composeHash.toString("hex"), fx.compose_hash);
  assert.deepEqual(out.reportData, Buffer.concat([hex(fx.signing_address), hex(fx.nonce)]), "the chip signed the signer and nonce");
  assert.equal(asked.filter((u) => u === fx.vcek_url).length, 1, "a VCEK is fetched once and kept");
  const changed = (change, now = fx.at) => { const ev = evidence(); change(ev); return near.verifySnpDefault(ev, { now, fetch: amd() }); };
  await assert.rejects(changed((ev) => { ev.report[0x50] ^= 1; }), /not signed by its chip/);
  await assert.rejects(changed((ev) => { ev.report[0x08] |= 0x08; }), /not signed by its chip/, "the policy is signed too");
  await assert.rejects(changed((ev) => { ev.mrConfig = ev.mrConfig.replace(fx.compose_hash, "0".repeat(64)); }), /HOST_DATA/);
  await assert.rejects(changed((ev) => { ev.reportData = Buffer.alloc(64); }), /differs from the chip's/);
  await assert.rejects(changed((ev) => { ev.report[0x188] = 0x19; }), /no known firmware floor/);
  await assert.rejects(changed((ev) => { ev.report.writeUInt32LE(4, 0); }), /version 4 is not supported/);
  await assert.rejects(changed((ev) => { ev.certs = [Buffer.from(fx.vcek, "base64"), Buffer.from(fx.vcek, "base64")]; }), /not issued by AMD's ARK/, "a VCEK given as the ASK");
  await assert.rejects(changed(() => {}, Date.UTC(2100, 0, 1)), /out of date/);
});

test("AMD's certificate for a chip is kept on disk and checked like a fetched one, and a refusal for asking too often is waited out", async () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "near-snp.json"), "utf8"));
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), "near-amd-")), folder = path.join(kept, "amd-certs");
  // A fresh start each time: what was kept in memory is gone.
  const start = async (answers) => {
    const at = require.resolve("../lib/near-private"), had = require.cache[at];
    delete require.cache[at];
    let asked = 0;
    try {
      const fresh = require("../lib/near-private");
      await fresh.verifySnpDefault(fresh.decodeDstack(fx.dstack_attestation), { now: fx.at, dir: kept, waitMs: 1, fetch: async (url) => {
        if (url !== fx.vcek_url) return Buffer.from(fx.crl, "base64");
        const status = answers[asked++] || 200;
        if (status !== 200) throw Object.assign(new Error("AMD's key server answered HTTP " + status), { status });
        return Buffer.from(fx.vcek, "base64");
      } });
      return asked;
    } finally { require.cache[at] = had; }
  };
  try {
    await assert.rejects(start([429, 429, 429]), /HTTP 429/);
    await assert.rejects(start([503]), /HTTP 503/, "any other refusal is said at once");
    assert.equal(await start([429, 429]), 3, "waited out");
    assert.equal(await start([429, 429, 429]), 0, "the next start asks AMD nothing");
    const [name] = fs.readdirSync(folder);
    const bad = Buffer.from(fx.vcek, "base64"); bad[bad.length - 5] ^= 1;
    fs.writeFileSync(path.join(folder, name), bad);
    assert.equal(await start([]), 1, "a kept one that fails its check is fetched afresh");
    assert.equal(await start([]), 0);
    assert.deepEqual(fs.readdirSync(folder), [name], "nothing else left behind");
  } finally { fs.rmSync(kept, { recursive: true, force: true }); }
});

test("the sealed hardware runs Managed Models and is no provider people pick: found by its address, named in no list", () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  assert.equal(require("../lib/model-policy").BASES.near, "https://cloud-api.near.ai/v1");
  assert.doesNotMatch(read("webapp/public/model-settings.js"), /near:/);
  assert.equal(require("../webapp/provider-names").PROVIDERS.near, undefined);
  assert.doesNotMatch(read("webapp/model-summary.js"), /near\.ai/);
  assert.ok(near.isNear({ provider: "near" }) && near.isNear({ provider: "custom", baseUrl: "https://cloud-api.near.ai/v1" }) && !near.isNear({ provider: "deepseek", baseUrl: "https://api.deepseek.com/v1" }));
  assert.match(read("lib/model-wire.js"), /near\.isNear\(conn\) \? await near\.complete\(conn, body, \{ signal, conversation: options\.conversation, \.\.\.\(live \? \{ onChunk: \(piece\) => \{ watch\.heard\(\); return live\.take\(piece\); \} \} : \{\}\) \}\)/);
});

test("only the NEAR AI models whose privacy can be proven are listed, as they say they read, asked once a day", async () => {
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    const model = decodeURIComponent(String(url).match(/model=([^&]+)/)[1]);
    asked.push(model);
    if (model === "vendor/enclave-chat") return { ok: true, json: async () => ({ gateway_attestation: {}, model_attestations: [{}] }) };
    if (model === "vendor/no-enclave") return { ok: true, json: async () => ({ gateway_attestation: {}, model_attestations: [] }) };
    return { ok: false, status: 503, body: { cancel: async () => {} } };
  };
  try {
    const conn = { provider: "near", backend: "custom", baseUrl: "https://near.example/v1", apiKey: "invented-key-1" };
    const list = [
      { id: "vendor/enclave-chat", metadata: { input_modalities: ["text", "image"], output_modalities: ["text"], architecture: { inputModalities: ["text", "image"] } } },
      { id: "vendor/no-enclave", metadata: { output_modalities: ["text"] } },
      { id: "other/external-model", metadata: { output_modalities: ["text"] } },
      { id: "vendor/makes-pictures", metadata: { output_modalities: ["image"] } },
      { id: "vendor/hears", metadata: { input_modalities: ["audio"], output_modalities: ["text"] } },
      { id: "vendor/not-ready", metadata: { output_modalities: ["text"], is_ready: false } },
    ];
    const got = await near.provenModels(conn, list);
    assert.deepEqual(got.map((m) => m.id), ["vendor/enclave-chat"]);
    assert.deepEqual(got[0].metadata.input_modalities, ["text", "image"], "pictures are sent privately too");
    assert.deepEqual(asked.sort(), ["other/external-model", "vendor/enclave-chat", "vendor/no-enclave"], "only text models that are ready are asked");
    await near.provenModels(conn, list);
    assert.equal(asked.length, 3, "kept for the day");
    globalThis.fetch = async () => { throw new Error("offline"); };
    await assert.rejects(near.provenModels({ ...conn, apiKey: "invented-key-2" }, list), /Could not check which NEAR AI models are private/);
  } finally { globalThis.fetch = realFetch; }
  assert.match(fs.readFileSync(path.join(__dirname, "../lib/model-wire.js"), "utf8"), /if \(conn\.backend === "custom" && require\("\.\/near-private"\)\.isNear\(conn\)\) return require\("\.\/near-private"\)\.provenModels\(conn, models\);/);
});

test("Intel's collateral is kept per machine and every quote is still checked; a check that fails on kept collateral is redone on fresh", async () => {
  const Module = require("node:module");
  const calls = { fetched: [], verified: 0 }, handed = [];
  const dcap = {
    INTEL_PCS_URL: "https://pcs.example.test", PHALA_PCCS_URL: "https://pccs.example.test",
    constants: { PCK_ID_PCK_CERT_CHAIN: 5 },
    Quote: { parse: (q) => ({ innerCertType: () => 5, rawCertChain: () => Buffer.from("chain of machine " + q[0]) }) },
    getCollateral: async (url, q) => { calls.fetched.push(q[0]); const c = { fresh: true }; handed.push(c); return c; },
    verify: async (q, collateral) => { calls.verified++; if (!collateral.fresh) throw new Error("TCB info expired"); return { status: "UpToDate", report: { asTd10: () => ({ machine: q[0] }) } }; },
  };
  const real = Module._load;
  Module._load = function (request, ...rest) { return request === "@phala/dcap-qvl" ? dcap : real.call(this, request, ...rest); };
  try {
    const a = Buffer.from([0xa1]), b = Buffer.from([0xb2]);
    assert.deepEqual(await near.verifyQuoteDefault(a), { status: "UpToDate", td: { machine: 0xa1 } });
    await near.verifyQuoteDefault(a);
    assert.deepEqual(calls.fetched, [0xa1], "fetched once for one machine");
    assert.equal(calls.verified, 2, "but every quote checked");
    await near.verifyQuoteDefault(b);
    assert.deepEqual(calls.fetched, [0xa1, 0xb2], "another machine has its own");
    handed[0].fresh = false; // machine a's kept collateral has passed Intel's next update
    assert.deepEqual(await near.verifyQuoteDefault(a), { status: "UpToDate", td: { machine: 0xa1 } }, "the proof still passes");
    assert.deepEqual(calls.fetched, [0xa1, 0xb2, 0xa1], "on collateral fetched again");
    await near.verifyQuoteDefault(a);
    assert.deepEqual(calls.fetched, [0xa1, 0xb2, 0xa1], "which is kept in turn");
  } finally { Module._load = real; }
});

// Four connections were kept for everything at once: a reply, its checks, a
// task's steps. In a day's log 66 requests found them all taken and waited a
// median of 4.2 s, a few over 20.
test("a reply asked for while a task and its checks are running does not wait for one of them to finish", async () => {
  await ready; reset();
  const c = conn();
  const ask = (content, stream) => near.complete(c, { model: MODEL_ID, messages: [{ role: "user", content }] }, stream ? { onChunk: () => {} } : {}).then((r) => r.json());
  await ask("hi");
  fake.mode.slowly = 40; // each piece of a streamed reply, so four of them stay under way
  let running = 4;
  const long = [1, 2, 3, 4].map((i) => ask("a long one " + i, true).finally(() => { running--; }));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal((await ask("quick one")).choices[0].message.content, "Echo: quick one");
  assert.equal(running, 4, "answered while all four were still being written");
  assert.equal(fake.reports, 1, "and with no proof of its own");
  fake.mode.slowly = 0;
  await Promise.all(long);
});

test("a new connection to a proven enclave key reuses its proof for a while, ones opened together share one, and warm proves one ahead", async () => {
  await ready; reset();
  const c = conn();
  await near.warm(c, MODEL_ID);
  assert.equal(fake.reports, 1, "warm proved a connection");
  assert.equal(fake.posts.length, 0, "and asked the model nothing");
  for (const s of fake.sockets) s.destroy(); // NEAR AI closes idle connections
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await (await near.complete(c, { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] })).json()).choices[0].message.content, "Echo: hi");
  assert.equal(fake.reports, 1, "a new connection to the same key, no new proof");

  reset();
  const c2 = conn();
  await Promise.all([1, 2, 3].map((i) => near.complete(c2, { model: MODEL_ID, messages: [{ role: "user", content: "q" + i }] }).then((r) => r.json())));
  assert.equal(fake.reports, 1, "three at once, one proof");
  assert.ok(new Set(fake.posts.map((p) => p.socket)).size > 1, "over more than one connection");

  near.useDeps({ ca: CERT, verifyQuote, attestGpu: async () => gpuVerdict, fetchPublished, signatureWaitMs: 5, disownedForMs: 300, proofReuseMs: 0 });
  try {
    reset();
    const c3 = conn();
    await near.warm(c3, MODEL_ID);
    for (const s of fake.sockets) s.destroy();
    await new Promise((r) => setTimeout(r, 50));
    await near.complete(c3, { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] });
    assert.equal(fake.reports, 2, "past its time a proof is made again");
  } finally { near.useDeps({ ca: CERT, verifyQuote, attestGpu: async () => gpuVerdict, fetchPublished, signatureWaitMs: 5, disownedForMs: 300 }); }
});

// The clock moved on by so many hours for the rest of a test, with every
// connection closed, as NEAR AI does after a minute idle.
const HOUR = 3600 * 1000, realNow = Date.now;
async function later(hours) {
  Date.now = () => realNow() + hours * HOUR;
  for (const s of fake.sockets) s.destroy();
  await new Promise((r) => setTimeout(r, 50));
}
const hi = async (c, options) => (await (await near.complete(c, { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] }, options)).json());
const said = (json) => json.choices[0].message.content;

test("a proof is trusted for a day, then made again; one that went ahead with a public list unread, or before a server error, only for ten minutes", async () => {
  await ready; reset();
  try {
    const c = conn();
    await hi(c);
    await later(23);
    assert.equal(said(await hi(c)), "Echo: hi");
    assert.equal(fake.reports, 1, "a day's requests, one proof");
    await later(25);
    await hi(c);
    assert.equal(fake.reports, 2, "proven again the next day");

    Date.now = realNow;
    const unread = [crypto.randomBytes(20).toString("hex")];
    reset({ managed: unread }); github.down = true;
    const c2 = conn();
    await hi(c2);
    github.down = false; publish(unread);
    await later(0.1);
    await hi(c2);
    assert.equal(fake.reports, 1);
    await later(0.2);
    await hi(c2);
    assert.equal(fake.reports, 2, "what could not be read is looked for again soon");
    await later(12);
    await hi(c2);
    assert.equal(fake.reports, 2, "and once read, the proof is good for the day");

    Date.now = realNow;
    reset({ broken: true });
    const c3 = conn();
    assert.equal((await near.complete(c3, { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] })).status, 503);
    fake.mode = {};
    await hi(c3);
    assert.equal(fake.reports, 1, "a fresh proof stands through a server error");
    await later(1);
    fake.mode = { broken: true };
    await near.complete(c3, { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] });
    fake.mode = {};
    await hi(c3);
    assert.equal(fake.reports, 2, "an older one is made again after it");
  } finally { Date.now = realNow; github.down = false; }
});

test("a request to a model enclave that has gone is asked again at once on a fresh proof, once; one sealed in a browser is given the new key", async () => {
  await ready; reset();
  const c = conn();
  await hi(c);
  // The connection stays open: what is dropped is what rested on the old proof.
  fake.mode = { moved: true };
  assert.equal(said(await hi(c)), "Echo: hi", "answered, with nothing said of it");
  assert.equal(fake.refused, 1);
  assert.equal(fake.reports, 2, "after a proof of the enclave there now");
  assert.equal(fake.posts.at(-1).headers["x-model-pub-key"], MOVED.pub.toString("hex"));
  await hi(c);
  assert.equal(fake.reports, 2, "which is then trusted in turn");

  let pieces = "";
  fake.mode = {};
  await near.complete(c, { model: MODEL_ID, messages: [{ role: "user", content: "as it is written" }] }, { onChunk: (p) => { pieces += p.choices?.[0]?.delta?.content || ""; } });
  assert.equal(pieces, "Echo: as it is written", "the same for a reply shown as it is written, with nothing shown twice");

  fake.mode = { moved: true };
  const keys = near.clientKeys(), key = MODEL.pub.toString("hex");
  await assert.rejects(near.relay(c, { model: MODEL_ID, messages: [{ role: "user", content: near.seal("hi", MODEL.pub) }] }, { modelKey: key, clientKey: keys.publicHex }),
    (e) => e.code === "near_other_key" && e.key === MOVED.pub.toString("hex"));
});

// NEAR offers the same model enclave more than once, and NVIDIA's check of a
// GPU takes seconds: one after another, each enclave waited on the last.
test("every model enclave's GPU check starts before the first one ends, and a slow proof says where its time went, in one line", async () => {
  await ready; reset({ copies: true });
  let open = 0, most = 0;
  const said = [], log = console.log;
  near.useDeps({ ca: CERT, verifyQuote, fetchPublished, signatureWaitMs: 5, disownedForMs: 300, proofSaidPastMs: 0,
    attestGpu: async () => { open++; most = Math.max(most, open); await new Promise((r) => setTimeout(r, 150)); open--; return true; } });
  console.log = (...a) => said.push(a.join(" "));
  try { await near.warm(conn(), MODEL_ID); }
  finally { console.log = log; near.useDeps({ ca: CERT, verifyQuote, attestGpu: async () => gpuVerdict, fetchPublished, signatureWaitMs: 5, disownedForMs: 300 }); }
  assert.equal(fake.reports, 1);
  assert.equal(most, 2, "both enclaves' GPUs checked at once");
  const lines = said.filter((l) => l.startsWith("[near] proof"));
  assert.equal(lines.length, 1, "one line");
  assert.match(lines[0], /^\[near\] proof: \d+\.\ds in all: handshake \d+\.\ds, report \d+\.\ds, checks \d+\.\ds \(gateway \d+\.\ds, quote \d+\.\ds, GPU 0\.[12]s, deployments \d+\.\ds; 2 model enclaves\)$/);

  // Two checks failing at once: the first in order is said, the gateway's,
  // though NVIDIA's answer came sooner.
  reset({ otherCert: true });
  said.length = 0;
  near.useDeps({ ca: CERT, fetchPublished, signatureWaitMs: 5, disownedForMs: 300, proofSaidPastMs: 0, attestGpu: async () => false,
    verifyQuote: async (q) => { await new Promise((r) => setTimeout(r, 50)); return verifyQuote(q); } });
  console.log = (...a) => said.push(a.join(" "));
  try { await assert.rejects(near.warm(conn(), MODEL_ID)); }
  finally { console.log = log; near.useDeps({ ca: CERT, verifyQuote, attestGpu: async () => gpuVerdict, fetchPublished, signatureWaitMs: 5, disownedForMs: 300 }); }
  const failed = said.filter((l) => l.startsWith("[near] proof failed: "));
  assert.equal(failed.length, 1);
  assert.doesNotMatch(failed[0], /NVIDIA/, failed[0]);
});

// closedhand.com's home page encrypts a visitor's question in their browser
// and closedhand.com only carries it (closedhand-com/lib/ask.js).
test("a request encrypted elsewhere is passed on as it came, only to a key the proof names, and its reply comes back still encrypted", async () => {
  await ready; reset();
  const c = conn();
  // A key NEAR has only just made is refused for a few seconds: warm says so, and the next try is a new proof.
  fake.mode = { refuseKey: true };
  await assert.rejects(near.warm(c, MODEL_ID), { status: 401 });
  reset();
  const key = await near.warm(c, MODEL_ID);
  assert.equal(key, MODEL.pub.toString("hex"), "warm gives the proven model enclave's key");
  const theirs = near.clientKeys();
  const body = { model: MODEL_ID, max_tokens: 50, messages: [{ role: "user", content: near.seal("what the carrier never reads", Buffer.from(key, "hex")) }] };
  const json = await (await near.relay(c, body, { modelKey: key, clientKey: theirs.publicHex })).json();
  assert.equal(fake.reports, 1, "on the connection warm proved");
  assert.deepEqual(JSON.parse(fake.posts[0].raw), { ...body, stream: false }, "sent as it came");
  assert.equal(fake.posts[0].headers["x-client-pub-key"], theirs.publicHex, "the reply is for the key of whoever encrypted");
  assert.equal(fake.posts[0].headers["x-model-pub-key"], key);
  assert.equal(fake.posts[0].headers["x-session-id"], undefined, "a request encrypted elsewhere goes without a session id: its start is ciphertext");
  assert.match(json.choices[0].message.content, /^[0-9a-f]+$/, "the reply is still encrypted");
  assert.equal(near.open(json.choices[0].message.content, theirs.x25519Secret), "Echo: what the carrier never reads");

  // Encrypted to a key the proof does not name: nothing goes, and the proven key is given.
  const stale = STRANGER.pub.toString("hex");
  await assert.rejects(near.relay(c, body, { modelKey: stale, clientKey: theirs.publicHex }), (e) => e.code === "near_other_key" && e.status === 409 && e.key === key);
  assert.equal(fake.posts.length, 1, "nothing was sent");
  assert.equal((await (await near.relay(c, body, { modelKey: key, clientKey: theirs.publicHex })).json()).id, "chatcmpl-2", "and the proof still stands");

  // A reply that is not signed for is not passed back.
  reset({ badSignature: true });
  await assert.rejects(near.relay(conn(), body, { modelKey: key, clientKey: theirs.publicHex }), (e) => e.code === "near_unsigned");
});

test("a request encrypted elsewhere can be answered as it is written: each piece handed on still encrypted, the whole stream signed for at the end", async () => {
  await ready; reset();
  const c = conn();
  const key = await near.warm(c, MODEL_ID);
  const ask = (theirs, options) => near.relay(c, { model: MODEL_ID, messages: [{ role: "user", content: near.seal("words that arrive a few at a time, as they are written", Buffer.from(key, "hex")) }] },
    { modelKey: key, clientKey: theirs.publicHex }, options);
  const theirs = near.clientKeys(), got = [];
  const res = await ask(theirs, { onChunk: (piece) => got.push(piece) });
  assert.equal(res.ok, true);
  assert.equal(JSON.parse(fake.posts[0].raw).stream, true, "asked for as it is written");
  assert.equal(fake.posts[0].headers.accept, "text/event-stream");
  const parts = got.map((p) => p.choices[0]?.delta?.content).filter(Boolean);
  assert.ok(parts.length > 5, "in pieces");
  assert.ok(parts.every((p) => /^[0-9a-f]+$/.test(p)), "each still encrypted");
  assert.equal(parts.map((p) => near.open(p, theirs.x25519Secret)).join(""), "Echo: words that arrive a few at a time, as they are written");
  assert.equal(got.at(-1).usage.completion_tokens, 3, "every piece is handed on, the last one too");
  // The signature covers the whole stream, so it can only fail at the end: the caller takes back what it showed.
  fake.mode = { badSignature: true };
  const shown = [];
  await assert.rejects(ask(near.clientKeys(), { onChunk: (piece) => shown.push(piece) }), { code: "near_unsigned" });
  assert.ok(shown.length > 5, "the pieces had gone by then");
  // A stream that stops part way is no reply.
  reset({ cutShort: true });
  await assert.rejects(ask(near.clientKeys(), { onChunk: () => {} }), { code: "near_unproven" });
  // The caller can stop listening part way, and a reader that throws stops nothing.
  reset({ slowly: 5 });
  const stop = new AbortController(), heard = [];
  await assert.rejects(ask(near.clientKeys(), { signal: stop.signal, onChunk: (piece) => { heard.push(piece); if (heard.length === 3) stop.abort(new Error("stopped listening")); } }), /stopped listening/);
  assert.ok(heard.length < 8, "and no more comes");
  reset();
  const all = [];
  assert.equal((await ask(near.clientKeys(), { onChunk: (piece) => { all.push(piece); throw new Error("the reader tripped"); } })).ok, true);
  assert.ok(all.length > 5);
  // Closedhand's own requests the same way: each piece opened here as it arrives, a tool's name and arguments too.
  reset();
  const read = [];
  const own = await near.complete(c, { model: MODEL_ID, stream_options: { include_usage: true }, messages: [{ role: "user", content: "which fields" }],
    tools: [{ type: "function", function: { name: "look_up", description: "Looks something up", parameters: { type: "object", properties: { place: { type: "string" }, day: { type: "string" } } } } }] }, { onChunk: (piece) => read.push(piece) });
  assert.equal(own.ok, true);
  const sentOwn = JSON.parse(fake.posts[0].raw);
  assert.deepEqual([sentOwn.stream, sentOwn.stream_options], [true, { include_usage: true }]);
  assert.equal(read.map((p) => p.choices[0]?.delta?.content || "").join(""), "Echo: which fields");
  const calls = read.flatMap((p) => p.choices[0]?.delta?.tool_calls || []);
  assert.deepEqual([calls[0].id, calls[0].function.name], ["call_1", "look_up"]);
  assert.deepEqual(JSON.parse(calls.map((tc) => tc.function.arguments || "").join("")), { seen: ["place", "day"] });
  assert.equal(read.find((p) => p.choices[0]?.finish_reason).choices[0].finish_reason, "tool_calls");
  // A piece that does not open is no part of a reply: the whole reply is refused.
  reset({ badPiece: true });
  await assert.rejects(near.complete(c, { model: MODEL_ID, messages: [{ role: "user", content: "hello" }] }, { onChunk: () => {} }), { code: "near_unsigned" });
  reset();
  // Without onChunk the reply comes whole, as before.
  const whole = await (await ask(theirs)).json();
  assert.equal(near.open(whole.choices[0].message.content, theirs.x25519Secret), "Echo: words that arrive a few at a time, as they are written");
});

test("a connection that stalls, in its handshake or its proof, is given up in time instead of waiting for good", async () => {
  await ready; reset();
  const net = require("node:net");
  const held = [];
  const silent = net.createServer((s) => held.push(s)); // takes the connection, never answers the handshake
  await new Promise((r) => silent.listen(0, "127.0.0.1", r));
  const quick = (extra = {}) => near.useDeps({ ca: CERT, verifyQuote, attestGpu: async () => gpuVerdict, fetchPublished, signatureWaitMs: 5, disownedForMs: 300, proofTimeoutMs: 100, ...extra });
  try {
    quick();
    const stalled = { ...conn(), baseUrl: `https://localhost:${silent.address().port}/v1` };
    const t = Date.now();
    await assert.rejects(near.complete(stalled, { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] }));
    assert.ok(Date.now() - t < 3000, "given up, not left waiting");
    // A proof whose checks never end is given up too, and a later connection proves afresh.
    // Its line names the checks still going, which have no time of their own to show.
    let hang = true;
    quick({ verifyQuote: (q) => hang ? new Promise(() => {}) : verifyQuote(q), proofSaidPastMs: 0 });
    reset();
    const c = conn();
    const said = [], log = console.log;
    console.log = (...a) => said.push(a.join(" "));
    try { await assert.rejects(near.complete(c, { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] }), /prove its enclave/); }
    finally { console.log = log; }
    const failed = said.find((l) => l.startsWith("[near] proof failed: "));
    assert.match(failed, /\(GPU \d+\.\ds, deployments \d+\.\ds, gateway and quote still going\): the proof took too long$/, failed);
    hang = false;
    assert.equal((await (await near.complete(c, { model: MODEL_ID, messages: [{ role: "user", content: "again" }] })).json()).choices[0].message.content, "Echo: again");
  } finally {
    for (const s of held) s.destroy();
    silent.close();
    near.useDeps({ ca: CERT, verifyQuote, attestGpu: async () => gpuVerdict, fetchPublished, signatureWaitMs: 5, disownedForMs: 300 });
  }
});

// While NEAR AI renews its certificates, machines behind its address can
// answer with a TLS key its enclave does not hold. The first such machine is
// proven once; its report names the key the enclave holds, so every other key
// is passed over straight after the handshake, and the request goes on a
// connection to the machine that proves itself: nothing ever sent to one that
// could not.
test("machines whose TLS key the enclave does not hold are passed over at once, and the request goes to one that proves itself", async () => {
  await ready; reset();
  const net = require("node:net");
  const machine = (n) => {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, `key${n}.pem`), "-out", path.join(dir, `cert${n}.pem`), "-days", "1", "-subj", `/O=Renewing ${n}/CN=localhost`], { stdio: "ignore" });
    const m = { cert: fs.readFileSync(path.join(dir, `cert${n}.pem`)), reports: 0, sockets: new Set() };
    // A renewed machine: NEAR AI's same answers, naming the enclave's key.
    m.server = https.createServer({ key: fs.readFileSync(path.join(dir, `key${n}.pem`)), cert: m.cert }, (req, res) => {
      if (req.url.startsWith("/v1/attestation/report")) m.reports++;
      server.listeners("request")[0](req, res);
    });
    m.server.on("connection", (s) => m.sockets.add(s));
    return new Promise((r) => m.server.listen(0, "127.0.0.1", () => { m.port = m.server.address().port; r(m); }));
  };
  const first = await machine(2), second = await machine(3);
  // One address in front of all three, as NEAR AI's: the first renewed machine, then the second eight times, then the good one.
  const order = [first.port, ...Array(8).fill(second.port)];
  const front = net.createServer((c) => {
    const u = net.connect(order.shift() ?? PORT, "127.0.0.1");
    c.pipe(u).pipe(c);
    u.on("error", () => c.destroy()); c.on("error", () => u.destroy());
  });
  await new Promise((r) => front.listen(0, "127.0.0.1", r));
  near.useDeps({ ca: [CERT, first.cert, second.cert], verifyQuote, attestGpu: async () => gpuVerdict, fetchPublished, signatureWaitMs: 5, disownedForMs: 300 });
  try {
    const c = { ...conn(), baseUrl: `https://localhost:${front.address().port}/v1` };
    const t = Date.now();
    assert.equal((await (await near.complete(c, { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] })).json()).choices[0].message.content, "Echo: hi");
    assert.ok(Date.now() - t < 3000, "on at once, no wait before trying again");
    assert.equal(first.reports, 1, "the first renewed machine was proven once");
    assert.equal(second.reports, 0, "the second was passed over without a proof: its key is not the one the report named");
    assert.equal(order.length, 0, "every connection to them was made, each closed after its handshake");
    assert.ok(fake.posts.every((p) => !first.sockets.has(p.socket) && !second.sockets.has(p.socket)), "nothing sent to a machine that could not prove itself");
  } finally {
    near.useDeps({ ca: CERT, verifyQuote, attestGpu: async () => gpuVerdict, fetchPublished, signatureWaitMs: 5, disownedForMs: 300 });
    for (const m of [first, second]) { for (const s of m.sockets) s.destroy(); m.server.close(); }
    front.close();
  }
});

test("a NEAR AI model's quick support jobs skip thinking through its chat template; its replies think as the model does", () => {
  const policy = require("../lib/model-policy");
  const cap = policy.capabilities(conn(), MODEL_ID, { input_modalities: ["text"] });
  assert.equal(cap.reasoning, "template");
  assert.deepEqual(policy.effortOptions(cap, "fast"), { chat_template_kwargs: { enable_thinking: false } });
  assert.deepEqual(policy.effortOptions(cap, "default"), {});
  assert.equal(cap.vision, false, "and it takes text only");
});

// What a model enclave has deployed (checkDeployments): where it runs NEAR's
// compose manager, every deployment in its quoted log is a file published in
// NEAR's public repository, byte for byte, asked for only once.
test("a model enclave's deployments must all be NEAR's published files, the log bound to its quote", async () => {
  const nonce = crypto.randomBytes(32).toString("hex");
  const commits = [crypto.randomBytes(20).toString("hex"), crypto.randomBytes(20).toString("hex")];
  const report = (log, compose = MANAGED) => ({ info: { tcb_info: { app_compose: compose } }, compose_manager_attestation: log });
  const deps = { verifyQuote, fetchPublished };
  github.asked = [];
  publish(commits);
  const measured = await near.checkDeployments(report(logFor(deploymentsOf(commits), nonce)), nonce, deps);
  assert.equal(typeof measured, "string", "the log's quote measurements, to match against the model's");
  assert.equal(github.asked.length, 2, "each version asked for once, however often the log names it");
  await near.checkDeployments(report(logFor(deploymentsOf(commits), nonce)), nonce, deps);
  assert.equal(github.asked.length, 2, "a version found once is not asked for again");

  // The canonical form, as compose-manager writes it: keys sorted, no spaces.
  const one = [{ timestamp: "2026-01-02T04:00:00Z", action: "compose_up", tag: "v1", commit: commits[0], file: "prod/Example-Model.yaml", file_sha256: sha256hex(FILE(1)), services: ["model", "proxy"] }];
  const canonical = `[{"action":"compose_up","commit":"${commits[0]}","file":"prod/Example-Model.yaml","file_sha256":"${sha256hex(FILE(1))}","services":["model","proxy"],"tag":"v1","timestamp":"2026-01-02T04:00:00Z"}]`;
  assert.equal(typeof await near.checkDeployments(report(logFor(one, nonce, { canonical })), nonce, deps), "string");

  const fresh = () => crypto.randomBytes(20).toString("hex");
  const unpublished = [fresh()];
  await assert.rejects(near.checkDeployments(report(logFor(deploymentsOf(unpublished), nonce)), nonce, deps), /not in NEAR's public repository/);
  const changed = [fresh()];
  github.files.set(`https://raw.githubusercontent.com/nearai/cvm-compose-files/${changed[0]}/prod/Example-Model.yaml`, FILE(9));
  await assert.rejects(near.checkDeployments(report(logFor(deploymentsOf(changed), nonce)), nonce, deps), /differs from NEAR's published file/);

  const tampered = logFor(deploymentsOf(commits), nonce);
  tampered.actions = tampered.actions.slice(0, -2);
  await assert.rejects(near.checkDeployments(report(tampered), nonce, deps), /does not match its hash/);
  await assert.rejects(near.checkDeployments(report(logFor(deploymentsOf(commits), nonce, { quotedNonce: crypto.randomBytes(32).toString("hex") })), nonce, deps), /bind the log and nonce/);
  await assert.rejects(near.checkDeployments(report(logFor(deploymentsOf(commits), crypto.randomBytes(32).toString("hex"))), nonce, deps), /another nonce/);
  await assert.rejects(near.checkDeployments(report(undefined), nonce, deps), /gave no log/);
  const byTag = MANAGED.replace(`example/launcher@sha256:${digest("b")}`, "example/launcher:latest");
  await assert.rejects(near.checkDeployments(report(logFor(deploymentsOf(commits), nonce), byTag), nonce, deps), /not fixed by its digest/);
  const settable = MANAGED.replace('"allowed_envs":["CHANNEL"]', '"allowed_envs":["CHANNEL","MANAGER_IMAGE"]');
  await assert.rejects(near.checkDeployments(report(logFor(deploymentsOf(commits), nonce), settable), nonce, deps), /can be changed at deployment/);
  const loose = deploymentsOf(commits); loose[0] = { ...loose[0], image: "example/compose-manager:latest" };
  await assert.rejects(near.checkDeployments(report(logFor(loose, nonce)), nonce, deps), /own image/);
  assert.equal(await near.checkDeployments({ info: { tcb_info: { app_compose: COMPOSE } } }, nonce, deps), null, "an enclave with no compose manager runs only what its measured configuration says");

  // GitHub out of reach is no evidence: the proof goes ahead, said once, and the next asks again.
  const later = [fresh()];
  github.down = true; github.asked = [];
  const warned = [], warn = console.warn; console.warn = (line) => warned.push(line);
  try {
    assert.equal(typeof await near.checkDeployments(report(logFor(deploymentsOf(later), nonce)), nonce, deps), "string");
    assert.equal(typeof await near.checkDeployments(report(logFor(deploymentsOf(later), nonce)), nonce, deps), "string");
  } finally { console.warn = warn; github.down = false; }
  assert.equal(github.asked.length, 2, "asked again on the next proof");
  assert.equal(warned.length, 1, "said once");
  await assert.rejects(near.checkDeployments(report(logFor(deploymentsOf(later), nonce)), nonce, deps), /not in NEAR's public repository/, "and refused once GitHub answers that it isn't there");
});

test("nothing is sent to a model enclave that deployed an unpublished file, or whose log comes from another enclave", async () => {
  await ready;
  const commits = [crypto.randomBytes(20).toString("hex")];
  publish(commits);
  reset({ managed: commits });
  const res = await near.complete(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "hi" }] });
  assert.equal((await res.json()).choices[0].message.content, "Echo: hi", "all published: sent as before");
  for (const mode of [{ managed: [crypto.randomBytes(20).toString("hex")] }, { managed: commits, otherEnclave: true }]) {
    reset(mode);
    await assert.rejects(near.complete(conn(), { model: MODEL_ID, messages: [{ role: "user", content: "secret" }] }), (e) => e.code === "near_unproven", JSON.stringify(mode));
    assert.equal(fake.posts.length, 0, "no request reached NEAR AI");
  }
});

// A picture made in the TEE (lib/image-generation.js): only its description
// is sealed, as NEAR's proxy opens it, and the request goes in the form NEAR's
// gateway rebuilds, so the enclave's signature covers the bytes sent. Should
// the gateway change that form, the picture is not used.
test("a web search goes on a proven connection with only its own words, and ends once the results are in", async () => {
  await ready; reset();
  const c = { ...conn(), model: MODEL_ID };
  assert.match(await near.webSearch(c, "kestrel point ferry times"), /^\[1\] Kestrel Ferries\nhttps:\/\/ferries\.example\.net\/kestrel\n/);
  assert.equal(fake.reports, 1, "proven first");
  const sent = JSON.parse(fake.posts[0].raw);
  assert.equal(sent.model, MODEL_ID, "the chat's own model hands the words on");
  assert.deepEqual(sent.messages.filter((m) => m.role === "user"), [{ role: "user", content: "kestrel point ferry times" }]);
  assert.deepEqual([sent.messages.length, sent.tools], [2, [{ type: "web_context_search" }]]);
  assert.equal(await fake.hungUp, true, "nobody waits for the answer after the results");
  for (const [mode, why] of [[{ searchDown: true }, /the search failed/], [{ noSearch: true }, /no search ran/], [{ noCredit: true }, /HTTP 402/]]) { fake.mode = mode; await assert.rejects(near.webSearch(c, "kestrel"), why); }
  reset({ debug: true });
  await assert.rejects(near.webSearch({ ...conn(), model: MODEL_ID }, "kestrel"));
  assert.equal(fake.posts.length, 0, "no proof, nothing sent");
});

test("a picture is asked for privately and opens once its signature checks out, to the request as sent or as the gateway changed it", async () => {
  await ready;
  fake.mode = {};
  const c = conn();
  const res = await near.image(c, { size: "1024x768", quality: "hd", prompt: "a lighthouse at dusk, ink drawing", model: "black-forest-labs/FLUX.2-klein-4B" });
  assert.equal(res.ok, true);
  assert.equal(Buffer.from((await res.json()).data[0].b64_json, "base64").toString(), "JPEG of a lighthouse at dusk, ink drawing");
  const sent = fake.posts.at(-1);
  assert.doesNotMatch(sent.raw.toString(), /lighthouse/, "the description goes sealed");
  assert.deepEqual(Object.keys(JSON.parse(sent.raw)), ["model", "prompt", "n", "size", "response_format"]);
  assert.equal(JSON.parse(sent.raw).response_format, "b64_json");
  fake.mode = { gatewayAdds: true };
  const changed = await near.image(conn(), { prompt: "a lighthouse", model: "black-forest-labs/FLUX.2-klein-4B", size: "1024x1024" });
  assert.equal(Buffer.from((await changed.json()).data[0].b64_json, "base64").toString(), "JPEG of a lighthouse", "the enclave signed this reply, to the gateway's copy of the request");
  fake.mode = {};
});

// A failed privacy check is not a slow answer: the chat says what happened,
// in one line for both cases, without naming the company running the hardware.
test("when the privacy check stops a turn, the chat says so plainly", () => {
  const engine = fs.readFileSync(path.join(__dirname, "../lib/engine.js"), "utf8");
  const line = "I couldn't confirm the LLM was running privately just now, so I stopped there. Say \\\"try again\\\" in a minute and I'll carry on.";
  const at = engine.indexOf('if (error.code === "near_unproven" || error.code === "near_unsigned") {\n    return "' + line + '";');
  assert.ok(at > 0, "the privacy check has its own line");
  assert.ok(at < engine.indexOf("I couldn't get an answer in time just now."), "ahead of the line for a slow or failed provider");
});

// closedhand.com checks the uncensored LLM as people's Closedhands use it,
// with its own key, and tells the maintainer once it has failed at every check
// for half an hour and once when it passes again; a blip of a few minutes at
// 3am was told twice and read as news. Its copy of near-private.js is its own.
test("closedhand.com's check tells the maintainer once the privacy check has failed for half an hour, and once when it passes again, and never of a blip", async () => {
  await ready;
  const site = require("../closedhand-com/lib/near-private");
  site.useDeps({ ca: CERT, verifyQuote, attestGpu: async () => gpuVerdict, fetchPublished, signatureWaitMs: 5, disownedForMs: 300 });
  try {
    let rows = [], n = 0, clock = Date.parse("2026-11-29T03:00:00Z");
    const db = { query: async (sql) => {
      if (/^INSERT INTO operator_alerts/.test(sql)) {
        const level = /'failing', 1\)/.test(sql) ? 1 : 0;
        if (rows.some((r) => r.level === level)) return { rowCount: 0, rows: [] };
        const r = { level, created_at: new Date(clock) }; rows.push(r); return { rowCount: 1, rows: [r] };
      }
      if (/^SELECT created_at FROM operator_alerts/.test(sql)) return { rows: rows.filter((r) => r.level === 0) };
      if (/^DELETE FROM operator_alerts/.test(sql)) { const was = rows; rows = []; return { rowCount: was.length, rows: was }; }
      throw new Error("unexpected query " + sql);
    } };
    const told = [];
    const includedAi = { enabled: () => true, label: "NEAR AI", forOperator: async () => ({ key: "site-key-" + ++n, model: MODEL_ID, base: `https://localhost:${PORT}/v1` }) };
    const check = require("../closedhand-com/lib/private-llm-check").create({ db, notices: { queue: async (t) => told.push(t) }, includedAi, wait: async (ms) => { clock += ms; }, now: () => clock });
    const at = (iso) => { clock = Date.parse(iso); return check.check(); };
    reset();
    assert.equal(await at("2026-11-29T03:00:00Z"), "ok");
    // A blip of a few minutes is never told, failing or passing again.
    reset({ copies: true, strangerSigns: true });
    assert.equal(await at("2026-11-29T03:02:01Z"), "failing");
    reset({ copies: true });
    assert.equal(await at("2026-11-29T03:19:11Z"), "ok");
    assert.deepEqual(told, [], "a short blip says nothing");
    // Failing at every check for half an hour is told once, and once more when it passes.
    reset({ copies: true, strangerSigns: true });
    assert.equal(await at("2026-11-29T04:00:00Z"), "failing");
    assert.equal(await at("2026-11-29T04:15:00Z"), "failing");
    assert.deepEqual(told, [], "a quarter of an hour is not yet told");
    assert.equal(await at("2026-11-29T04:30:00Z"), "failing");
    assert.equal(await at("2026-11-29T04:45:00Z"), "failing");
    assert.deepEqual(told, ["Closedhand: the uncensored LLM closedhand.com provides has failed its privacy check at every check since 04:02 UTC, 30 minutes now, so the chats of anyone using it are probably failing too; nothing is sent to it unproven. The check that failed: the signer is not a proven model enclave."], "told once, since when, and with the check that failed");
    reset({ copies: true });
    assert.equal(await at("2026-11-29T05:00:00Z"), "ok");
    assert.equal(await at("2026-11-29T05:15:00Z"), "ok");
    assert.equal(told.length, 2);
    assert.equal(told[1], "Closedhand: the uncensored LLM closedhand.com provides passes its privacy check again at 05:00 UTC, the first check to pass since it began failing at 04:02 UTC (one runs every 15 minutes), so chats on it work.");
    // Said in the maintainer's chat as theirs alone, never as about their own LLM.
    const { maintainerText } = require("../lib/connection-alert");
    assert.match(maintainerText(told[1]), /^Maintainer notice, only to you: the uncensored LLM closedhand\.com provides passes/);
    assert.equal(maintainerText("a notice with no name in front"), "Maintainer notice, only to you: a notice with no name in front");
    const other = require("../closedhand-com/lib/private-llm-check").create({ db, notices: { queue: async () => assert.fail("nothing to check") }, includedAi: { ...includedAi, label: "OpenRouter" } });
    assert.equal(await other.check(), null, "a provider outside sealed hardware has no proof to check");
    // With no key to check with (NEAR AI turned closedhand.com's sign-in down,
    // 8 December 2026), the LLM is not said to fail: the sign-in tells of itself.
    const keyless = require("../closedhand-com/lib/private-llm-check").create({ db, notices: { queue: async () => assert.fail("not the LLM failing") }, includedAi: { ...includedAi, forOperator: async () => { throw new Error("NEAR AI answered 410 to renewing its sign-in"); } }, wait: async () => {}, now: () => clock });
    for (const iso of ["2026-12-08T03:00:00Z", "2026-12-08T03:15:00Z", "2026-12-08T03:30:00Z", "2026-12-08T03:45:00Z"]) { clock = Date.parse(iso); assert.equal(await keyless.check(), null); }
  } finally { site.useDeps(null); }
  // The maintainer's own Closedhand fetches and says closedhand.com's notices every five minutes; everyone else's as before.
  assert.match(fs.readFileSync(path.join(__dirname, "../webapp/included-ai-setup.js"), "utf8"), /const often = now\.included_ai\?\.plan\?\.name === "maintainer";\n\s+if \(!often && Date\.now\(\) - last < HOUR - 60 \* 1000\) return;/);
  assert.match(fs.readFileSync(path.join(__dirname, "../lib/included-credit.js"), "utf8"), /\.included_ai\?\.plan\?\.name === "maintainer";\n\s+if \(!often && Date\.now\(\) - last < EVERY - 60 \* 1000\) return;/);
  assert.match(fs.readFileSync(path.join(__dirname, "../closedhand-com/server.js"), "utf8"), /privateLlm\.start\(\);/);
});


// Intel's collateral is fetched by a library with no time of its own: one
// fetch that stalled while setup's first sync filled the connection held every
// proof after it until each ran out (2026-12-08). Each source now has its time,
// then the next is asked, and a proof never waits on a stalled one.
test("a stalled collateral fetch gives way to Phala's, and both stalled fail in their time", async () => {
  const { fetchCollateral } = require("../lib/near-private");
  const never = new Promise(() => {});
  const dcap = (answers) => ({ INTEL_PCS_URL: "intel", PHALA_PCCS_URL: "phala", getCollateral: (url) => answers[url] });
  assert.equal(await fetchCollateral(dcap({ intel: never, phala: Promise.resolve("from phala") }), "q", 30), "from phala");
  assert.equal(await fetchCollateral(dcap({ intel: Promise.resolve("from intel"), phala: never }), "q", 30), "from intel");
  const t = Date.now();
  await assert.rejects(fetchCollateral(dcap({ intel: never, phala: never }), "q", 30), /Phala's collateral took too long/);
  assert.ok(Date.now() - t < 1000, "ends in its own time");
  await assert.rejects(fetchCollateral(dcap({ intel: Promise.reject(new Error("bad quote")), phala: Promise.resolve("x") }), "q", 30), /bad quote/, "a wrong quote is never retried elsewhere");
  assert.equal(require("../lib/near-private").fetchCollateral.length >= 2, true);
  assert.equal(fs.readFileSync(path.join(__dirname, "..", "lib", "near-private.js"), "utf8"), fs.readFileSync(path.join(__dirname, "..", "webapp", "near-private.js"), "utf8"), "the webapp's copy is the same");
});

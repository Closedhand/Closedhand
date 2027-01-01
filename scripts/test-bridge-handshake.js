// Bridge does nothing Closedhand asks, and sends no token, until the server
// has proved it holds the Mac's pairing (webapp/bridge-handshake.js). These
// run the webapp's real /bridge handler against a stand-in database, check the
// proof against the one the Swift side computes (a shared vector, worked out
// once with BridgeManager.serverProofValid's own code), and read the Swift
// rules that keep an unproven server, a plain ws:// to another computer and
// an app path from being obeyed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const handshake = require("../webapp/bridge-handshake");
const bridgeToken = require("../webapp/bridge-token");

const ADMIN = "00000000-0000-0000-0000-0000000000ad";
const OTHER = "6f1c2d3e-4a5b-4c6d-8e7f-001122334455";
const TOKEN = "0f3a9c2b7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f00";
const OTHER_TOKEN = "aa".repeat(32);

test("the proof is the one Bridge checks: a vector shared with the Swift side", () => {
  const key = bridgeToken.hashBridgeToken(TOKEN);
  assert.equal(key, "sha256:35cdd607a7a29d8853a91a7e139fab7720fa7bbd406e72e9d04841e243ce8ada");
  const proof = handshake.serverProof(key, "00112233445566778899aabbccddeeff", "ffeeddccbbaa99887766554433221100");
  assert.equal(proof, "e76c6d1f536f44e33aca41471cfbc56163bd13d6a54998e7d0c991c4ca529219");
  const swift = read("bridge-app/Sources/BridgeManager.swift");
  assert.match(swift, /"sha256:" \+ SHA256\.hash\(data: Data\(token\.utf8\)\)\.map \{ String\(format: "%02x", \$0\) \}\.joined\(\)/, "the key: what the server keeps of the token");
  assert.ok(swift.includes('Data("closedhand-bridge-server\\n\\(clientNonce)\\n\\(serverNonce)".utf8)'), "the same message, both nonces");
  assert.match(swift, /HMAC<SHA256>\.isValidAuthenticationCode\(code, authenticating: message, using: key\)/, "compared in constant time");
});

// The webapp's /bridge handler, run as it is in server.js.
function bridgeServer({ rows = [], env = {} } = {}) {
  const server = read("webapp/server.js");
  const from = server.indexOf('wss.on("connection", (ws) => {');
  const to = server.indexOf("// Poll for pending pairing requests");
  assert.ok(from > 0 && to > from);
  const query = (table) => {
    const where = [];
    const q = {
      select() { return q; },
      eq(k, v) { where.push((r) => r[k] === v); return q; },
      in(k, vs) { where.push((r) => vs.includes(r[k])); return q; },
      async single() { const hit = rows.find((r) => where.every((w) => w(r))); return hit ? { data: hit, error: null } : { data: null, error: { code: "PGRST116" } }; },
      async maybeSingle() { const hit = rows.find((r) => where.every((w) => w(r))); return { data: hit || null, error: null }; },
      upsert(row) { rows.push(row); return { error: null }; },
      delete() { return q; },
    };
    assert.equal(table, "user_bridges");
    return q;
  };
  const context = {
    wss: new EventEmitter(), supabase: { from: query }, bridgeToken, bridgeHandshake: handshake, crypto,
    getAdminUserId: () => ADMIN, process: { env }, console: { log() {}, error() {} }, require,
    bridgeConnections: new Map(), bridgeDevices: new Map(), bridgeOutdated: new Map(), bridgeOutdatedCodes: new Map(),
    BRIDGE_PAIR_CODE: /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/i, setTimeout, clearTimeout, Date,
  };
  vm.runInNewContext(server.slice(from, to), context);
  const connect = () => {
    const ws = new EventEmitter();
    ws.sent = []; ws.readyState = 1;
    ws.send = (text) => ws.sent.push(JSON.parse(text));
    ws.close = (code) => { ws.closed = code || true; ws.emit("close"); };
    ws.terminate = () => ws.close("terminated");
    context.wss.emit("connection", ws);
    ws.say = async (msg) => { ws.emit("message", Buffer.from(JSON.stringify(msg))); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
    return ws;
  };
  return { context, connect, rows };
}

const paired = () => [
  { user_id: OTHER, token: bridgeToken.hashBridgeToken(TOKEN), status: "connected" },
  { user_id: "11111111-2222-4333-8444-555555555555", token: bridgeToken.hashBridgeToken(OTHER_TOKEN), status: "connected" },
];

test("a paired Mac is answered with proof before its token is asked for, and only that token is accepted", async () => {
  const { context, connect } = bridgeServer({ rows: paired() });
  const ws = connect();
  const nonce = crypto.randomBytes(16).toString("hex");
  await ws.say({ type: "hello", v: 2, userId: OTHER, nonce });
  const challenge = ws.sent.at(-1);
  assert.equal(challenge.type, "challenge");
  assert.equal(challenge.proof, handshake.serverProof(bridgeToken.hashBridgeToken(TOKEN), nonce, challenge.nonce), "keyed with what the server keeps of this Mac's token");
  await ws.say({ type: "auth", v: 2, token: TOKEN });
  assert.equal(ws.sent.at(-1).type, "authenticated");
  assert.equal(context.bridgeConnections.get("user:" + OTHER), ws);

  const swapped = connect();
  await swapped.say({ type: "hello", v: 2, userId: OTHER, nonce });
  await swapped.say({ type: "auth", v: 2, token: OTHER_TOKEN });
  assert.equal(swapped.sent.at(-1).type, "error", "another Mac's valid token, on this Mac's challenge");
  assert.ok(swapped.closed);
  assert.equal(context.bridgeConnections.get("user:" + OTHER), ws);
});

test("a Mac this Closedhand has no pairing for gets no challenge", async () => {
  const { connect } = bridgeServer({ rows: paired() });
  const ws = connect();
  await ws.say({ type: "hello", v: 2, userId: "99999999-8888-4777-8666-555555555555", nonce: "ab".repeat(16) });
  assert.deepEqual(ws.sent.map((m) => m.type), ["error"]);
  const bad = connect();
  await bad.say({ type: "hello", v: 2, userId: "not-a-user", nonce: "short" });
  assert.deepEqual(bad.sent, []);
  assert.ok(bad.closed);
});

test("a Bridge from before the handshake is told to update, and the dashboard can say so", async () => {
  const { context, connect } = bridgeServer({ rows: paired() });
  const ws = connect();
  await ws.say({ type: "auth", token: TOKEN });
  assert.deepEqual(ws.sent.map((m) => m.type), ["outdated"]);
  assert.equal(ws.closed, 4426);
  assert.ok(context.bridgeOutdated.has(OTHER));
  assert.ok(!context.bridgeConnections.has("user:" + OTHER), "its token alone no longer connects it");

  const pairing = connect();
  await pairing.say({ type: "pair", code: "K7QX2M" });
  assert.deepEqual(pairing.sent.map((m) => m.type), ["outdated"]);
  assert.ok(context.bridgeOutdatedCodes.has("K7QX2M"), "typed on the dashboard, this code says to update");
  const current = connect();
  await current.say({ type: "pair", v: 2, code: "M2XQ7K" });
  assert.deepEqual(current.sent.map((m) => m.type), ["waiting"]);

  // Once updated, the same Mac connects, and the note goes.
  const updated = connect();
  await updated.say({ type: "hello", v: 2, userId: OTHER, nonce: "cd".repeat(16) });
  await updated.say({ type: "auth", v: 2, token: TOKEN });
  assert.equal(updated.sent.at(-1).type, "authenticated");
  assert.ok(!context.bridgeOutdated.has(OTHER));
});

test("the Mac app's own Bridge is proved to with the token the app made, before the database has it", async () => {
  const { context, connect, rows } = bridgeServer({ rows: [], env: { CLOSEDHAND_DESKTOP: "1", BRIDGE_TOKEN: TOKEN } });
  const ws = connect();
  const nonce = "ef".repeat(16);
  await ws.say({ type: "hello", v: 2, userId: ADMIN, nonce });
  assert.equal(ws.sent.at(-1).proof, handshake.serverProof(bridgeToken.hashBridgeToken(TOKEN), nonce, ws.sent.at(-1).nonce));
  await ws.say({ type: "auth", v: 2, token: TOKEN });
  assert.equal(ws.sent.at(-1).type, "authenticated");
  assert.equal(context.bridgeConnections.get("user:" + ADMIN), ws);
  assert.equal(rows[0].token, bridgeToken.hashBridgeToken(TOKEN), "kept as a hash, as every pairing is");
});

test("the Windows app is proved to and connected with its own token, without knowing whose Closedhand it is", async () => {
  const env = { CLOSEDHAND_WINDOWS_APP: "1", BRIDGE_TOKEN: TOKEN }, nonce = "ab".repeat(16);
  const { context, connect } = bridgeServer({ rows: [], env });
  const ws = connect();
  await ws.say({ type: "hello", v: 2, own: true, nonce });
  assert.equal(ws.sent.at(-1).proof, handshake.serverProof(bridgeToken.hashBridgeToken(TOKEN), nonce, ws.sent.at(-1).nonce));
  await ws.say({ type: "auth", v: 2, token: TOKEN });
  assert.equal(ws.sent.at(-1).type, "authenticated");
  assert.equal(context.bridgeConnections.get("user:" + ADMIN), ws);
  // Setup's id for this PC follows, which the app gives back to closedhand.com if it is removed.
  assert.match(fs.readFileSync(path.join(__dirname, "../webapp/server.js"), "utf8"), /if \(process\.env\.CLOSEDHAND_WINDOWS_APP\) require\("\.\/setup-report"\)\.installId\(\)\.then\(\(id\) => ws\.send\(JSON\.stringify\(\{ type: "setup_id", id \}\)\)\)/);
  assert.match(fs.readFileSync(path.join(__dirname, "../windows/src/Link.cs"), "utf8"), /case "setup_id": if \(Connected && line == l\) Pc\.SetupId = ask\.Text\("id"\); break;/);
  const wrong = connect();
  await wrong.say({ type: "hello", v: 2, own: true, nonce });
  await wrong.say({ type: "auth", v: 2, token: "f".repeat(48) });
  assert.equal(wrong.sent.at(-1).type, "error", "no other token does");
  // Anywhere else, "own" names nobody.
  const mac = bridgeServer({ rows: paired(), env: { CLOSEDHAND_DESKTOP: "1", BRIDGE_TOKEN: TOKEN } }).connect();
  await mac.say({ type: "hello", v: 2, own: true, nonce });
  assert.deepEqual(mac.sent, []);
  assert.ok(mac.closed);
});

test("the status says to update while an old Bridge keeps trying, and the dashboard and web chat say how", () => {
  const server = read("webapp/server.js");
  const status = server.slice(server.indexOf('app.get("/api/bridge/status",'), server.indexOf("// Disconnect bridge"));
  assert.match(status, /if \(!actuallyConnected && bridgeOutdated\.has\(userId\)\) return res\.json\(\{ status: "outdated"/);
  const dash = read("webapp/views/dashboard.html");
  assert.match(dash, /outdated \? 'Update Bridge' : 'Not connected'/);
  assert.match(dash, /outdated \? '<a href="\/download\/ClosedHandBridge\.dmg" download class="mac-step-btn"/);
  assert.match(read("webapp/views/index.html"), /if \(data\.status === 'outdated' && !data\.desktop\) return \{ title: 'Update Closedhand Bridge'/);
});

test("Bridge obeys only a server that proved itself, over wss:// or on this Mac, and opens apps by name with Use apps on", () => {
  const swift = read("bridge-app/Sources/BridgeManager.swift");
  assert.match(swift, /case "request":[\s\S]{0,300}guard serverProven, isConnected else \{/, "a request before the proof is not done");
  assert.match(swift, /case "authenticated":[\s\S]{0,120}guard serverProven else \{ return \}/);
  assert.match(swift, /case "challenge":[\s\S]{0,700}BridgeManager\.serverProofValid\(token: token, clientNonce: clientNonce, serverNonce: nonce, proof: proof\) else \{[\s\S]{0,200}refuseServer\(\)/);
  assert.match(swift, /serverProven = true\n\s+sendJSON\(\["type": "auth", "v": BridgeManager\.protocolVersion, "token": token\]\)/, "the token goes only after the proof");
  assert.match(swift, /sendJSON\(\["type": "hello", "v": BridgeManager\.protocolVersion, "userId": userId \?\? "", "nonce": clientNonce\]\)/);
  assert.doesNotMatch(swift, /"type": isPaired \? "auth" : "pair"/, "never the token first");
  assert.match(swift, /if scheme == "wss" \{ return url \}\n\s+if scheme == "ws" && \["localhost", "127\.0\.0\.1", "::1", "\[::1\]"\]\.contains\(host\) \{ return url \}\n\s+return nil/);
  assert.match(swift, /func connect\(\) \{\n\s+guard let url = BridgeManager\.allowedServerURL\(serverUrl\) else \{/);
  assert.match(read("bridge-app/Sources/SettingsView.swift"), /guard BridgeManager\.allowedServerURL\(bridge\.serverUrl\) != nil else \{/, "the token goes nowhere Bridge wouldn't connect");
  assert.match(swift, /case "system\.launch_app":[\s\S]{0,200}guard unrestrictedMode else \{ return \["error": "Opening apps needs Use apps/);
  const system = read("bridge-app/Sources/Bridges/SystemBridge.swift");
  assert.match(system, /guard isAppName\(appName\) else \{/);
  assert.match(system, /!trimmed\.contains\("\/"\) && !trimmed\.contains\(":"\)/, "a name, never a path");
});

test("a computer that has not proved it is paired can't send more than who it is", () => {
  const open = () => { const socket = new EventEmitter(); socket.destroy = () => { socket.gone = true; }; const ws = {}; handshake.smallUntilKnown(socket, ws); return { socket, ws }; };
  const send = (socket, size) => { for (let left = size; left > 0; left -= 16384) socket.emit("data", Buffer.alloc(Math.min(left, 16384))); };
  const stranger = open();
  send(stranger.socket, 2000);
  assert.ok(!stranger.socket.gone);
  send(stranger.socket, 5 << 20);
  assert.ok(stranger.socket.gone);
  const mac = open();
  send(mac.socket, 2000);
  mac.ws.bridgeUserId = ADMIN;
  send(mac.socket, 5 << 20);
  assert.ok(!mac.socket.gone, "a paired Mac sends files");
  assert.equal(mac.socket.listenerCount("data"), 0, "and is no longer counted");
});

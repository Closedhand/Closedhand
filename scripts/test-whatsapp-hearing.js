// Linked WhatsApp can stay open, answering keep-alives and sending, while
// nothing comes in (lib/platforms/whatsapp-linked.js). An open connection
// that has heard nothing is opened again, so held messages arrive, at most
// once in half an hour.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
// The rule as the file has it, without loading the module (and the packages it needs).
const wa = read("lib/platforms/whatsapp-linked.js");
const box = {};
vm.runInNewContext(wa.match(/const REOPEN_GAP_MS = .*;/)[0] + "\n" + wa.slice(wa.indexOf("function deaf("), wa.indexOf("\n}\n", wa.indexOf("function deaf(")) + 2) + "\nthis.deaf = deaf;", box);
const { deaf } = box;

test("an open connection that has heard nothing since is opened again, at most once in half an hour", () => {
  const now = Date.parse("2026-12-04T14:00:00Z"), min = 60000;
  const quiet = { open: true, heardAt: now - 61 * min, since: now - 60 * min, reopenedAt: 0, now };
  assert.equal(deaf(quiet), true);
  assert.equal(deaf({ ...quiet, heardAt: now - 5 * min }), false, "heard within the hour");
  assert.equal(deaf({ ...quiet, open: false }), false, "a closed one is the watcher's to open");
  assert.equal(deaf({ ...quiet, reopenedAt: now - 20 * min }), false, "opened again 20 minutes ago");
  assert.equal(deaf({ ...quiet, reopenedAt: now - 31 * min }), true);
});

test("whatever comes in is timed, and Closedhand writing in the self-chat expects something back", () => {
  assert.match(wa, /for \(const tag of \["CB:message", "CB:receipt", "CB:notification"\]\) sock\.ws\.on\(tag, heard\);/);
  assert.match(wa, /if \(u\.connection === "open"\) \{\n\s*_open = true;\n\s*sure\(\);\n\s*heard\(\);/, "opening counts as hearing");
  assert.match(wa, /noteCard\(message, last\);\n[^\n]*noteOffer\(message, last\);\n\s*afterWriting\(\);\n\s*return last;/);
  assert.match(wa, /setTimeout\(\(\) => reopenIfDeaf\(at - BEFORE_WRITING_MS, "since Closedhand wrote"\), ANSWER_MS\)/);
  assert.match(wa, /setInterval\(\(\) => reopenIfDeaf\(Date\.now\(\) - QUIET_MS, "for an hour"\), 5 \* 60 \* 1000\)\.unref\(\);/);
  assert.match(wa, /_reopenedAt = now;\n\s*console\.log\(`\[wa-linked\] nothing has come in \$\{why\}; opening the connection again`\);\n\s*try \{ _sock\.end\(new Error\("nothing coming in"\)\); \} catch \(_\) \{\}/);
  // Closed that way, the watcher opens it again: only a phone logout clears the session.
  assert.match(wa, /if \(code === DisconnectReason\.loggedOut\) \{/);
  // Turned off here, the log says so, not that the phone did it (2026-12-06).
  assert.match(wa, /const byUs = _sock !== sock;\n\s+_sock = null;/);
  assert.match(wa, /console\.log\(`\[wa-linked\] logged out \$\{byUs \? "by Closedhand" : "from the phone"\}; clearing session`\);/);
  assert.match(wa, /async function stopSocket\(\) \{\n\s+const s = _sock;\n\s+_sock = null;/, "stopping lets go of the socket before logging out");
});

// What was said while Closedhand was away: held until the catch-up ends,
// then listed in one message, numbered, each with when it was sent, for the
// person to say which to pick back up (2026-12-10: answered one by one, a
// backlog of hours was a stream of replies). Run here with what it calls
// stood in for.
const fnSrc = (name) => { const at = wa.indexOf(`function ${name}(`); const from = wa.lastIndexOf("\n", at) + 1; return wa.slice(from, wa.indexOf("\n}\n", at) + 2); };
function away(handled = []) {
  const seen = { turns: [], sent: [], said: [], handled: [], after: [], opts: null };
  const box = {
    _awaySaid: new Map(), _handled: new Set(handled), _lastRealMsgAt: 0, _ownerUserId: "u1", _selfJid: "me@s.whatsapp.net", ctx: { activeUserStore: {} }, console: { log() {}, error() {}, warn() {} },
    takeTurn: async (msg, text, kind, away) => seen.turns.push({ id: msg.key.id, text, away }),
    rememberHandled: async (id) => seen.handled.push(id),
    unwrap: (m) => m, withForwardTag: (t) => t, findWriter: async () => {},
    transcribeAudio: async (buf) => `heard ${buf}`, downloadMedia: async (msg) => `bytes of ${msg.key.id}`,
    sendLinkedMessage: async (jid, text) => seen.sent.push(text),
    getConversation: () => ({ push: (m) => seen.said.push(m) }), saveStore: () => {},
    inSelfChatTurn: async (fn, options) => { seen.opts = options; await fn("u1"); },
    require: (m) => (m === "../timezone" ? { getUserTimezone: () => "Europe/London", eventWhen: (iso) => iso.slice(11, 16) }
      : m === "../one-chat" ? { after: async (a) => seen.after.push(a) } : require(m)),
  };
  vm.runInNewContext(["answerAway", "listAway", "awayList", "awayWords"].map(fnSrc).join("\n") + "\nthis.answerAway = answerAway;", box);
  const said = (id, hhmm, text, kind = null, message = {}) => box._awaySaid.set(id, { msg: { key: { id }, message }, text, kind, sentAt: Date.parse(`2026-12-10T${hhmm}:00Z`) });
  return { box, seen, said };
}

test("what was said while away is listed in one message, numbered, in the order sent, for the person to pick back up", async () => {
  const { box, seen, said } = away(["answered"]);
  said("c", "21:44", "Test");
  said("a", "14:02", "remind me to call\nthe bank at 4");
  said("answered", "15:00", "already answered here");
  said("b", "18:30", "", "audio", { audioMessage: {} });
  said("p", "19:00", "", "image", { imageMessage: { caption: "what plant is this" } });
  await box.answerAway();
  assert.equal(seen.turns.length, 0, "none answered on its own");
  assert.deepEqual([...seen.sent], ["I was offline when these came in:\n\n1. 14:02: remind me to call the bank at 4\n2. 18:30: (voice message) heard bytes of b\n3. 19:00: (picture) what plant is this\n4. 21:44: Test\n\nReply with the numbers you want me to pick back up."]);
  assert.equal(seen.said[0].content, seen.sent[0], "the list joins the conversation, so a reply is read against it");
  assert.equal(seen.after[0].reply, seen.sent[0], "and shows in the web chat");
  assert.deepEqual([...seen.handled], ["a", "b", "p", "c"], "each marked, so a restart can't list it again");
  assert.equal(seen.opts.housekeeping, true, "Closedhand's own message, not one of theirs");
  assert.equal(box._awaySaid.size, 0);

  const one = away();
  one.said("x", "21:31", "what's on tomorrow");
  await one.box.answerAway();
  assert.equal(JSON.stringify(one.seen.turns), JSON.stringify([{ id: "x", text: "what's on tomorrow", away: true }]), "one alone is answered as any message, saying it waited");
  assert.equal(one.seen.sent.length, 0);
});

test("a voice message that can't be heard is still listed, saying so", async () => {
  const { box, seen, said } = away();
  box.transcribeAudio = async () => { throw new Error("no speech"); };
  said("a", "10:00", "", "audio", { audioMessage: {} });
  said("b", "10:05", "and this");
  await box.answerAway();
  assert.match(seen.sent[0], /1\. 10:00: \(a voice message I couldn't hear\)\n2\. 10:05: and this/);
});

test("however long ago it was sent, what nothing answered is listed", () => {
  assert.match(wa, /if \(away && !sentAt\) continue;/);
  assert.doesNotMatch(wa, /TURN_MAX_AGE_MS|lastStretch/);
});

test("a replay waits for the end of the catch-up; a live message is answered at once", () => {
  assert.match(wa, /if \(away\) \{ _awaySaid\.set\(msg\.key\.id, \{ msg, text, kind, sentAt \}\); pickUpAway\(\); continue; \}\n\s*await takeTurn\(msg, text, kind, false\);/);
  assert.match(wa, /if \(away \|\| !USER_CONTENT\.some\(\(k\) => m\[k\]\)\) continue;/, "an old message of a kind it can't read gets no late notice");
});

test("a catch-up that stops before its end is opened again, so live messages are not held behind it", () => {
  assert.match(wa, /const CATCH_UP_QUIET_MS = 2 \* 60 \* 1000;/);
  assert.match(wa, /setInterval\(\(\) => \{ if \(_catchingUp\) reopenIfDeaf\(Date\.now\(\) - CATCH_UP_QUIET_MS, "for two minutes before the end of the catch-up"\); \}, 30 \* 1000\)\.unref\(\);/);
});

test("the WhatsApp library asks for every batch of the backlog, not just the first", () => {
  // 7.2.0's requestOfflineBatch keeps asking until the end marker; 7.0.0-rc14 asked once.
  const lock = JSON.parse(read("package-lock.json"));
  const [major, minor] = lock.packages["node_modules/@whiskeysockets/baileys"].version.split(".").map(Number);
  assert.ok(major > 7 || (major === 7 && minor >= 2), "Baileys 7.2.0 or later");
  assert.equal(fs.existsSync(path.join(__dirname, "..", "lib", "baileys-pairing-fix.js")), false, "the library carries the fixes once patched in by hand");
});

// The real file, with everything it calls stood in for and a connection whose
// events are sent by hand, in any order.
function linked({ me = "1555:7@s.whatsapp.net" } = {}) {
  const EventEmitter = require("node:events"), real = require;
  const socks = [], turns = [], lines = [], timers = [];
  let clock = 1e12;
  const anything = () => new Proxy(function () {}, { get: (t, k) => (k === "then" ? undefined : k === Symbol.toPrimitive ? () => "" : k === Symbol.iterator ? undefined : anything()), apply: () => anything(), construct: () => anything() });
  const row = { data: { metadata: { handled: ["old"] } } };
  const query = () => { const q = { select: () => q, eq: () => q, single: async () => row, upsert: async () => ({}), update: () => q, maybeSingle: async () => row, then: (ok) => Promise.resolve(row).then(ok) }; return q; };
  const stand = {
    "@whiskeysockets/baileys": { DisconnectReason: { loggedOut: 401 }, WAMessageStubType: { REVOKE: 1 }, proto: { Message: { ProtocolMessage: { Type: {} } } }, makeWASocket: () => { const s = { ev: new EventEmitter(), ws: new EventEmitter(), user: { id: me, lid: "99:7@lid" }, end: () => { s.ended = true; } }; socks.push(s); return s; } },
    "../sealed-auth-state": { useSealedAuthState: async () => ({ state: { creds: { me: { id: me, lid: "99:7@lid" } } }, saveCreds() {} }) },
    "../../user-store": { UserStore: class {}, supabase: { from: query, rpc: async () => ({ data: [] }) } },
  };
  const box = {
    module: { exports: {} }, exports: {}, process: { env: {}, on() {} }, Buffer, URL, AbortController, __dirname: path.join(__dirname, "..", "lib", "platforms"),
    console: { log: (l) => lines.push(String(l)), warn() {}, error() {}, info() {}, debug() {} },
    require: (m) => stand[m] || (/^(node:)?(path|crypto|util|events)$/.test(m) ? real(m) : /^\.\.\/(whatsapp-quote|whatsapp-names|forwarded)$/.test(m) ? real(`../lib/${m.slice(3)}`) : m === "fs" ? { mkdirSync() {}, rmSync() {}, existsSync: () => false } : anything()),
    Date: class extends Date { static now() { return clock; } },
    setTimeout: (fn, ms) => { const t = { fn, at: clock + ms, unref() { return t; } }; timers.push(t); return t; },
    clearTimeout: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    setInterval: () => ({ unref() {} }), clearInterval() {}, setImmediate, queueMicrotask,
  };
  box.global = box.globalThis = box;
  vm.runInNewContext(wa.replace(/^#!.*/, "") + `
    ingestMessages = async () => {};
    takeTurn = async (msg, text, kind, away) => { _handled.add(msg.key.id); __turns.push([msg.key.id, away]); };
    listAway = async (said) => { for (const s of said) { _handled.add(s.msg.key.id); __turns.push([s.msg.key.id, "listed"]); } };
    updateConnMeta = async () => {}; openConversationIfNew = async () => {}; pinShortcuts = async () => {}; pairStoredIds = async () => {};
    this.start = () => startSocket("u1");
    this.stuck = () => _catchingUp && deaf({ open: _open, heardAt: _heardAt, since: Date.now() - CATCH_UP_QUIET_MS, reopenedAt: _reopenedAt, now: Date.now() });`,
    Object.assign(box, { __turns: turns }));
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
  const pass = async (ms) => { await settle(); clock += ms; for (const t of timers.filter((x) => x.at <= clock)) { timers.splice(timers.indexOf(t), 1); t.fn(); } await settle(); };
  const does = {
    open: (s) => s.ev.emit("connection.update", { connection: "open" }),
    marker: (s) => s.ev.emit("connection.update", { receivedPendingNotifications: true }),
    close: (s) => s.ev.emit("connection.update", { connection: "close" }),
  };
  const said = (s, id, type) => s.ev.emit("messages.upsert", { type, messages: [{ key: { id, remoteJid: "1555@s.whatsapp.net", fromMe: true }, message: { conversation: `words ${id}` }, messageTimestamp: 1e9 }] });
  return { box, turns, lines, pass, settle, connect: async () => { await box.start(); return socks.at(-1); }, does, said };
}

// Lists made inside the stood-in file are another realm's, so by their words.
const same = (got, want, why) => assert.equal(JSON.stringify(got), JSON.stringify(want), why);

test("whichever comes first, the opening, the last of the backlog or WhatsApp's marker, what was said is answered once", async () => {
  for (const order of ["marker said open", "marker open said", "said marker open", "open said marker", "said open marker", "open marker said"]) {
    const w = linked(), s = await w.connect();
    for (const step of order.split(" ")) { step === "said" ? w.said(s, "m1", "append") : w.does[step](s); await w.settle(); }
    await w.pass(3000);
    same(w.turns, [["m1", true]], order);
    await w.pass(10 * 60 * 1000);
    assert.equal(w.turns.length, 1, `${order}: once`);
    assert.equal(w.box.stuck(), false, `${order}: a connection that has caught up is left open`);
  }
});

test("several said while away are listed together, though they come one after another behind the marker", async () => {
  const w = linked(), s = await w.connect();
  w.does.marker(s); w.does.open(s); await w.settle();
  w.said(s, "a", "append"); await w.pass(500); w.said(s, "b", "append"); await w.pass(3000);
  same(w.turns, [["a", "listed"], ["b", "listed"]]);
  w.said(s, "c", "notify"); await w.settle();
  same(w.turns.at(-1), ["c", false], "a live one is answered at once");
});

test("a connection lost before it could answer answers on the next, and one with no marker still reads as stuck", async () => {
  const w = linked(), s = await w.connect();
  w.does.marker(s); w.said(s, "m1", "append"); w.said(s, "old", "append"); await w.settle();
  w.does.close(s); await w.pass(5000);
  assert.equal(w.turns.length, 0, "nothing to answer on");
  const next = await w.connect();
  w.does.open(next); await w.settle();
  await w.pass(3 * 60 * 1000);
  assert.equal(w.box.stuck(), true, "no marker for three minutes");
  assert.equal(w.turns.length, 0);
  w.does.marker(next); await w.pass(3000);
  same(w.turns, [["m1", true]], "and nothing answered before is answered again");
});

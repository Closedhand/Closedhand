// Everything Closedhand says unprompted lands in someone's own chat app, so
// each message must be accurate, specific and wanted. These are the checks
// that hold it to that (lib/nudge-gate.js) and the mistakes Pulse made before
// them: meeting times given to the model in UTC, mail that synced late never
// looked at, a screening that failed counted as nothing to say, the recent
// chat never seen, quiet hours kept by Pulse alone, and messages raised in
// the night either sent in it or lost.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

require.cache[require.resolve("../lib/db")] = { id: "db", loaded: true, exports: { supabase: {} } };
const gate = require("../lib/nudge-gate");
const tz = require("../lib/timezone");
const proactive = require("../lib/proactive");
const { quietNow } = proactive;

const tokyo = { userId: "u1", location: { timezone: "Asia/Tokyo" }, profile: { settings: {} },
  conversations: [{ role: "user", content: "Is the dentist still on Thursday?" }, { role: "assistant", content: [{ type: "text", text: "Yes, Thursday at 09:00." }] }] };
const judge = (answer, seen = []) => () => ({ model: "main", client: { messages: { create: async (req) => { seen.push(req); if (answer instanceof Error) throw answer; return { content: [{ type: "text", text: answer }] }; } } } });

test("a message goes only when the person's LLM clearly says so, and never when the check cannot run", async () => {
  const seen = [];
  const ok = await gate.check({ userId: "u1", store: tokyo, message: "Ravi moved Saturday's dinner at Hearth to 19:30.", evidence: "EMAIL from Ravi: dinner at Hearth moved to 19:30 on Saturday", modelFor: judge('{"send": true, "problems": []}', seen) });
  assert.deepEqual(ok, { send: true, problems: [] });
  const asked = JSON.parse(seen[0].messages[0].content);
  assert.match(asked.now, /\(Asia\/Tokyo\)/, "judged against the time where they are");
  assert.equal(asked.recent_conversation[0].text, "Is the dentist still on Thursday?", "and what they already know");
  assert.match(seen[0].system, /a fact in the message[^\n]*is not in the evidence, or differs from it[\s\S]*a time or day is not right for where the user is now[\s\S]*When unsure, say no\./);
  // "You won't be back by then?" from a dad abroad, answered "no", was read as
  // back where the flight lands, and they were told to correct themselves.
  assert.match(seen[0].system, /- it tells them something they said, wrote or decided is wrong, or that they should change it, and the evidence does not state outright that it is wrong: they know their own plans and people, and a reading of the evidence is not enough\./);
  // A project's open items, settled since in a chat or put off to the day,
  // went out as things to chase this week: every fact matched the notes.
  assert.match(seen[0].system, /- it asks them to do, chase, check or decide something that does not need them now: the evidence shows it is done or settled, no longer needed, or will be decided or done anyway, by someone else or later at a set time, or the message itself gives that reason\. Closedhand's own notes \(a project's summary and open items\) can be out of date: where a message or email in the evidence shows otherwise, it wins;/);
  assert.match(require("fs").readFileSync(require("path").join(__dirname, "../lib/pulse.js"), "utf8"), /\$\{p\.name\}, Closedhand's notes: /, "Pulse gives a project's line as Closedhand's notes");

  const no = await gate.check({ userId: "u1", store: tokyo, message: "Your dentist is on Friday.", evidence: "Dentist Thursday 09:00", modelFor: judge('{"send": false, "problems": ["The evidence says Thursday"]}') });
  assert.deepEqual(no, { send: false, problems: ["The evidence says Thursday"] });
  assert.equal((await gate.check({ userId: "u1", store: tokyo, message: "x y z", evidence: "", modelFor: judge("I think it is fine") })).send, false, "an answer that is not a verdict");
  assert.equal((await gate.check({ userId: "u1", store: tokyo, message: "Ravi moved dinner to 19:30.", evidence: "Ravi: 19:30", modelFor: judge('Checked it.\n{"send": true, "problems": []}') })).send, true, "words around the JSON");
  assert.equal(seen[0].max_tokens, 8000, "room for a reasoning LLM to finish");
  assert.equal((await gate.check({ userId: "u1", store: tokyo, message: "x y z", evidence: "", modelFor: judge(new Error("provider down")) })).send, false, "fails closed");
  assert.equal((await gate.check({ userId: "u1", store: tokyo, message: "  ", evidence: "" })).send, false);
});

test("times are where the person is, and an all-day event is its own date", () => {
  assert.equal(tz.eventWhen("2026-11-13", "Asia/Tokyo"), "Friday 13 November, all day");
  assert.match(tz.eventWhen("2026-10-17T02:00:00+08:00", "Asia/Tokyo"), /^Saturday,? 17 October at 03:00$/);
  assert.match(tz.eventWhen("2026-10-17T02:00:00+08:00", "Europe/London"), /^Friday,? 16 October at 19:00$/);
});

// A stand-in for the database: chat links, held messages, and what was asked.
function fakeDb(rows = { chat_links: [], held_messages: [], agent_tasks: [] }) {
  const q = (table) => {
    const filters = [];
    const api = {
      select: () => api, order: () => api, gt: () => api, limit: () => api,
      eq: (k, v) => { filters.push([k, v]); return api; },
      in: (k, list) => { filters.push([k, list]); return api; },
      insert: async (row) => { rows[table].push({ id: "h" + rows[table].length, created_at: new Date().toISOString(), ...row }); return { error: null }; },
      delete: () => ({ eq: async (k, v) => { rows[table] = rows[table].filter((r) => r[k] !== v); return { error: null }; } }),
      then: (ok) => ok({ data: rows[table].filter((r) => filters.every(([k, v]) => (Array.isArray(v) ? v.includes(r[k]) : r[k] === v))), error: null }),
    };
    return api;
  };
  return { rows, from: q };
}

test("quiet hours, in the person's own time zone, hold every notice until they end", async () => {
  const at = (iso) => new Date(iso);
  assert.equal(quietNow(tokyo, at("2026-10-24T14:00:00Z")), true, "23:00 in Tokyo");
  assert.equal(quietNow(tokyo, at("2026-10-24T01:00:00Z")), false, "10:00 in Tokyo");
  assert.equal(quietNow({ ...tokyo, profile: { settings: { pulse_settings: { quietEnabled: false } } } }, at("2026-10-24T14:00:00Z")), false);
  assert.equal(quietNow({ ...tokyo, profile: { settings: { pulse_settings: { quietStart: 1, quietEnd: 6 } } } }, at("2026-10-24T18:00:00Z")), true, "03:00 inside 1 to 6");

  const db = fakeDb();
  // What goes out is kept in the conversation (proactive.js keepSaid): a
  // fresh copy saved under the person's lock, stood in here.
  const ctx = require("../lib/context");
  const fresh = { conversations: [], saves: 0, async save() { this.saves++; } };
  const stand = { "../user-store": { supabase: db, UserStore: { load: async () => fresh } }, "../lib/user-mutex": { acquireUserMutex: async (u, fn) => fn() },
    "../lib/storage": { swapToCloudStore: (store, uid) => { ctx.activeUserStore = store; ctx.activeUserId = uid; ctx.store = { conversations: { [uid]: store.conversations } }; }, syncAdapterBack() {}, cleanupUserContext() { ctx.activeUserStore = null; ctx.activeUserId = null; ctx.store = { conversations: {} }; } },
    "../lib/conversation": { getConversation: (u) => ctx.store.conversations[u] } };
  for (const [m, exports] of Object.entries(stand)) require.cache[require.resolve(m)] = { id: m, loaded: true, exports };
  const settle = () => new Promise((r) => setTimeout(r, 20));
  delete require.cache[require.resolve("../lib/proactive")];
  const p = require("../lib/proactive");
  const sent = [];
  require.cache[require.resolve("../lib/messaging")] = { id: "m", loaded: true, exports: { sendToPlatform: async (...a) => sent.push(a) } };
  const settings = (quiet, step = "done") => ({ location: { timezone: "Asia/Tokyo" }, profile: { settings: { onboarding_step: step, pulse_settings: { deliveryPlatforms: ["telegram"], ...(quiet ? { quietStart: 0, quietEnd: 24 } : { quietEnabled: false }) } } } });
  const links = [{ platform: "telegram", platform_user_id: "7" }, { platform: "discord", platform_user_id: "9" }];

  assert.equal(await p.deliverUnprompted("u1", settings(true), links, (t) => `Bank needs you, via ${t.platform}`), true, "held counts as told");
  assert.equal(sent.length, 0, "nothing in the night");
  assert.deepEqual(db.rows.held_messages.map((h) => [h.platform, h.text]), [["telegram", "Bank needs you, via telegram"]], "only the chosen chat app");
  assert.equal(await p.sendHeld("u1", async () => settings(true)), 0, "still quiet");
  assert.equal(await p.sendHeld("u1", async () => settings(false)), 1);
  assert.deepEqual(sent, [["telegram", "7", "Bank needs you, via telegram"]]);
  assert.equal(db.rows.held_messages.length, 0, "and it goes once");

  // Closedhand's first words are its introduction: a notice sent first was
  // kept as its first message, and the web chat answered their hello without
  // the introduction. Held until the introduction ends, then sent.
  assert.equal(await p.deliverUnprompted("u1", settings(false, null), links, () => "Your free days end soon"), true, "held counts as told");
  assert.equal(await p.deliverUnprompted("u1", settings(false, "names"), links, () => "A second"), true);
  assert.equal(sent.length, 1, "nothing before the introduction ends, whatever the hour");
  assert.equal(await p.sendHeld("u1", async () => settings(false, "names")), 0, "still being introduced");
  assert.equal(await p.sendHeld("u1", async () => ({ ...settings(false, null), facts: { _onboarded: "2026-12-10" } })), 2, "introduced, by the step or the mark");
  assert.deepEqual(sent.slice(1).map((a) => a[2]), ["Your free days end soon", "A second"], "oldest first");
  sent.length = 1; fresh.conversations.length = 1;

  // Nothing of its own in the middle of their work with Closedhand: a notice
  // about their free days landed just after they handed a task over, and
  // read as random (2026-12-10). Held while the task runs, sent once it is done.
  db.rows.agent_tasks.push({ id: "t1", user_id: "u1", status: "running" });
  assert.equal(await p.deliverUnprompted("u1", settings(false), links, () => "Mid-task"), true, "held counts as told");
  assert.equal(sent.length, 1, "nothing while a task of theirs runs");
  assert.equal(await p.sendHeld("u1", async () => settings(false)), 0, "still running");
  db.rows.agent_tasks[0].status = "completed";
  assert.equal(await p.sendHeld("u1", async () => settings(false)), 1, "sent once it is done");
  assert.equal(sent.at(-1)[2], "Mid-task");
  sent.length = 1; db.rows.agent_tasks.length = 0;
  await settle(); fresh.conversations.length = 1;

  assert.equal(await p.deliverUnprompted("u1", settings(false), links, () => "Now"), true);
  assert.equal(sent.length, 2, "out of quiet hours it goes at once");
  await settle();
  assert.deepEqual(fresh.conversations.map((m) => [m.role, m.content, m.via]), [["assistant", "Bank needs you, via telegram", "telegram"], ["assistant", "Now", "telegram"]],
    "each message is kept in the conversation once it goes, held ones when they go, so a reply to it is read against it");
  // Run for the person whose chat is loaded: their older copy is left alone,
  // so a save they make later does not write it over this one, and nothing
  // is kept twice.
  const own = [];
  ctx.activeUserId = "u1"; ctx.store = { conversations: { u1: own } };
  await p.keepSaid("u1", "Does the dinner on Tue still stand?", "telegram");
  assert.deepEqual(own, []);
  assert.equal(fresh.conversations.at(-1).content, "Does the dinner on Tue still stand?");
  await p.keepSaid("u1", "Does the dinner on Tue still stand?", "telegram");
  assert.equal(fresh.conversations.filter((m) => m.content === "Does the dinner on Tue still stand?").length, 1, "not kept twice");
  for (const m of Object.keys(stand)) delete require.cache[require.resolve(m)];
  ctx.activeUserId = null; ctx.store = null;
  const none = { profile: { settings: { pulse_settings: { deliveryPlatforms: [] } } } };
  assert.equal(await p.deliverUnprompted("u1", none, links, () => "x"), false, "nowhere to send it");
  // Never chosen is the first linked chat app, as the dashboard shows it.
  assert.deepEqual(await p.getProactiveTargets("u1", { profile: { settings: {} } }, links), links.slice(0, 1), "never chosen: the first linked chat app");

  assert.match(read("lib/connection-alert.js"), /require\("\.\/proactive"\)\.deliverUnprompted\(userId, store, links \|\| \[\],/, "notices, bank ones included, use it");
  assert.match(read("migrations/071_held_messages.sql"), /user_id          uuid NOT NULL REFERENCES profiles\(id\) ON DELETE CASCADE/);
  assert.match(read("index.js"), /require\("\.\/lib\/proactive"\)\.start\(\);/);
  assert.doesNotMatch(read("lib/pulse.js"), /function isQuietHours/, "one copy of quiet hours");
  assert.match(read("lib/pulse.js"), /if \(require\("\.\/proactive"\)\.quietNow\(store\)\) \{/);
});

test("the clock follows flight tracking: after a landing, quiet hours and the check use the new place", async () => {
  const { personZone, timeBlock } = require("../lib/time-context");
  const now = new Date("2026-11-02T23:30:00Z"); // 08:30 in Tokyo, 23:30 in London
  const landed = { location: { timezone: "Asia/Tokyo", name: "Tokyo", updated: "2026-10-01T00:00:00Z" }, profile: { settings: {} },
    facts: { "flight-ZX101": JSON.stringify({ flightNumber: "ZX101", departure: { airport: "GMP", tz: "Asia/Tokyo", dateTime: "2026-11-02T10:00:00+09:00" }, arrival: { airport: "LHR", tz: "Europe/London", dateTime: "2026-11-02T22:30:00Z" } }) } };
  assert.equal(personZone(landed, now), "Europe/London", "landed an hour ago");
  assert.equal(personZone({ ...landed, facts: {} }, now), "Asia/Tokyo", "no flight: the saved place");
  assert.equal(quietNow(landed, now), true, "23:30 in London is quiet, though 08:30 in Tokyo is not");
  assert.equal(quietNow({ ...landed, facts: {} }, now), false);
  assert.match(timeBlock(landed, now), /Europe\/London, inferred from flight ZX101/);

  const seen = [];
  const hour = 3600000, iso = (ms) => new Date(ms).toISOString();
  const justLanded = { ...landed, facts: { "flight-ZX101": JSON.stringify({ flightNumber: "ZX101", departure: { airport: "GMP", tz: "Asia/Tokyo", dateTime: iso(Date.now() - 13 * hour) }, arrival: { airport: "LHR", tz: "Europe/London", dateTime: iso(Date.now() - hour) } }) } };
  await gate.check({ userId: "u1", store: justLanded, message: "Your bag for ZX101 is at belt 5.", evidence: "x", modelFor: judge('{"send": true}', seen) });
  assert.match(JSON.parse(seen[0].messages[0].content).now, /Europe\/London/, "the check is told where they are now");
  assert.match(seen[0].system, /A travel time given in its own airport's or property's local time, and saying so, is right/);
  const pulse = read("lib/pulse.js");
  assert.match(pulse, /const userTz = timeContext\.personZone\(store\);/);
  assert.match(pulse, /"\\n\\n" \+ timeContext\.timeBlock\(store\);/, "the writer gets the chat's clock and flight dates");
  assert.doesNotMatch(pulse, /nowStamp/);
});

test("a flight found at setup is told the way every found flight is", () => {
  const onboarding = read("lib/onboarding.js");
  assert.match(onboarding, /require\("\.\/flights-scheduler"\)\.announceNewFlights\(userId, ctx\.activeUserStore \|\| userStore, newFlights\)/);
  assert.doesNotMatch(onboarding, /toLocaleDateString\("en-GB", \{ weekday: "short", day: "numeric", month: "short" \}\)/, "no date in the server's time zone");
});

test("a look with no answer is tried again, not passed over", async () => {
  const { notice } = require("../lib/pulse-triage");
  const run = (raw) => notice({ items: ["[1] EMAIL from a@example.test: x"], level: "medium", ask: async () => raw });
  assert.deepEqual(await run(null), { failed: true });
  assert.deepEqual(await run("sorry, busy"), { failed: true });
  assert.deepEqual(await run('{"pulse": false}'), { pulse: false });
  const pulse = read("lib/pulse.js");
  assert.match(pulse, /if \(verdict\.failed\) \{ console\.log\([^\n]*\); return; \}/, "no markChecked");
});

test("Pulse: new mail by when it arrived, local times, the chat lately, the check, and told only when delivered", () => {
  const pulse = read("lib/pulse.js");
  assert.match(pulse, /\.gt\("created_at", lookback\)\.gt\("received_at", new Date\(Date\.now\(\) - 3 \* 86400000\)\.toISOString\(\)\)/);
  assert.match(pulse, /const line = \(r\) => watches\.itemText\(require\("\.\/chat-thread"\)\.withRelation\(r, people\), userTz\)/, "every item, coming ones included, in the person's time");
  assert.match(pulse, /\.\.\.recent\.map\(\(m\) => `Said in the chat lately/);
  const at = pulse.indexOf("const verdictToSend = await gate.check(");
  assert.ok(at > 0 && at < pulse.indexOf("await deliver(text, items);"), "checked before it goes");
  assert.match(pulse.slice(pulse.indexOf("await deliver(text, items);")), /^await deliver\(text, items\);\n\s*if \(!sent\) return \{ error: "Could not reach any of their chat apps; nothing was delivered\." \};\n[\s\S]{0,450}recordTold/, "told only when it reached someone");
  assert.match(pulse, /try \{ await sendToPlatform\(t\.platform, t\.platform_user_id, text\); sent = true; via = via \|\| t\.platform; \}/);
});

test("Pulse reads what is new from every connection, not only mail and calendar, with times where the person is", () => {
  const pulse = read("lib/pulse.js");
  assert.match(pulse, /\.eq\("user_id", userId\)\.neq\("type", "email"\)\.neq\("source", "conversation"\)\n\s*\.gt\("created_at", lookback\)/, "chats, bookings, pages, bank and the rest");
  assert.match(pulse, /const otherItems = \(newOther \|\| \[\]\)\.filter\(\(r\) => !watches\.ignored\(r\) && unclaimed\(r\) && !facts\.seenAsItCame\(r, wrote\)\)/, "never their own messages, nor what was told or is watched");
  assert.match(pulse, /\.\.\.otherItems\.map\(\(r\) => noted\(line\(r\), follows\.get\(r\), facts\.groupNote\(r, quiet\), replyOf\(r\)\)\),/, "each with whether they wrote since, and a group they never write in marked");
  assert.match(pulse, /const numbered = \[\.\.\.realEmails, \.\.\.otherItems, \.\.\.waitingRows, \.\.\.groupRows, \.\.\.sentLines\.map\(\(\) => null\), \.\.\.coming, \.\.\.projectLines\.map\(\(\) => null\), \.\.\.worldLines\.map\(\(\) => null\), \.\.\.paying\.lines\.map\(\(\) => null\)\];/, "and whatever it tells is recorded as told, never what they sent");
  assert.match(pulse, /\.eq\("type", "message"\)\.neq\("source", "conversation"\)\.eq\("data->>sender", "me"\)/, "what they sent is in the picture, so an answered question is not called unanswered");
  assert.match(pulse, /const sentMail = mailRows\.filter\(\(e\) => Array\.isArray\(e\.data\.labels\) && e\.data\.labels\.includes\("SENT"\)\);/);
  assert.match(pulse, /const evidence = gate\.evidenceFor\(text, \[citedItems\.join\("\\n"\), mailText, sinceLook, chatText, \.\.\.lookedUp, about,/, "the check gets what the message stands on, what those chats said since, the chats it comes from and who the people are");
  assert.match(pulse, /Never hold back something that clears the bar\./);
  assert.doesNotMatch(pulse, /is the RIGHT answer most of the time/, "usefulness is the bar, not rarity");
  const { itemText } = require("../lib/watches");
  const msg = { type: "message", source: "whatsapp", data: { chat_name: "Harbour group", sender: "Ana", date: "2026-10-23T18:42:00Z", text: "Still on for lunch?" } };
  assert.match(itemText(msg, "Asia/Tokyo"), /from Ana, Saturday,? 24 October at 03:42: Still on for lunch\?/, "Friday in UTC was Saturday in Tokyo");
  assert.match(itemText(msg), /2026-10-23T18:42:00Z/, "watches' own use unchanged");
});

test("a sign-in to do again is told once it can be, and again after the next failure", async () => {
  const calls = [];
  const fakeDb = { from: () => ({ update: (m) => { calls.push(m); return { eq: () => ({ eq: async () => ({ error: null }) }) }; } }) };
  require.cache[require.resolve("../lib/db")].exports.supabase = fakeDb;
  const alert = require("../lib/connection-alert");
  const store = { connections: { google: { metadata: { email: "ana@harbour.test", reconnect_required: true, reconnect_told: false } } }, profile: { settings: { pulse_settings: { deliveryPlatforms: [] } } } };
  // No chat app chosen: nothing goes, and nothing is marked told.
  const delivered = [];
  require.cache[require.resolve("../lib/proactive")].exports.deliverUnprompted = async (u, st, l, textFor) => (st.chosen ? (delivered.push(await textFor({ platform: "telegram" })), true) : false);
  const realDb = require.cache[require.resolve("../lib/db")].exports;
  realDb.supabase = { from: (t) => (t === "chat_links" ? { select: () => ({ eq: async () => ({ data: [] }) }) } : fakeDb.from(t)) };
  assert.equal(await alert.tellOwnerOnce("u1", store, "google"), false);
  assert.equal(store.connections.google.metadata.reconnect_told, false, "kept for the next sweep");
  // Once a chat app is chosen, the sweep tells it and marks it told.
  require.cache[require.resolve("../lib/dashboard-links")] = { id: "d", loaded: true, exports: { dashboardUrl: async () => "https://fixture.example/dashboard#connections" } };
  store.chosen = true;
  assert.equal(await alert.tellOwnerOnce("u1", store, "google"), true);
  assert.equal(delivered.length, 1);
  assert.match(delivered[0], /ana@harbour\.test[\s\S]*https:\/\/fixture\.example\/dashboard#connections/);
  assert.equal(store.connections.google.metadata.reconnect_told, true);
  assert.equal(calls.at(-1).metadata.reconnect_told, true, "saved");
  assert.equal(await alert.tellOwnerOnce("u1", store, "google"), false, "and not told twice");
  assert.equal(delivered.length, 1);
  assert.match(read("user-store.js"), /reconnect_required: true, reconnect_reason: reason, reconnect_told: false/, "each new failure is told");
  assert.match(read("user-store.js"), /require\("\.\/lib\/connection-alert"\)\.tellOwnerOnce\(this\.userId, this, service\)/);
  assert.deepEqual(require("../webapp/connection-health").cleared({ email: "a", reconnect_required: true, reconnect_reason: "x", reconnect_told: true }), { email: "a" });
  assert.match(read("index.js"), /require\("\.\/lib\/connection-alert"\)\.start\(\);/);
});

// A background pass holds the copy of the conversation it loaded for
// minutes; saving its facts wrote that copy over the conversation, losing
// what was said meanwhile, the message kept above included.
test("a save writes the conversation only when its copy changed", async () => {
  const writes = [];
  const fakeDb = { from: (table) => ({ upsert: async () => { writes.push(table); return {}; }, update: () => ({ eq: async () => { writes.push(table); return {}; } }),
    insert: (row) => ({ select: () => ({ single: async () => { writes.push(table + " (new)"); return { data: { id: "t-new", ...row } }; } }) }) }) };
  const dbPath = require.resolve("../lib/db"), usPath = require.resolve("../user-store");
  const before = { db: require.cache[dbPath], us: require.cache[usPath] };
  require.cache[dbPath] = { id: dbPath, loaded: true, exports: { supabase: fakeDb } };
  delete require.cache[usPath];
  try {
    const { UserStore } = require("../user-store");
    const store = new UserStore("u1");
    store.activeThreadId = "t1";
    store.conversations = [{ role: "user", content: "Is the dinner still on?" }];
    store.markDirty("conversations"); await store.save();
    assert.deepEqual(writes, ["conversation_threads"], "a copy not known to be as saved is written, to its thread and nowhere else");
    writes.length = 0;
    store.markDirty("conversations"); await store.save();
    assert.deepEqual(writes, [], "unchanged since it was saved: not written over what others said since");
    store.conversations.push({ role: "assistant", content: "Yes, Tue at 8." });
    store.markDirty("conversations"); await store.save();
    assert.deepEqual(writes, ["conversation_threads"], "changed: written");
    // No thread could be made when it was loaded: the save makes one, so
    // what was said is kept, and the next save goes to that thread.
    const adrift = new UserStore("u1");
    adrift.conversations = [{ role: "user", content: "Book the table for four." }];
    writes.length = 0;
    adrift.markDirty("conversations"); await adrift.save();
    assert.deepEqual(writes, ["conversation_threads (new)"]);
    assert.equal(adrift.activeThreadId, "t-new");
    adrift.conversations.push({ role: "assistant", content: "Booked." });
    writes.length = 0;
    adrift.markDirty("conversations"); await adrift.save();
    assert.deepEqual(writes, ["conversation_threads"]);
    const src = read("user-store.js");
    assert.equal((src.match(/store\._savedSig = conversationSig\(store\.conversations\);/g) || []).length, 2, "a loaded thread is known as it was loaded");
  } finally {
    if (before.db) require.cache[dbPath] = before.db; else delete require.cache[dbPath];
    if (before.us) require.cache[usPath] = before.us; else delete require.cache[usPath];
  }
});

// 2026-12-06: a background pass saved a deleted account's store; the
// database refused each table, as it should (migrations/106), and the log
// read as three failures. Refused for an account that is gone is said once,
// as what it is; any other failure is still an error.
test("a store saved after its account was deleted says so once, and other failures still show", async () => {
  const gone = (table) => ({ error: { message: `insert or update on table "${table}" violates foreign key constraint "${table}_user_id_account"` } });
  const fakeDb = { from: (table) => ({ upsert: async () => (table === "pulse_config" ? { error: { message: "database unavailable" } } : gone(table)),
    update: () => ({ eq: async () => gone(table) }), insert: () => ({ select: () => ({ single: async () => gone(table) }) }) }) };
  const dbPath = require.resolve("../lib/db"), usPath = require.resolve("../user-store");
  const before = { db: require.cache[dbPath], us: require.cache[usPath] };
  require.cache[dbPath] = { id: dbPath, loaded: true, exports: { supabase: fakeDb } };
  delete require.cache[usPath];
  const logged = [], errors = [], log = console.log, error = console.error;
  console.log = (...a) => logged.push(a.join(" ")); console.error = (...a) => errors.push(a.join(" "));
  try {
    const { UserStore } = require("../user-store");
    const store = new UserStore("u-gone");
    store.conversations = [{ role: "user", content: "Is the dinner still on?" }];
    store.facts = { home: "Leeds" };
    for (const part of ["conversations", "facts", "pulse"]) store.markDirty(part);
    await store.save();
  } finally {
    console.log = log; console.error = error;
    if (before.db) require.cache[dbPath] = before.db; else delete require.cache[dbPath];
    if (before.us) require.cache[usPath] = before.us; else delete require.cache[usPath];
  }
  const said = logged.filter((l) => l.startsWith("[UserStore]"));
  assert.equal(said.length, 1);
  assert.match(said[0], /^\[UserStore\] u-gone was deleted; \d+ of its last changes not saved$/);
  assert.deepEqual(errors.filter((e) => /violates foreign key/.test(e)), [], "not as failures");
  assert.deepEqual(errors, ["UserStore save error: database unavailable"], "anything else is still an error");
});

test("work still running when an account is deleted says so once, never as a raw error", () => {
  const { accountGone } = require("../lib/account-gone");
  assert.ok(accountGone(new Error('coverage not saved: insert or update on table "mail_coverage" violates foreign key constraint "mail_coverage_user_id_account"')));
  assert.ok(!accountGone(new Error("database unavailable")));
  assert.ok(!accountGone(null));
  const read = (f) => require("fs").readFileSync(require("path").join(__dirname, "..", f), "utf8");
  assert.match(read("lib/services/mail-history.js"), /if \(require\("\.\.\/account-gone"\)\.accountGone\(e\)\) \{ console\.log\(`\[mail-history\] \$\{userId\} was deleted; stopped`\); break; \}/);
  assert.match(read("lib/services/wa-digest.js"), /if \(indexed > 0 && !gone\) console\.log/, "no count of what was written after the pass ended for a deleted account");
});

test("the check reads what the message rests on, the lookups and the cited emails in full included", () => {
  // A Pulse message took an address and an order number from its lookups,
  // which came last; cut as one string, the check never saw them.
  const filler = (k) => `Earlier mail, nothing to do with it (${k}). `.repeat(300);
  const parts = ["- Kettle Help replied to Robin's refund request", "[1] EMAIL from Kettle Help: Re: your order", "THE CITED EMAILS IN FULL:\nFrom Sam at Kettle Help: please send your unused item back.",
    filler("a"), filler("b"), JSON.stringify({ results: [{ snippet: filler("c") + " Returns go to Unit 4, Fixture Park, Leeds LS9 0ZZ for order #77120." }] }), filler("d")];
  const message = "Kettle Help wants the kettle back at Unit 4, Fixture Park, Leeds LS9 0ZZ; ask for the £45.00 refund on order #77120.";
  const ev = gate.evidenceFor(message, parts);
  assert.ok(ev.length <= gate.EVIDENCE_CHARS, `fits: ${ev.length}`);
  assert.match(ev, /^WHERE THE MESSAGE'S NAMES AND FIGURES APPEAR: .*Unit 4, Fixture Park, Leeds LS9 0ZZ for order #77120/);
  for (const p of parts.slice(0, 3)) assert.ok(ev.includes(p), "every short part whole: " + p.slice(0, 30));
  for (const k of ["(a)", "(b)", "(d)"]) assert.ok(ev.includes(k), "every long part has its share: " + k);
  assert.deepEqual(gate.specifics("Kettle Help's address is Fixture Park. Sam wrote on 26 Nov about order #77120 to help@fixturekettles.example."),
    ["help@fixturekettles.example", "26", "77120", "kettle", "help's", "fixture", "park", "sam", "nov"], "names wherever they stand, not the words a sentence starts with");
  assert.deepEqual(gate.specifics("The draft is ready. Your refund is due. Thanks"), [], "common opening words are not names");
  const short = gate.evidenceFor("Nothing specific here.", ["one", "two"]);
  assert.equal(short, "one\n\ntwo", "what fits goes whole, with nothing added");
  const pulse = read("lib/pulse.js");
  assert.match(pulse, /const evidence = gate\.evidenceFor\(text, \[citedItems\.join\("\\n"\), mailText, sinceLook, chatText, \.\.\.lookedUp, about, projectText, actedLines\.join\("\\n"\), recalled \|\| ""\]\);/);
  // Only what the sources say. Given the noticed points as evidence, a guess
  // at what a mum's "You could ask Kate?" was about passed because the guess
  // itself was in the evidence; what Closedhand said lately goes to the check
  // as the recent conversation, marked as its own words.
  assert.doesNotMatch(pulse, /evidenceFor\(text, \[[^\]]*(flaggedText|knownLines)/, "never Closedhand's own reading as evidence");
  assert.match(pulse, /const knownLines = \[\n\s*\.\.\.recent\.map[^\n]*\n\s*\.\.\.actedLines,\n\s*\];/, "what it did and the reminders set are evidence; its own words are not");
});

test("Pulse is Normal for someone who never chose, and every reader of the level agrees", () => {
  const { pulseLevel } = require("../lib/pulse-level");
  assert.equal(pulseLevel({}), "medium");
  assert.equal(pulseLevel(null), "medium");
  assert.equal(pulseLevel({ pulse_settings: { proactiveLevel: "off" } }), "off", "a choice of Off stays Off");
  const fs = require("fs"), path = require("path");
  for (const f of ["lib/pulse.js", "lib/engine.js", "lib/tools/handlers.js"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", f), "utf8");
    assert.doesNotMatch(src, /proactiveLevel \|\| "off"|pulse_level \|\| [^\n]*"off"/, f + " reads the level through lib/pulse-level.js");
  }
  const web = fs.readFileSync(path.join(__dirname, "..", "webapp", "server.js"), "utf8");
  assert.match(web, /const level = ps\.proactiveLevel \|\| "medium";/, "the dashboard shows the same default");
});


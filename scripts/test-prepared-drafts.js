// Reply drafts Closedhand makes on its own (lib/prepared-drafts.js): only
// for mail from a person when everything the reply needs is known, from the
// address the mail was sent to, in its thread, never sent, removed after 24
// hours if untouched unless kept, and kept for good once the person edits it.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };

// A stand-in database holding prepared_drafts and the synced mail.
const rows = [];
const mail = [];
let nextId = 0;
const field = (r, k) => (k.startsWith("data->>") ? (r.data || {})[k.slice(7)] : r[k]);
const table = (name) => {
  const list = name === "data_cache" ? mail : rows;
  const filters = [];
  let mode = "select", patch = null;
  const api = {
    select: () => api, order: () => api, limit: () => api,
    eq: (k, v) => { filters.push((r) => (k.startsWith("data->>") ? String(field(r, k)) === String(v) : field(r, k) === v)); return api; },
    lt: (k, v) => { filters.push((r) => String(field(r, k)) < String(v)); return api; },
    gt: (k, v) => { filters.push((r) => String(field(r, k)) > String(v)); return api; },
    insert: async (row) => { list.push({ id: "p" + nextId++, kept: false, created_at: new Date().toISOString(), ...row }); return { error: null }; },
    update: (p) => { mode = "update"; patch = p; return api; },
    delete: () => { mode = "delete"; return api; },
    then: (ok, bad) => {
      const hit = list.filter((r) => filters.every((f) => f(r)));
      if (mode === "update") hit.forEach((r) => Object.assign(r, patch));
      if (mode === "delete") for (const r of hit) list.splice(list.indexOf(r), 1);
      return Promise.resolve({ data: mode === "select" ? hit : null, error: null }).then(ok, bad);
    },
  };
  return api;
};
stub("../lib/db", { supabase: { from: table } });
const ctx = require("../lib/context");
const calls = [];
const versions = new Map();
let threadDraft = null;
stub("../lib/tools/handlers", {
  draftOnThread: async () => threadDraft,
  ownAddresses: async (tool) => (tool === "gmail_reply" ? ["sam@harbour.test", "orders@harbour.test"] : []),
  predraft: async (tool, input) => { calls.push(["predraft", tool, input]); versions.set("d1", "m1"); return { draftId: "d1", messageId: "m1" }; },
  dropPredraft: async (tool, account, id) => { calls.push(["drop", tool, account, id]); },
  draftVersion: async (tool, account, id) => versions.get(id) || null,
  describeDraft: async (tool, input) => ({ draft_id: input.draft_id, to: "Ravi Patel <ravi@lantern.test>, ops@lantern.test", subject: "Re: Table for four" }),
});
const sends = [];
const said = [];
stub("../lib/messaging", { sendToPlatform: async (...a) => { sends.push(a); } });
stub("../lib/conversation", { getConversation: () => ({ push: (m) => said.push(m) }) });
stub("../lib/storage", { syncAdapterBack: () => {} });
const pd = require("../lib/prepared-drafts");
const email = { source: "gmail", type: "email", external_id: "e1", data: { id: "g-msg-1", threadId: "t-1", account: "sam@harbour.test", to: "Orders <orders@harbour.test>, ravi@lantern.test", from: "Ravi <ravi@lantern.test>" } };

test("a draft goes from the address the mail was sent to, in its thread, and is recorded", async () => {
  ctx.activeUserId = "u1";
  const made = await pd.prepare("u1", email, "Hi Ravi, 19:30 works. See you at Hearth.");
  assert.deepEqual(made, { place: "your Gmail drafts", from: "orders@harbour.test" }, "the alias it was sent to, not the mailbox's main address");
  const [, tool, input] = calls.at(-1);
  assert.equal(tool, "gmail_reply");
  assert.deepEqual({ ...input }, { account: "sam@harbour.test", message_id: "g-msg-1", thread_id: "t-1", body: "Hi Ravi, 19:30 works. See you at Hearth.", from: "orders@harbour.test", from_alias: "orders@harbour.test" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].version, "m1");
  assert.equal(pd.draftLine(made), "I've put a reply in your Gmail drafts, from orders@harbour.test. I'll remove it in 24 hours unless you edit it or tell me to keep it.");
});

test("never a second draft on a thread, and nothing for a source without drafts", async () => {
  threadDraft = { draft_id: "theirs" };
  const before = calls.length;
  assert.equal(await pd.prepare("u1", email, "x"), null);
  threadDraft = null;
  assert.equal(await pd.prepare("u1", { ...email, source: "whatsapp", type: "message" }, "x"), null);
  assert.equal(calls.length, before);
  assert.equal(pd.toolFor("outlook_work"), "outlook_reply");
  assert.equal(pd.toolFor("imap"), "reply_to_mail");
});

test("after 24 hours: removed if untouched, left alone once edited, kept when asked", async () => {
  const old = new Date(Date.now() - 25 * 3600000).toISOString();
  rows.length = 0;
  rows.push({ id: "a", user_id: "u1", tool: "gmail_reply", account: "sam@harbour.test", draft_id: "d1", version: "m1", kept: false, created_at: old });
  rows.push({ id: "b", user_id: "u1", tool: "gmail_reply", account: "sam@harbour.test", draft_id: "d2", version: "m2", kept: false, created_at: old });
  rows.push({ id: "c", user_id: "u1", tool: "gmail_reply", account: "sam@harbour.test", draft_id: "d3", version: "m3", kept: true, created_at: old });
  rows.push({ id: "d", user_id: "u1", tool: "gmail_reply", account: "sam@harbour.test", draft_id: "d4", version: "m4", kept: false, created_at: new Date().toISOString() });
  versions.set("d1", "m1"); versions.set("d2", "m2-edited"); versions.set("d3", "m3"); versions.set("d4", "m4");
  calls.length = 0;
  assert.equal(await pd.sweep("u1"), 1);
  assert.deepEqual(calls, [["drop", "gmail_reply", "sam@harbour.test", "d1"]], "only the untouched one is removed");
  assert.deepEqual(rows.map((r) => r.id).sort(), ["c", "d"], "the edited one is theirs now; kept and recent stay");
});

test("keep it, or remove it now, from the chat", async () => {
  ctx.activeUserId = "u1";
  rows.length = 0;
  rows.push({ id: "x", user_id: "u1", tool: "outlook_reply", account: "sam@harbour.test", draft_id: "o1", version: "ck", kept: false, created_at: new Date().toISOString() });
  assert.deepEqual(await pd.act({ action: "keep" }), { kept: true, note: "It stays in their drafts until they send or delete it." });
  assert.equal(rows[0].kept, true);
  calls.length = 0;
  versions.set("o1", "ck-edited");
  assert.match((await pd.act({ action: "remove" })).error, /They changed this draft after Closedhand made it, so it is theirs/, "one they changed is deleted the usual way, which asks");
  assert.deepEqual(calls, []);
  versions.set("o1", "ck");
  assert.deepEqual(await pd.act({ action: "remove" }), { removed: true });
  assert.deepEqual(calls, [["drop", "outlook_reply", "sam@harbour.test", "o1"]]);
  assert.equal(rows.length, 0);
  assert.match((await pd.act({ action: "keep" })).error, /no draft Closedhand made/);
});

// A draft left in Drafts after the reply had gone another way: drafts the
// chat or a task makes are recorded too, and cleared away when never used.
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString();

test("a draft made in a chat is recorded as Closedhand left it, with the chat it was made in", async () => {
  rows.length = 0;
  ctx.activeUserId = "u1"; ctx.activePlatform = "telegram"; ctx.activeChatId = 4242;
  versions.set("g-d9", "m9");
  await pd.noteMade("u1", "gmail_create_draft", { thread_id: "t-9" }, { success: true, draft_id: "g-d9", thread_id: "t-9", account: "sam@harbour.test" });
  const { tool, account, draft_id, version, thread_id, origin, platform, chat_id } = rows[0];
  assert.deepEqual({ tool, account, draft_id, version, thread_id, origin, platform, chat_id },
    { tool: "gmail_reply", account: "sam@harbour.test", draft_id: "g-d9", version: "m9", thread_id: "t-9", origin: "chat", platform: "telegram", chat_id: "4242" });
  versions.set("g-d9", "m10");
  await pd.noteMade("u1", "gmail_draft_update", { draft_id: "g-d9" }, { success: true, draft_id: "g-d9", account: "sam@harbour.test" });
  assert.equal(rows[0].version, "m10", "Closedhand's own change keeps it as Closedhand left it");
  versions.set("i-7", "7"); versions.set("i-8", "8");
  await pd.noteMade("u1", "create_mail_draft", {}, { success: true, draft_id: "i-7" });
  await pd.noteMade("u1", "update_mail_draft", { draft_id: "i-7" }, { success: true, draft_id: "i-8" });
  assert.deepEqual([rows[1].tool, rows[1].draft_id, rows[1].version], ["reply_to_mail", "i-8", "8"], "a changed IMAP draft is saved under a new number");
  versions.set("theirs", "v1");
  await pd.noteMade("u1", "outlook_draft_update", { draft_id: "theirs" }, { success: true, draft_id: "theirs", account: "primary" });
  await pd.noteMade("u1", "outlook_create_draft", {}, { error: "Outlook said no" });
  assert.equal(rows.length, 2, "a draft it only changed is theirs, and a failed call made nothing");
  rows.push({ id: "pulse", user_id: "u1", tool: "gmail_reply", account: "sam@harbour.test", draft_id: "g-p1", version: "mp", kept: false, created_at: iso(Date.now()) });
  versions.set("g-p1", "mp2");
  await pd.noteMade("u1", "gmail_draft_update", { draft_id: "g-p1" }, { success: true, draft_id: "g-p1", account: "sam@harbour.test" });
  assert.equal(rows[2].version, "mp", "Pulse's own, changed at their ask, is theirs: its message said edited ones stay");
  ctx.activePlatform = null; ctx.activeChatId = null;
});

test("once a reply has gone on its thread, an untouched draft goes; mail in from them does not count", async () => {
  rows.length = 0; mail.length = 0; calls.length = 0;
  const now = Date.now(), made = iso(now - 3600000), after = iso(now - 60000), before = iso(now - 7200000);
  const row = (id, draft_id, tool, thread_id) => ({ id, user_id: "u1", tool, account: null, draft_id, version: "v-" + draft_id, thread_id, origin: "chat", kept: false, created_at: made });
  rows.push(row("a", "c1", "gmail_reply", "t-a"), row("b", "c2", "outlook_reply", null), row("c", "c3", "gmail_reply", "t-c"), row("d", "c4", "gmail_reply", "t-d"));
  rows.push({ ...row("e", "c5", "gmail_reply", "t-e"), origin: "pulse" });
  for (const d of ["c1", "c2", "c4", "c5"]) versions.set(d, "v-" + d);
  versions.set("c3", "v-c3-edited");
  const sent = (thread, at) => ({ user_id: "u1", type: "email", received_at: at, data: { threadId: thread, labels: ["SENT"] } });
  mail.push(sent("t-a", after), sent("t-c", after), sent("t-e", after), sent("t-d", before));
  mail.push({ user_id: "u1", type: "email", received_at: before, data: { threadId: "t-b", draft_id: "c2", is_draft: true, labels: ["DRAFT"] } }, sent("t-b", after));
  mail.push({ user_id: "u1", type: "email", received_at: after, data: { threadId: "t-d", labels: ["INBOX"] } });
  assert.equal(await pd.sweep("u1", now), 3);
  assert.deepEqual(calls, [["drop", "gmail_reply", null, "c1"], ["drop", "outlook_reply", null, "c2"], ["drop", "gmail_reply", null, "c5"]],
    "its thread found from the synced draft where the tool gave none, and Pulse's own too");
  assert.deepEqual(rows.map((r) => r.id), ["d"], "the edited one is theirs now, forgotten; one with only mail in, or a reply before it, waits");
});

test("a draft untouched for a week: they are told first, it goes a day later, and keep it keeps it", async () => {
  rows.length = 0; mail.length = 0; calls.length = 0; sends.length = 0; said.length = 0;
  ctx.activeUserStore = { save: async () => {} };
  const now = Date.now();
  const row = (id, draft_id, age, more = {}) => ({ id, user_id: "u1", tool: "gmail_reply", account: "sam@harbour.test", draft_id, version: "v-" + draft_id, thread_id: "t-" + id, origin: "chat", platform: "telegram", chat_id: "4242", kept: false, created_at: iso(now - age), ...more });
  rows.push(row("w1", "k1", 7 * DAY + 60000), row("w2", "k2", 6 * DAY), row("w3", "k3", 9 * DAY, { kept: true }), row("w4", "k4", 2 * 3600000, { origin: "pulse" }));
  for (const d of ["k1", "k2", "k3", "k4"]) versions.set(d, "v-" + d);
  const line = "Your draft to Ravi Patel, “Re: Table for four”, has sat untouched for a week. I'll delete it tomorrow unless you say keep it.";

  assert.equal(await pd.sweep("u1", now), 0, "nothing goes without saying so first");
  assert.deepEqual(calls, []);
  assert.deepEqual(sends, [["telegram", "4242", line]], "said in the chat it was made in");
  assert.equal(said[0].content, line, "and kept in the conversation, so keep it has something to answer");
  assert.match(said[0].about[0].text, /draft_id k1/);
  assert.ok(rows.find((r) => r.id === "w1").warned_at);

  assert.equal(await pd.sweep("u1", now + 3600000), 0);
  assert.equal(sends.length, 1, "told once");

  assert.equal(await pd.sweep("u1", now + DAY + 60000), 2, "a day after saying so, it goes, as Pulse's own goes at 24 hours");
  assert.deepEqual(calls, [["drop", "gmail_reply", "sam@harbour.test", "k1"], ["drop", "gmail_reply", "sam@harbour.test", "k4"]]);
  assert.equal(sends.length, 2, "the next one to reach a week is told about in turn");

  rows.push(row("w5", "k5", 0));
  ctx.activeUserId = "u1";
  assert.equal((await pd.act({ action: "keep" })).kept, true);
  assert.equal(rows.find((r) => r.id === "w2").kept, true, "keep it answers the draft they were told about, not the newest");
  assert.equal(await pd.sweep("u1", now + 3 * DAY), 0);
  assert.deepEqual(rows.map((r) => r.id).sort(), ["w2", "w3", "w5"]);
});

test("a draft made in the dashboard is told about in its chat history", async () => {
  rows.length = 0; sends.length = 0; said.length = 0; calls.length = 0;
  ctx.activeUserStore = { save: async () => {} };
  rows.push({ id: "z", user_id: "u1", tool: "outlook_reply", account: null, draft_id: "o9", version: "v-o9", thread_id: "t-z", origin: "chat", platform: null, chat_id: null, kept: false, created_at: iso(Date.now() - 8 * DAY) });
  versions.set("o9", "v-o9");
  assert.equal(await pd.sweep("u1"), 0);
  assert.deepEqual(sends, []);
  assert.equal(said.length, 1);
  assert.ok(rows[0].warned_at);
});

test("every draft the tools make is noted, and the store keeps where it was made", () => {
  assert.match(read("lib/tools/handlers.js"), /\^\(gmail_create_draft\|outlook_create_draft\|create_mail_draft\|gmail_draft_update\|outlook_draft_update\|update_mail_draft\)\$\/\.test\(toolName\)\) \{\n\s*require\("\.\.\/prepared-drafts"\)\.noteMade\(/);
  const sql = read("migrations/100_prepared_drafts_chat.sql");
  for (const col of ["origin text NOT NULL DEFAULT 'pulse'", "warned_at timestamptz", "platform text", "chat_id text"]) assert.ok(sql.includes(`ADD COLUMN IF NOT EXISTS ${col}`), col);
});

test("an untracked draft is taken away again: it could never be removed as promised", async () => {
  const failing = () => ({ ...table(), insert: async () => ({ error: { message: "db down" } }) });
  require.cache[require.resolve("../lib/db")].exports.supabase = { from: failing };
  delete require.cache[require.resolve("../lib/prepared-drafts")];
  const fresh = require("../lib/prepared-drafts");
  calls.length = 0;
  assert.equal(await fresh.prepare("u1", email, "Hi Ravi"), null);
  assert.deepEqual(calls.map((c) => c[0]), ["predraft", "drop"]);
  require.cache[require.resolve("../lib/db")].exports.supabase = { from: table };
});

test("the reply is checked on its own terms, failing closed", async () => {
  const gate = require("../lib/nudge-gate");
  const seen = [];
  const judge = (answer) => () => ({ model: "m", client: { messages: { create: async (req) => { seen.push(req); if (answer instanceof Error) throw answer; return { content: [{ type: "text", text: answer }] }; } } } });
  const store = { location: { timezone: "Asia/Tokyo" }, profile: { settings: {} } };
  assert.deepEqual(await gate.checkReply({ userId: "u1", store, reply: "Yes, Saturday works.", original: "Can you do Saturday?", evidence: "x", modelFor: judge('{"draft": true}') }), { draft: true, problems: [] });
  assert.match(seen[0].system, /it commits the user to anything \(a yes, a no, a date, a payment, an action, an opinion\) the evidence does not show they have decided/);
  assert.equal((await gate.checkReply({ userId: "u1", store, reply: "Yes.", original: "?", evidence: "", modelFor: judge("fine") })).draft, false);
  assert.equal((await gate.checkReply({ userId: "u1", store, reply: "Yes.", original: "?", evidence: "", modelFor: judge(new Error("down")) })).draft, false);
});

test("Pulse makes a draft only for mail from a person, after both checks, and says so in code", () => {
  const pulse = read("lib/pulse.js");
  assert.match(pulse, /if \(!body \|\| !cited\.has\(k\) \|\| !row \|\| row\.type !== "email"\) return null;/);
  assert.match(pulse, /if \(JUNK_SENDER\.test\(row\.data\?\.from \|\| ""\) \|\| fromMailingList\(\{ labels, body: original \}\)\) return null;/, "never a list or an automatic sender");
  assert.match(pulse, /const ok = await gate\.checkReply\(\{ userId, store, reply: body, original, evidence \}\);/);
  const passed = pulse.indexOf("if (!verdictToSend.send) {"), drafted = pulse.indexOf("const draft = reply ? await makeDraft(reply, evidence) : null;");
  assert.ok(passed > 0 && drafted > passed, "the draft is made only once the message itself passed");
  assert.match(pulse, /if \(draft && !draft\.refused\) text \+= "\\n\\n" \+ require\("\.\/prepared-drafts"\)\.draftLine\(draft\);/);
  assert.match(pulse, /When the answer needs something the items do not say \(their decision, an address, a date\), write no reply: ask in the message whether they want a draft and what it should say\./);
  assert.match(read("index.js"), /require\("\.\/lib\/prepared-drafts"\)\.start\(\);/);
  assert.match(read("migrations/072_prepared_drafts.sql"), /user_id    uuid NOT NULL REFERENCES profiles\(id\) ON DELETE CASCADE/);
  const defs = read("lib/tools/definitions.js");
  assert.match(defs, /name: "prepared_draft",\n\s*core: true,/, "offered in every chat: \"keep it\" may not mention mail");
  assert.match(read("lib/tools/handlers.js"), /case "prepared_draft":\n\s*return require\("\.\.\/prepared-drafts"\)\.act\(toolInput \|\| \{\}\);/);
});

// /clear in any chat asks first, and only a yes clears: it starts a fresh
// conversation, the chats emptied and Memory left as it was, so what was said
// can still be recalled. It used to delete what the dashboard's Clear
// conversation history deletes, Context Notes included (2026-12-09); deleting
// for good is now the dashboard's alone (clear-conversations.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

// Tables that do what the queries say, for the few query shapes the wipe uses.
function tables(data) {
  const field = (row, col) => col.includes("->>") ? row[col.split("->>")[0]]?.[col.split("->>")[1]] : row[col];
  return {
    data,
    from(name) {
      const where = [];
      let op = "select", patch = null, one = false, row = null;
      const q = {
        select: () => q,
        delete: () => ((op = "delete"), q),
        update: (p) => ((op = "update"), (patch = p), q),
        insert: (r) => ((op = "insert"), (row = { id: `new-${name}-${(data[name] || []).length}`, ...r }), q),
        upsert: (r) => ((op = "upsert"), (row = r), q),
        single: () => ((one = true), q),
        eq: (c, v) => (where.push((r) => field(r, c) === v), q),
        in: (c, vs) => (where.push((r) => vs.includes(field(r, c))), q),
        maybeSingle: () => ((one = true), q),
        then(res, rej) {
          if (op === "insert" || op === "upsert") { data[name] = [...(data[name] || []), ...[].concat(row)]; return Promise.resolve({ data: row, error: null }).then(res, rej); }
          const rows = data[name] || [];
          const hit = rows.filter((r) => where.every((w) => w(r)));
          if (op === "delete") data[name] = rows.filter((r) => !hit.includes(r));
          if (op === "update") hit.forEach((r) => Object.assign(r, patch));
          return Promise.resolve({ data: one ? hit[0] || null : hit, count: hit.length, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

test("clearing takes conversations and their Context Notes, everywhere, and leaves Pinned Facts, schedules and connections", async () => {
  const db = tables({
    assistant_email_accounts: [{ user_id: "u1", address: "pip@closedhand.ai" }],
    assistant_email_threads: [{ user_id: "u1" }],
    conversation_threads: [{ user_id: "u1" }, { user_id: "u2" }],
    web_messages: [{ user_id: "u1" }],
    data_cache: [{ user_id: "u1", source: "conversation" }, { user_id: "u1", source: "assistant_email" }, { user_id: "u1", source: "gmail" }],
    data_vectors: [
      { user_id: "u1", service: "memory", item_type: "conversation_summary" },
      { user_id: "u1", service: "memory", item_type: "fact" },
      { user_id: "u1", service: "email", source_metadata: { source: "assistant_email" } },
      { user_id: "u1", service: "email", source_metadata: { source: "gmail" } },
    ],
    facts: [{ user_id: "u1", key: "partner" }],
    schedules: [{ user_id: "u1" }],
    connections: [{ user_id: "u1", service: "google" }],
  });
  const relayed = [];
  const { clearConversations } = require("../lib/clear-conversations");
  await clearConversations(db, "u1", async (account, ...call) => relayed.push([account.address, ...call]));
  const d = db.data;
  assert.deepEqual(relayed, [["pip@closedhand.ai", "clear", "POST", { remove: false, resume: true }]], "the email relay's copy too");
  assert.equal(d.assistant_email_threads.length, 0);
  assert.deepEqual(d.conversation_threads, [{ user_id: "u2" }], "only this person's");
  assert.equal(d.web_messages.length, 0);
  assert.deepEqual(d.data_cache.map((r) => r.source), ["gmail"]);
  assert.deepEqual(d.data_vectors.map((r) => r.item_type || r.source_metadata.source), ["fact", "gmail"], "Context Notes go, Pinned Facts stay");
  assert.equal(d.facts.length + d.schedules.length + d.connections.length, 3);
});

test("/clear empties the chats and keeps what was said, with Memory as it was; Closedhand's email conversations stay", async () => {
  const turn = (role, content, ts) => ({ role, content, ts });
  const db = tables({
    assistant_email_threads: [{ user_id: "u1", conversation_id: "e1" }],
    conversation_threads: [
      { user_id: "u1", id: "t1", messages: [turn("user", "saved behind the live one", "2026-03-01T09:00:00Z")] },
      { user_id: "u1", id: "p1", project_id: "x", messages: [turn("user", "Which quote for the loft?", "2026-03-01T09:00:00Z"), turn("assistant", "Tolland Builds, at £4,200.", "2026-03-01T09:00:05Z"), turn("user", "Book them.", "2026-03-01T09:01:00Z")] },
      { user_id: "u1", id: "e1", messages: [turn("user", "an email conversation", "2026-03-01T09:00:00Z")] },
      { user_id: "u2", id: "t9", messages: [] },
    ],
    web_messages: [{ user_id: "u1" }, { user_id: "u2" }],
    data_cache: [],
    data_vectors: [{ user_id: "u1", service: "memory", item_type: "conversation_summary", external_id: "old" }, { user_id: "u1", service: "memory", item_type: "fact", external_id: "f" }],
  });
  const filed = [];
  const lib = (rel) => require.resolve(path.join(root, rel));
  const stands = {
    [lib("user-store.js")]: { supabase: db },
    [lib("lib/services/usi.js")]: { indexItems: async (userId, service, type, items) => { filed.push(...items.map((i) => i.external_id)); return { indexed: items.length }; }, embedDocument: async () => [0.1] },
    [lib("lib/llm.js")]: { getInternalClient: () => ({ model: "m", client: { messages: { create: async () => ({ content: [{ type: "text", text: "Title: Loft quotes\n\nYou chose Tolland Builds." }] }) } } }) },
  };
  const before = {};
  for (const [file, exports] of Object.entries(stands)) { before[file] = require.cache[file]; require.cache[file] = { id: file, filename: file, loaded: true, exports }; }
  const conv = lib("lib/conversation.js");
  before[conv] = require.cache[conv];
  delete require.cache[conv];
  try {
    const ctx = require("../lib/context");
    ctx.store = ctx.store || {};
    ctx.store.conversations = { u1: [
      { role: "user", content: "[note of what came earlier]", earlier: true }, { role: "assistant", content: "Noted.", earlier: true },
      turn("user", "Is the van insured?", "2026-03-02T10:00:00Z"), turn("assistant", "Yes, until June.", "2026-03-02T10:00:04Z"),
      turn("user", "And the MOT?", "2026-03-02T10:01:00Z"), turn("assistant", "Due on 4 May.", "2026-03-02T10:01:03Z"),
    ] };
    ctx.activeThreadId = "t1";
    const taskAsks = { isAgent: true, taskId: "k1", toolName: "gmail_send" };
    ctx.openQuestions = { u1: [{ toolName: "gmail_send" }, taskAsks] };
    await require(conv).clearHistory("u1");
    const d = db.data;
    const fresh = d.conversation_threads.find((t) => String(t.id).startsWith("new-"));
    assert.deepEqual(d.conversation_threads.map((t) => t.id).sort(), ["e1", fresh?.id, "t9"].sort(), "the chats go, the email conversation and someone else's stay, and a fresh one starts");
    assert.equal(ctx.activeThreadId, fresh.id);
    assert.deepEqual(ctx.store.conversations.u1, [], "nothing of it left in the context window");
    assert.deepEqual(ctx.openQuestions.u1, [taskAsks], "the chat's own card goes with the chat; a task's question still waits");
    assert.deepEqual(d.web_messages, [{ user_id: "u2" }], "the web chat empties");
    assert.deepEqual(d.data_cache.map((r) => [r.data.chat, r.data.text]), [
      ["t1", "Is the van insured?"], ["t1", "Yes, until June."], ["t1", "And the MOT?"], ["t1", "Due on 4 May."],
      ["p1", "Which quote for the loft?"], ["p1", "Tolland Builds, at £4,200."], ["p1", "Book them."],
    ], "what was said is kept word for word, the open conversation read where it lives, its note of what came earlier left out");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(filed.length, 3, "each exchange filed for recall");
    const notes = d.data_vectors.filter((v) => v.item_type === "conversation_summary");
    assert.equal(notes.length, 3, "the Context Note there was stays, and each chat cleared gets its own");
    assert.ok(d.data_vectors.some((v) => v.item_type === "fact"), "Pinned Facts stay");
  } finally {
    for (const [file, entry] of Object.entries(before)) { if (entry) require.cache[file] = entry; else delete require.cache[file]; }
  }
});

test("only the dashboard deletes conversations for good, and /clear never does", () => {
  assert.equal(read("lib/clear-conversations.js"), read("webapp/clear-conversations.js"));
  assert.match(read("webapp/server.js"), /app\.post\("\/api\/account\/clear-conversations"[\s\S]{0,400}clearConversations\(supabase, userId, require\("\.\/assistant-email-settings"\)\.call\)/);
  assert.doesNotMatch(read("lib/conversation.js"), /clearConversations/);
  assert.doesNotMatch(read("webapp/server.js"), /\/api\/chat\/clear/, "the web chat's own lesser clear is gone");
});

function command() {
  const calls = { cleared: [], sent: [], saved: 0 };
  const stand = (rel, exports) => { const file = require.resolve(path.join(root, "lib", rel)); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
  stand("conversation.js", { clearHistory: async (userId) => { calls.cleared.push(userId); } });
  stand("storage.js", { saveStore: () => { calls.saved++; } });
  stand("web-chat-ws.js", { sendToUser: (userId, msg) => calls.sent.push([userId, msg]) });
  const file = require.resolve(path.join(root, "lib/clear-command.js"));
  delete require.cache[file];
  return { clear: require(file), calls };
}

test("/clear asks first, saying what stays, and a yes clears", async () => {
  const { clear, calls } = command();
  assert.equal(clear.isClear("/clear"), true);
  assert.equal(clear.isClear(" /CLEAR "), true);
  assert.equal(clear.isClear("/clear the table for me"), false);
  const asked = clear.ask("u1");
  assert.equal(asked, `**Start a fresh conversation**\nThis empties our chat so we start afresh. Pinned Facts and Context Notes stay, and I can still recall what was said. To delete conversations for good, use Your data in My Account.\n\nReply "yes" to clear it, or "no" to keep it.`);
  assert.match(read("webapp/views/dashboard.html"), /<h2>Your data<\/h2>[\s\S]{0,400}Clear conversation history/, "where it sends them for deleting");
  assert.deepEqual(calls.cleared, [], "nothing cleared by asking");
  assert.equal(clear.answersClearQuestion("u1", "yes"), true);
  assert.equal(await clear.handleClearReply("u1", "Yes!"), "Cleared, so we're starting afresh. Pinned Facts and Context Notes stayed.");
  assert.deepEqual(calls.cleared, ["u1"]);
  assert.equal(calls.saved, 1);
  assert.deepEqual(calls.sent, [["u1", { type: "cleared" }]], "an open web chat empties");
  assert.equal(clear.handleClearReply("u1", "yes"), null, "one yes, one clear");
});

test("a no, anything else or a late yes clears nothing", async () => {
  const { clear, calls } = command();
  clear.ask("u1");
  assert.equal(await clear.handleClearReply("u1", "no"), "Not cleared.");
  clear.ask("u1");
  assert.equal(clear.handleClearReply("u1", "what's on tomorrow?"), null, "they moved on");
  assert.equal(clear.handleClearReply("u1", "yes"), null, "so a later yes is not this one");
  clear.ask("u1");
  clear._waiting.set("u1", Date.now() - 16 * 60 * 1000);
  assert.equal(clear.answersClearQuestion("u1", "yes"), false);
  assert.equal(clear.handleClearReply("u1", "yes"), null);
  assert.deepEqual(calls.cleared, []);
});

test("/clear is decided in one place for every chat, before the model, and no chat app clears on its own", () => {
  const engine = read("lib/engine.js");
  const at = (s) => engine.indexOf(s);
  assert.ok(at("clearCommand.isClear(userMessage)") > 0 && at("clearCommand.handleClearReply(userId, userMessage)") > 0);
  assert.ok(at("clearCommand.handleClearReply(userId, userMessage)") < at("if (ctx.foldedIn)"), "a yes taken into a running reply is still read as the answer");
  assert.ok(at("clearCommand.handleClearReply(userId, userMessage)") < at("if (isBugReport(userMessage))"), "/bug after /clear drops the clear question, so a yes to the report can't clear later");
  assert.ok(at("clearCommand.isClear(userMessage)") > at("handleBugSendReply(userId, userMessage)"), "/clear after /bug drops the bug question");
  for (const f of fs.readdirSync(path.join(root, "lib/platforms"))) {
    const src = read("lib/platforms/" + f);
    assert.doesNotMatch(src, /"\/clear"/, f);
    assert.doesNotMatch(src, /=== "\/[a-z]|startsWith\("\/[a-z]/, f + ": no commands of its own, so every chat app answers the same (Telegram's /start only begins introductions)");
    assert.doesNotMatch(src, /clearAllThreads/, f);
    assert.doesNotMatch(src, /services\.push\("Gmail, Calendar, Drive"\)/, f + ": 'start' no longer answers with an old list of connections");
  }
  const web = read("webapp/views/index.html");
  assert.doesNotMatch(web, /text === '\/clear'/, "the web chat sends /clear like any message");
  assert.match(web, /msg\.type === 'cleared'/);
});

test("a yes to the question waits its turn rather than joining a reply already running", () => {
  const { clear } = command();
  const ctx = require("../lib/context");
  const fold = require("../lib/fold-in");
  clear.ask("u9");
  const real = require.resolve(path.join(root, "lib/clear-command.js"));
  assert.equal(require.cache[real].exports, clear);
  assert.equal(fold.arrive("u9", { text: "yes", platform: "telegram", chatId: 1 }), null);
});

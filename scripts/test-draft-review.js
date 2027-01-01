// A mail draft's review page (lib/draft-review.js, webapp/draft-page.js): the
// chat names who a draft goes to and links a page that reads it live from the
// mailbox and keeps nothing of it. Send on the page sends it once and tells
// the chat; "send" in the chat after the link sends it in one step while the
// draft is unchanged.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };

// A stand-in database holding draft_reviews.
const rows = [];
function table() {
  const filters = [];
  let op = null, patch = null, returning = false, limit = Infinity;
  const matches = () => rows.filter((r) => filters.every((f) => f(r)));
  const api = {
    select: () => { if (op) returning = true; return api; },
    eq: (k, v) => { filters.push((r) => r[k] === v); return api; },
    in: (k, list) => { filters.push((r) => list.includes(r[k])); return api; },
    lt: (k, v) => { filters.push((r) => r[k] < v); return api; },
    is: (k, v) => { filters.push((r) => (r[k] ?? null) === v); return api; },
    limit: (n) => { limit = n; return api; },
    insert: (row) => { op = "insert"; patch = row; return api; },
    update: (p) => { op = "update"; patch = p; return api; },
    delete: () => { op = "delete"; return api; },
    then: (ok, bad) => Promise.resolve().then(() => {
      if (op === "insert") { rows.push({ created_at: new Date().toISOString(), sent_at: null, ...patch }); return { data: null, error: null }; }
      if (op === "update") { const hit = matches(); hit.forEach((r) => Object.assign(r, patch)); return { data: returning ? hit.map((r) => ({ id: r.id })) : null, error: null }; }
      if (op === "delete") { const hit = new Set(matches()); for (let i = rows.length - 1; i >= 0; i--) if (hit.has(rows[i])) rows.splice(i, 1); return { data: null, error: null }; }
      return { data: matches().slice(0, limit), error: null };
    }).then(ok, bad),
  };
  return api;
}
stub("../lib/db", { supabase: { from: () => table() } });

// The mailbox, as describeDraft reads it now.
const mailbox = new Map();
const sent = [];
let refuse = null;
stub("../lib/tools/handlers", {
  describeDraft: async (tool, input) => {
    const d = mailbox.get(input.draft_id);
    if (!d) throw new Error("it is no longer in Drafts");
    return { ...d, draft_id: input.draft_id };
  },
  handleInternalTool: async (tool, input) => {
    if (refuse) return { error: refuse };
    sent.push([tool, input.draft_id, input.account]);
    mailbox.delete(input.draft_id);
    return { success: true, sent: true };
  },
});
let base = "https://robin.closedhand.example";
stub("../lib/config", { dashboardBase: async () => base });
const told = [];
stub("../lib/messaging", { sendToPlatform: async (platform, chatId, text) => { told.push([platform, chatId, text]); } });
stub("../lib/user-mutex", { acquireUserMutex: async (u, fn) => fn() });
const kept = [];
stub("../user-store", { UserStore: { load: async () => ({ conversations: kept, markDirty() {}, async save() {} }) } });
// What counts as a yes, as the chat reads it (lib/confirmation.js loads packages Checks does not install).
// Read under a WhatsApp reply's quote, as the real one is.
stub("../lib/confirmation", { confirmationAnswer: (t) => (/^(yes|send|ok)\b/i.test(String(t).replace(/^\s*\[replying to[^"\]]*"[\s\S]*?"\]\s*/i, "").trim()) ? "yes" : null) });

const review = require("../lib/draft-review");
const page = require("../webapp/draft-page");

const draft = {
  from: "Robin Hale <robin@sampleloaf.example>",
  to: "Kettle Help <help@fixturekettles.example>",
  cc: "Ana Ruiz <ana@sampleloaf.example>",
  subject: "Re: Your order has been dispatched",
  body: "Hi Sam,\n\nThe kettle leaked on first use, so I'd like a full refund of £45.00 (order #77120).\n\nThanks,\nRobin\n\nOn Mon, 30 Nov 2026 at 09:12, Kettle Help <help@fixturekettles.example> wrote:\n> Your order is on its way.",
  files: ["receipt.pdf"],
  account: "robin@sampleloaf.example",
};
const reset = () => { rows.length = 0; sent.length = 0; told.length = 0; kept.length = 0; refuse = null; base = "https://robin.closedhand.example"; mailbox.clear(); mailbox.set("r-1", { ...draft }); };

test("each draft tool belongs to its mailbox", () => {
  for (const t of ["gmail_create_draft", "gmail_draft_update", "gmail_reply"]) assert.equal(review.kindOf(t), "gmail");
  for (const t of ["outlook_create_draft", "outlook_draft_update", "outlook_reply"]) assert.equal(review.kindOf(t), "outlook");
  for (const t of ["create_mail_draft", "update_mail_draft", "reply_to_mail"]) assert.equal(review.kindOf(t), "imap");
  assert.equal(review.kindOf("search_cache"), null);
});

test("the fingerprint is the draft's people, subject, wording and files, not how they are spaced", () => {
  const fp = review.fingerprint(draft);
  assert.equal(review.fingerprint({ ...draft, to: "  kettle help <HELP@fixturekettles.example> " }), fp);
  assert.equal(review.fingerprint({ ...draft, body: draft.body.replace(/\n/g, "\r\n") }), fp);
  for (const change of [{ body: draft.body.replace("£45.00", "£54.00") }, { cc: "" }, { to: "help@other.example" }, { from: "robin@other.example" }, { subject: "Refund" }, { files: [] }]) {
    assert.notEqual(review.fingerprint({ ...draft, ...change }), fp, JSON.stringify(change));
  }
});

test("a shared link records where the draft is and nothing of the email", async () => {
  reset();
  const web = await review.share("u1", { kind: "gmail", account: "robin@sampleloaf.example", draftId: "r-1", platform: "web", chatId: "c1" });
  assert.match(web.url, /^\/draft\/[0-9a-f-]{36}$/, "the web chat links the path");
  assert.deepEqual(Object.keys(rows[0]).sort(), ["account", "chat_id", "created_at", "draft_id", "id", "kind", "platform", "seen", "sent_at", "user_id"]);
  assert.ok(!JSON.stringify(rows[0]).includes("kettle") && !JSON.stringify(rows[0]).includes("fixturekettles"), "no wording or address is kept");
  const app = await review.share("u1", { kind: "gmail", draftId: "r-1", platform: "whatsapp", chatId: "447700900123" });
  assert.equal(app.url, `https://robin.closedhand.example/draft/${app.id}`, "a chat app gets the personal URL");
  const both = await review.share("u1", { kind: "gmail", draftId: "r-1", platform: "web", chatId: "c1", absolute: true });
  assert.match(both.url, /^https:\/\//, "a message going to several apps gets a link every app opens");
  base = null;
  assert.equal(await review.share("u1", { kind: "gmail", draftId: "r-1", platform: "telegram", chatId: "9" }), null, "no personal URL: no link a phone could open");
  assert.equal(await review.share("u1", { kind: "gmail", draftId: "gone", platform: "web", chatId: "c1" }), null, "a draft that cannot be read gets no link");
  assert.equal(rows.length, 3);
});

test("links older than two days go as new ones are made", async () => {
  reset();
  rows.push({ id: "old", user_id: "u1", created_at: new Date(Date.now() - 3 * 86400000).toISOString() }, { id: "theirs", user_id: "u2", created_at: new Date(Date.now() - 3 * 86400000).toISOString() });
  await review.share("u1", { kind: "gmail", draftId: "r-1", platform: "web", chatId: "c1" });
  assert.deepEqual(rows.map((r) => r.id).filter((id) => id === "old" || id === "theirs"), ["theirs"], "only this person's old links");
});

test("the reply is followed by who the draft goes to and from, its files and the link, as its own message", async () => {
  reset();
  const made = { tool: "gmail_create_draft", draftId: "r-1", account: "robin@sampleloaf.example", holds: { wording: "Hi Sam" } };
  const out = await review.withReview("I've drafted the refund request.", made, { userId: "u1", platform: "whatsapp", chatId: "447700900123" });
  const [reply, after] = out.split("\n\n[[next]]\n\n");
  assert.equal(reply, "I've drafted the refund request.");
  assert.equal(after, [
    "**Re: Your order has been dispatched**",
    "**To:** Kettle Help <help@fixturekettles.example>",
    "**Cc:** Ana Ruiz <ana@sampleloaf.example>",
    "**From:** Robin Hale <robin@sampleloaf.example>",
    "**Attaching:** receipt.pdf",
    "",
    "> Hi Sam,",
    ">",
    "> The kettle leaked on first use, so I'd like a full refund of £45.00 (order #77120).",
    ">",
    "> Thanks,",
    "> Robin",
    "",
    "React 👍 to send, or read it first:",
    `https://robin.closedhand.example/draft/${rows[0].id}`,
  ].join("\n"));
  assert.ok(!out.includes("Your order is on its way"), "the earlier email it answers stays on the page");
  const web = await review.withReview("Done.", made, { userId: "u1", platform: "web", chatId: "c1" });
  assert.match(web, /\[Review it here\]\(\/draft\/[0-9a-f-]{36}\), or say send\.$/);
});

// Copied from a card kept earlier in the conversation, a review link the LLM
// wrote itself is made up: the real card follows, and a copied link would
// open an older draft with Send on it.
test("a review link the reply made up is left out, and the real card follows", async () => {
  reset();
  const made = { tool: "gmail_create_draft", draftId: "r-1", account: "robin@sampleloaf.example", holds: { wording: "Hi Jo" } };
  const copied = "Draft saved, unsent, in robin@sampleloaf.example. To jo@sampleaccounts.example, subject \"November statement\".\n\n[[next]]\n\n*To:* jo@sampleaccounts.example\n*From:* Robin <robin@sampleloaf.example>\n\n[Review it here](/draft/…), or say send.\n\nI don't have a draft page link in the result this time - say send when you want it to go.";
  const out = await review.withReview(copied, made, { userId: "u1", platform: "web", chatId: "c1" });
  const parts = out.split("\n\n[[next]]\n\n");
  assert.equal(parts.length, 2, "the reply, then the real card");
  assert.equal(parts[0], "Draft saved, unsent, in robin@sampleloaf.example. To jo@sampleaccounts.example, subject \"November statement\".");
  assert.match(parts[1], /\[Review it here\]\(\/draft\/[0-9a-f-]{36}\), or say send\.$/);
  // An older draft's real link, copied in the reply's own first message: only its paragraph goes.
  const old = "Here it is.\n\n[Review it here](/draft/69d7caaf-1332-42d6-8d54-f80e07d76f04), or say send.";
  assert.equal(review.withoutMadeUpLinks(old), "Here it is.");
  assert.equal(review.withoutMadeUpLinks("Review it here, or say send:\nhttps://robin.closedhand.example/draft/69d7caaf-1332-42d6-8d54-f80e07d76f04\n\nAnything else?"), "Anything else?");
  // With no draft this turn, a copied card still goes, but the reply is never left empty.
  assert.equal(await review.withReview("Done.\n\n[[next]]\n\n[Review it here](/draft/...), or say send.", null, { userId: "u1", platform: "web" }), "Done.");
  assert.equal(review.withoutMadeUpLinks("[Review it here](/draft/...), or say send.\nSay the word."), "Say the word.");
  // Words that only look close stay.
  for (const fine of ["Want me to review it here before it goes?", "The draft is in Gmail.", "See example.com/draft/notes for the brief."]) assert.equal(review.withoutMadeUpLinks(fine), fine, fine);
});

test("with no page to link, the draft is shown whole as before", async () => {
  reset();
  base = null;
  const holds = { to: "Kettle Help <help@fixturekettles.example>", wording: "Hi Sam,\n\nA refund please.", files: [] };
  const out = await review.withReview("Drafted.", { tool: "gmail_create_draft", draftId: "r-1", holds }, { userId: "u1", platform: "telegram", chatId: "9" });
  assert.match(out, /\[\[next\]\]\n\n\*To:\* Kettle Help <help@fixturekettles\.example>\n\n> Hi Sam,\n>\n> A refund please\.$/);
  assert.equal(await review.withReview("Done.", null, { userId: "u1", platform: "web" }), "Done.");
});

const chat = (said, yes = "send") => [
  { role: "user", content: "Draft a refund request to the kettle people" },
  { role: "assistant", content: said },
  { role: "user", content: yes },
];

test("a plain send after the link is the one yes, while the draft is unchanged", async () => {
  reset();
  const made = { tool: "gmail_create_draft", draftId: "r-1", account: "robin@sampleloaf.example" };
  const said = await review.withReview("Drafted it.", made, { userId: "u1", platform: "whatsapp", chatId: "447700900123" });
  const live = { ...draft, draft_id: "r-1" };
  assert.equal(await review.approvedByLink("u1", chat(said), live), true);
  assert.equal(await review.approvedByLink("u1", chat(said, "ok send it"), live), true);
  assert.equal(await review.approvedByLink("u1", chat(said, "change the second line"), live), false, "not a yes");
  assert.equal(await review.approvedByLink("u2", chat(said), live), false, "someone else's link");
  assert.equal(await review.approvedByLink("u1", chat(said), { ...live, body: live.body.replace("£45.00", "£54.00") }), false, "changed since the link");
  assert.equal(await review.approvedByLink("u1", chat(said), { ...live, cc: `${live.cc}, Lee Park <lee@sampleloaf.example>` }), false, "someone added who was never named");
  assert.equal(await review.approvedByLink("u1", chat(said), { ...live, draft_id: "r-2" }), false, "another draft");
  assert.equal(await review.approvedByLink("u1", chat("Drafted it, say send."), live), false, "no link shared");
  assert.equal(await review.approvedByLink("u1", chat(said.replace(/\*Cc:\*[^\n]*\n/, "")), live), false, "an address the chat never named");
  rows[0].created_at = new Date(Date.now() - 25 * 3600000).toISOString();
  assert.equal(await review.approvedByLink("u1", chat(said), live), false, "a link past its day");
});

// A yes sent as a reply to the link, with other messages between: it once
// read only Closedhand's answers to two bug reports, and asked again.
test("a yes replying to the link is the one yes, whatever was said since", async () => {
  reset();
  const made = { tool: "gmail_create_draft", draftId: "r-1", account: "robin@sampleloaf.example" };
  const said = await review.withReview("Drafted it.", made, { userId: "u1", platform: "whatsapp", chatId: "447700900123" });
  const live = { ...draft, draft_id: "r-1" };
  const link = said.split(/\n\s*\[\[next\]\]\s*\n/).pop();
  const reply = (quote) => `[replying to Closedhand's message: "${quote.substring(0, 300)}"]\nYes send this`;
  const since = [
    { role: "user", content: "Draft a refund request to the kettle people" },
    { role: "assistant", content: said },
    { role: "user", content: "/bug the line under the button is not centred" },
    { role: "assistant", content: "Sent to Closedhand as report 5d1b5c4b. I'll tell you when it's fixed." },
  ];
  assert.equal(await review.approvedByLink("u1", [...since, { role: "user", content: reply(link.replace(/\*/g, "")) }], live), true, "the quote finds the link's message");
  assert.equal(await review.approvedByLink("u1", [...since, { role: "user", content: "Yes send this" }], live), false, "a yes with no quote is to the last answer");
  assert.equal(await review.approvedByLink("u1", [...since, { role: "user", content: reply("*To:* Someone Else <else@fixture.example>, a message never sent") }], live), false, "a quote of nothing Closedhand said");
  assert.equal(await review.approvedByLink("u1", [...since, { role: "user", content: reply(link).replace("Yes send this", "change the second line") }], live), false, "not a yes");
});

test("the page shows the draft as the mailbox has it now", async () => {
  reset();
  const { id } = await review.share("u1", { kind: "gmail", account: "robin@sampleloaf.example", draftId: "r-1", platform: "web", chatId: "c1" });
  const at = await review.look("u1", id);
  assert.equal(at.state, "ready");
  assert.equal(at.draft.subject, draft.subject);
  assert.equal(at.seen, review.fingerprint(draft));
  assert.equal(at.open, "https://mail.google.com/mail/?authuser=robin%40sampleloaf.example#drafts");
  assert.equal((await review.look("u2", id)).state, "gone", "only its owner's");
  assert.equal((await review.look("u1", "not-an-id")).state, "gone");
  mailbox.delete("r-1");
  assert.equal((await review.look("u1", id)).state, "missing", "sent or deleted in the mailbox");
});

test("Send sends it once, tells the chat, and a changed draft is shown again instead", async () => {
  reset();
  const { id } = await review.share("u1", { kind: "gmail", account: "robin@sampleloaf.example", draftId: "r-1", platform: "whatsapp", chatId: "447700900123" });
  const seen = (await review.look("u1", id)).seen;
  mailbox.set("r-1", { ...draft, body: draft.body.replace("£45.00", "£54.00") });
  const changed = await review.send("u1", id, seen);
  assert.equal(changed.state, "changed");
  assert.equal(sent.length, 0, "not sent: it is not what the page showed");
  const done = await review.send("u1", id, changed.seen);
  assert.equal(done.state, "sent");
  assert.equal(done.to, "Kettle Help and Ana Ruiz");
  assert.deepEqual(sent, [["gmail_send_draft", "r-1", "robin@sampleloaf.example"]]);
  assert.equal((await review.send("u1", id, changed.seen)).state, "sent", "pressed again");
  assert.equal(sent.length, 1, "sent once");
  await new Promise((r) => setTimeout(r, 10));
  const line = 'Sent "Re: Your order has been dispatched" to Kettle Help and Ana Ruiz.';
  assert.deepEqual(told, [["whatsapp", "447700900123", line]]);
  assert.deepEqual(kept, [{ role: "assistant", content: line }], "the conversation keeps it");
  assert.equal((await review.look("u1", id)).state, "sent");
});

// Send from the chat itself: a button beside the card (web, Telegram) or a
// 👍 on it (WhatsApp). It sends what the card showed, once.
test("each chat's card says how to send from it: a 👍 on WhatsApp, buttons on Telegram and the web", () => {
  const url = "https://robin.closedhand.example/draft/4d2c8e1a-0000-4000-8000-00000000c0de";
  const titled = { ...draft, subject: "Rye *order*", files: [] };
  assert.match(review.block("whatsapp_linked", url, titled), /^\*\*Rye order\*\*\n\*\*To:\*\* Kettle Help[^\n]*\n\*\*Cc:\*\* [^\n]*\n\*\*From:\*\* [^\n]*\n\n> Hi Sam,[\s\S]*> Robin\n\nReact 👍 to send, or read it first:\nhttps:\/\/\S+$/);
  assert.match(review.block("telegram", url, titled), /\n\nReview it here, or say send:\nhttps:\/\/\S+$/);
  assert.match(review.block("web", "/draft/4d2c8e1a-0000-4000-8000-00000000c0de", titled), /\n\n\[Review it here\]\(\/draft\/[0-9a-f-]{36}\), or say send\.$/);
  assert.doesNotMatch(review.block("web", "/draft/x", { ...titled, subject: "" }), /^\*\*\*\*/, "no empty subject line");
  // Telegram: the link gives way to Review (the page) and Send.
  const card = review.telegramCard(review.block("telegram", url, titled));
  assert.equal(card.text, review.block("telegram", url, titled).split("\n\nReview it here")[0]);
  assert.deepEqual(card.buttons, [[{ text: "Review", web_app: { url } }, { text: "Send", callback_data: "draft-send:4d2c8e1a-0000-4000-8000-00000000c0de" }]]);
  assert.ok(Buffer.byteLength(card.buttons[0][1].callback_data) <= 64, "within Telegram's limit");
  assert.equal(review.telegramCard("Sent it. Review it here, or say send: later"), null);
  assert.equal(review.telegramCard("Here is the page: https://robin.closedhand.example/page/4d2c8e1a-0000-4000-8000-00000000c0de"), null);
  // A WhatsApp card copied by the LLM goes too.
  assert.equal(review.withoutMadeUpLinks("Done.\n\n[[next]]\n\nReact 👍 to send, or read it first:\nhttps://…/draft/…"), "Done.");
});

// Told in the draft's result that its card follows, the LLM leaves the card
// to Closedhand (measured with prompt-probes: 2 of 10 runs clean without, 10 of 10 with).
test("a draft's result tells the LLM its card follows, in the chat and in a task", () => {
  assert.equal(review.withCardNote({ success: true, note: "Draft saved." }).note, `Draft saved. ${review.CARD_FOLLOWS}`);
  assert.equal(review.withCardNote({ success: true }).note, review.CARD_FOLLOWS);
  assert.match(review.CARD_FOLLOWS, /^After your reply, Closedhand shows them the draft's subject, To, From and wording with a review link, as a message of its own: leave those out of yours and write no link\.$/);
  assert.match(read("lib/engine.js"), /const made = require\("\.\/draft-shown"\)\.madeBy\(block\.name, result\);\n\s*if \(made\) \{ madeDraft = made; draftRead = require\("\.\/draft-review"\)\.readEarly\(made\); result = require\("\.\/draft-review"\)\.withCardNote\(result\); \}/);
  assert.match(read("lib/agents.js"), /const made = require\("\.\/draft-shown"\)\.madeBy\(block\.name, toolResult\);\n\s*if \(made\) \{ shownDraft = made; toolResult = require\("\.\/draft-review"\)\.withCardNote\(toolResult\); \}/);
  assert.match(read("scripts/prompt-probes.js"), /name: "draft_card_left_to_closedhand"[\s\S]*?require\("\.\.\/lib\/draft-review"\)\.withCardNote\(/, "the probe gives the line the chat gives");
});

test("Send from the chat sends the draft as its card showed it, once, and says why when it does not", async () => {
  reset();
  const { id } = await review.share("u1", { kind: "gmail", account: "robin@sampleloaf.example", draftId: "r-1", platform: "telegram", chatId: "42" });
  assert.deepEqual(await review.stateOf("u1", id), { state: "open" });
  assert.deepEqual(await review.stateOf("u2", id), { state: "gone" }, "only its owner's");
  assert.deepEqual(await review.sendAsShown("u2", id), { state: "gone", fresh: false });
  assert.equal(sent.length, 0);
  assert.deepEqual(await review.sendAsShown("u1", id), { state: "sent", fresh: true });
  assert.deepEqual(sent, [["gmail_send_draft", "r-1", "robin@sampleloaf.example"]]);
  assert.deepEqual(await review.sendAsShown("u1", id), { state: "sent", fresh: false }, "pressed again");
  assert.equal(sent.length, 1, "sent once");
  assert.deepEqual(await review.stateOf("u1", id), { state: "sent" });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(told, [["telegram", "42", 'Sent "Re: Your order has been dispatched" to Kettle Help and Ana Ruiz.']], "the chat hears it went");
  // Changed after the card: held, whatever the page would show now.
  reset();
  const again = await review.share("u1", { kind: "gmail", draftId: "r-1", platform: "web", chatId: "c1" });
  mailbox.set("r-1", { ...draft, to: "help@other.example" });
  assert.deepEqual(await review.sendAsShown("u1", again.id), { state: "changed", fresh: false });
  assert.equal(sent.length, 0);
  mailbox.delete("r-1");
  assert.equal((await review.sendAsShown("u1", again.id)).state, "missing");
  rows[0].created_at = new Date(Date.now() - 2 * 86400000).toISOString();
  assert.deepEqual(await review.stateOf("u1", again.id), { state: "gone" }, "a day on");
  for (const state of ["sent", "changed", "missing", "unreachable", "failed", "gone", "anything"]) {
    const line = review.notSent(state);
    assert.ok(line.length > 10 && line.length < 110 && !/\u2014/.test(line), state);
  }
});

test("a 👍 on WhatsApp finds its card's draft by the message the card went as", async () => {
  reset();
  const { id, url } = await review.share("u1", { kind: "gmail", draftId: "r-1", platform: "whatsapp_linked", chatId: "self" });
  await review.noteMessage("u1", `**To:** Kettle Help\n\nReact 👍 to send, or read it first:\n${url}`, "WA-CARD-1");
  await review.noteMessage("u1", "Sent it.", "WA-OTHER");
  assert.equal(await review.byMessage("u1", "WA-CARD-1"), id);
  assert.equal(await review.byMessage("u2", "WA-CARD-1"), null, "only its owner's");
  assert.equal(await review.byMessage("u1", "WA-OTHER"), null);
  assert.equal(await review.byMessage("u1", null), null);
  const wa = read("lib/platforms/whatsapp-linked.js");
  assert.match(wa, /if \(isSelfJid\(jid\) && emoji\.startsWith\("\\u\{1F44D\}"\) && !\(await yesFromCard\(m\.reactionMessage\.key\)\) && !\(await sendFromCard\(m\.reactionMessage\.key\)\)\) await yesFromOffer\(m\.reactionMessage\.key\);/, "only in their own chat, and not on a card waiting for a yes");
  assert.match(wa, /const out = await review\.sendAsShown\(_ownerUserId, id\);\n\s*if \(!out\.fresh\) await sayInSelfChat\(review\.notSent\(out\.state\)\);/);
  assert.match(wa, /function tickCard\(messageId\) \{\n\s*return react\(\{ remoteJid: _selfJid, fromMe: true, id: messageId \}, "\\u2705"\);/, "the tick comes once it is sent, whichever way");
  assert.match(wa, /messageId \? \{ messageId \} : undefined\)\); \}\n[^\n]*\n\s*\}\n\s*noteAsked\(asked\.waiting, last\);\n\s*noteCard\(message, last\);/, "every card sent is noted");
  assert.match(wa, /\{ messageId: id \}\)\);\n\s*noteAsked\(asked\.waiting, sentId\);\n\s*noteCard\(message, sentId\);/, "and one the live message became");
  assert.match(read("migrations/101_draft_review_message.sql"), /ALTER TABLE draft_reviews ADD COLUMN IF NOT EXISTS message_id text;/);
});

test("Telegram's Send answers at once, sends as the card showed, and takes the buttons that no longer apply", () => {
  const tg = read("lib/platforms/telegram.js");
  assert.match(tg, /ctx\.bot\.on\("callback_query", async \(q\) => \{\n\s*const id = \(String\(q\.data \|\| ""\)\.match\(\/\^draft-send:\(\[0-9a-f-\]\{36\}\)\$\/\)/);
  assert.match(tg, /if \(!id \|\| !card \|\| card\.chat\?\.type !== "private"\) return;/);
  assert.match(tg, /checkSenderAccess\("telegram", telegramUserId, null\);\n\s*if \(!verdict\.allowed\)/);
  assert.match(tg, /const out = await review\.sendAsShown\(user\.id, id\);/);
  assert.match(read("lib/telegram-in-app.js"), /const card = inline \? require\("\.\/draft-review"\)\.telegramCard\(text\) : null;/);
  assert.match(read("webapp/server.js"), /page\\\/\[0-9a-f-\]\{36\}\|draft\\\/\[0-9a-f-\]\{36\}\|dashboard/, "Review opens inside Telegram, signed in");
});

test("the web chat's card has Review and Send, behind the sign-in, and says when it cannot send", () => {
  const server = read("webapp/server.js");
  const gate = server.indexOf("app.use(async (req, res, next) => {\n  try {\n    if (!(await passwordConfigured()))");
  assert.ok(server.indexOf('app.get("/api/draft-review/:id"') > gate && server.indexOf('app.post("/api/draft-review/:id/send"') > gate, "after the sign-in gate");
  assert.match(server, /"\/internal\/draft-review\/send-shown", \{ id: req\.params\.id \}/);
  const chat = read("webapp/views/index.html");
  assert.match(chat, /div\.innerHTML = formatReply\(text\);\n[\s\S]{0,2500}?\n\s*draftActions\(div\);/);
  assert.match(chat, /fetch\('\/api\/draft-review\/' \+ id \+ '\/send', \{ method: 'POST'/);
  assert.match(read("webapp/public/interface.css"), /\.project-form button\[type=submit\], \.draft-send\)::before \{ background: var\(--accent\); \}/, "the app's own button");
});

test("a draft sent by saying send in the chat makes its links say it went", async () => {
  reset();
  const { id } = await review.share("u1", { kind: "gmail", draftId: "r-1", platform: "web", chatId: "c1" });
  await review.markSent("u2", "r-1");
  assert.equal(rows[0].sent_at, null, "only its owner's");
  await review.markSent("u1", "r-1");
  mailbox.delete("r-1");
  assert.equal((await review.look("u1", id)).state, "sent");
  assert.match(read("lib/tools/handlers.js"), /if \(result && result\.success === true && require\("\.\.\/draft-review"\)\.SENDS\.has\(toolName\)\) \{\n\s*require\("\.\.\/draft-review"\)\.markSent\(/);
});

// Sent from its review page or by saying send, a card went on offering Review
// and Send, as only a press on the card itself settled it.
test("a draft sent any way settles its cards: Telegram's buttons go, WhatsApp's gets a tick", async () => {
  reset();
  const ctx = require("../lib/context"), before = ctx.bot, ticked = [], edits = [];
  stub("../lib/platforms/whatsapp-linked", { tickCard: async (id) => { ticked.push(id); } });
  let refused = null;
  ctx.bot = { editMessageReplyMarkup: async (markup, where) => { edits.push([markup, where]); if (refused) throw new Error(refused); } };
  const errors = [], error = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  try {
    // One link in both apps, as a Pulse message goes: neither note loses the other.
    const { id, url } = await review.share("u1", { kind: "gmail", draftId: "r-1", platform: "telegram", chatId: "42" });
    await review.noteMessage("u1", url, "WA-CARD-2");
    await review.noteTelegram(id, 42, 901);
    assert.equal(await review.byMessage("u1", "WA-CARD-2"), id);
    await review.share("u1", { kind: "gmail", draftId: "r-2", platform: "telegram", chatId: "42" });
    await review.markSent("u1", "r-1");
    assert.deepEqual(ticked, ["WA-CARD-2"]);
    assert.deepEqual(edits, [[{ inline_keyboard: [] }, { chat_id: "42", message_id: 901 }]], "only the sent draft's card");
    refused = "ETELEGRAM: 400 Bad Request: message is not modified";
    await review.markSent("u1", "r-1");
    assert.deepEqual(errors, [], "buttons already gone are no failure");
  } finally { ctx.bot = before; console.error = error; }
});

test("a card asking while its draft is still being sent is not told it went", async () => {
  reset();
  const { id } = await review.share("u1", { kind: "gmail", draftId: "r-1", platform: "web", chatId: "c1" });
  const handlers = require("../lib/tools/handlers"), real = handlers.handleInternalTool;
  const seen = (await review.look("u1", id)).seen;
  let during;
  for (const result of [{ error: "503" }, { success: true }]) {
    handlers.handleInternalTool = async () => { during = await review.stateOf("u1", id); return result; };
    await review.send("u1", id, seen);
    assert.deepEqual(during, { state: "open" });
    assert.deepEqual(await review.stateOf("u1", id), { state: result.success ? "sent" : "open" });
  }
  handlers.handleInternalTool = real;
});

// The web chat's own code, on a page small enough to stand in here.
test("the web chat's open card finds out its draft went, when the chat hears it or they come back", async () => {
  const chat = read("webapp/views/index.html");
  const from = chat.indexOf("  var DRAFT_SAID = {"), to = chat.indexOf("  // A reply marked into follow-on parts");
  const el = () => ({ hidden: false, disabled: false, textContent: "", on: {}, classList: { toggle() {} }, setAttribute() {}, append() {}, replaceWith() {},
    addEventListener(name, f) { this.on[name] = f; } });
  const made = [];
  const review1 = { ...el(), textContent: "Review it here", nextSibling: null, getAttribute: () => "/draft/4d2c8e1a-0000-4000-8000-00000000c0de" };
  let state = "open", asked = 0;
  const document = { createElement: () => { const e = el(); made.push(e); return e; } };
  const messagesEl = { querySelectorAll: () => [made[0]] };
  const fetch = async (url, options) => { if (!options) asked++; return { ok: true, json: async () => ({ state }) }; };
  const { draftActions, draftsNow } = new Function("document", "messagesEl", "fetch", "saidHere", chat.slice(from, to) + " return { draftActions, draftsNow };")(document, messagesEl, fetch, (words) => words);
  const settle = () => new Promise((r) => setTimeout(r, 5));
  draftActions({ querySelector: () => review1 });
  await settle();
  const [, send, said] = made;
  assert.deepEqual([review1.hidden, send.hidden, said.textContent], [false, false, ""], "still to send");
  state = "sent";
  draftsNow();
  await settle();
  assert.deepEqual([review1.hidden, send.hidden, said.textContent], [true, true, "Sent"]);
  draftsNow();
  assert.equal(asked, 2, "a settled card asks no more");
  assert.match(chat, /if \(\/\^\(message\|stream_end\|elsewhere\)\$\/\.test\(msg\.type\)\) draftsNow\(\);/);
  assert.match(chat, /catchUp\(\);\n\s*draftsNow\(\);/, "and when the tab is back in view");
});

test("a send the mailbox refuses can be tried again", async () => {
  reset();
  const { id } = await review.share("u1", { kind: "outlook", draftId: "r-1", platform: "web", chatId: "c1" });
  const seen = (await review.look("u1", id)).seen;
  refuse = "Outlook could not send that draft: 503";
  assert.equal((await review.send("u1", id, seen)).state, "failed");
  assert.equal(rows[0].sent_at, null, "open again");
  refuse = null;
  assert.equal((await review.send("u1", id, seen)).state, "sent");
});

test("the page reads like the email, folds the one it answers away, and says nothing is kept", () => {
  const html = page.html("1f0c2a9e-3b7d-4c1e-9a2b-5d6e7f809a1b", { state: "ready", kind: "gmail", seen: "abc", open: "https://mail.google.com/mail/#drafts",
    draft: { ...draft, subject: "<script>alert(1)</script>" } });
  assert.ok(!html.includes("<script>alert"), "escaped");
  assert.match(html, /<dt>To<\/dt><dd><span class="name" data-own>Kettle Help<\/span> <span class="addr">help@fixturekettles\.example<\/span><\/dd>/);
  assert.match(html, /<p data-own>Hi Sam,<\/p>/);
  assert.match(html, /<details class="earlier"><summary>The email it answers<\/summary><div class="quoted"><p data-own>On Mon, 30 Nov 2026 at 09:12, Kettle Help &lt;help@fixturekettles\.example&gt; wrote:\nYour order is on its way\.<\/p>/);
  assert.match(html, /<form class="send when-reading" method="post" action="\/draft\/1f0c2a9e-3b7d-4c1e-9a2b-5d6e7f809a1b\/send">\n<input type="hidden" name="seen" value="abc">/);
  assert.match(html, /Shown from your Gmail drafts\. Nothing is kept here\./);
  // Its address goes to no other site, but Send's press carries this one's
  // origin: under no-referrer it went as "null" and the server refused it.
  assert.match(html, /<meta name="referrer" content="same-origin">/);
  assert.ok(!/no-referrer"/.test(html));
  // On a phone Send spans what Edit leaves, and the line under them is centred.
  assert.match(html, /@media \(max-width: 30rem\) \{ \.send \.go \{ flex: 1 1 0; \} \.send \.note \{ flex-basis: 100%; text-align: center; \} \}/);
  assert.match(html, /<li><a class="file" href="\/draft\/1f0c2a9e-3b7d-4c1e-9a2b-5d6e7f809a1b\/file\/0\/receipt\.pdf" target="_blank" rel="noopener"><svg[^>]*>.*?<\/svg><span class="fname" data-own>receipt\.pdf<\/span>/);
  assert.match(html, /<script src="\/draft-page\.js" defer><\/script>/);
  assert.ok(!/<script>(?!alert)/.test(html), "no inline script");
  assert.match(page.html("x", { state: "changed", kind: "gmail", seen: "d", draft }), /It changed since you opened it, so it wasn't sent\./);
  assert.match(page.html("x", { state: "sent", kind: "gmail", to: "Kettle Help and Ana Ruiz" }), /class="tick drawn"[\s\S]*<h1>Sent<\/h1>\n<p>To Kettle Help and Ana Ruiz\.<\/p>/);
  assert.match(page.html("x", { state: "gone", kind: "outlook" }), /Review links last a day and keep nothing\. If you haven't sent it, it's still in your Outlook drafts\./);
  assert.match(page.html("x", { state: "missing", kind: "gmail" }), /<h1>It isn't in Gmail any more<\/h1>/);
  assert.match(page.html("x", { state: "unreachable", kind: "gmail" }), /<h1>Gmail didn't answer<\/h1>/);
});

test("a reply that is only the earlier email's quote keeps its own words apart", () => {
  assert.deepEqual(page.split("Thanks, will do.\n\n> Can you send it?\n> Sam"), { own: "Thanks, will do.", earlier: "Can you send it?\nSam" });
  assert.deepEqual(page.split("No quote here."), { own: "No quote here.", earlier: "" });
});

test("Pulse's ready-made reply carries the same lines and link", () => {
  const pd = require("../lib/prepared-drafts");
  const line = pd.draftLine({ place: "your Gmail drafts", from: "robin@sampleloaf.example", review: { platform: "app", url: "https://robin.closedhand.example/draft/abc", draft } });
  assert.equal(line, "I've put a reply in your Gmail drafts. I'll remove it in 24 hours unless you edit it or tell me to keep it.\n**Re: Your order has been dispatched**\n**To:** Kettle Help <help@fixturekettles.example>\n**Cc:** Ana Ruiz <ana@sampleloaf.example>\n**From:** Robin Hale <robin@sampleloaf.example>\n**Attaching:** receipt.pdf\n\n> Hi Sam,\n>\n> The kettle leaked on first use, so I'd like a full refund of £45.00 (order #77120).\n>\n> Thanks,\n> Robin\n\nReview it here, or say send:\nhttps://robin.closedhand.example/draft/abc");
  assert.match(read("lib/pulse.js"), /const where = \{ platform: deliveryLink\.platform, chatId: deliveryLink\.platform_user_id, absolute: targets\.some\(\(t\) => t\.platform !== "web"\) \};\n\s*try \{ return await require\("\.\/prepared-drafts"\)\.prepare\(userId, row, body, where\); \}/);
});

test("the web server serves the page behind the sign-in, kept by nothing, and the bot answers for it", () => {
  const server = read("webapp/server.js");
  assert.ok(server.indexOf('app.get("/draft/:id"') > server.indexOf("app.use(async (req, res, next) => {\n  try {\n    if (!(await passwordConfigured()))"), "after the sign-in gate");
  assert.match(server, /app\.post\("\/draft\/:id\/send", express\.urlencoded\(\{ extended: false, limit: "4kb" \}\)/);
  assert.match(server, /res\.set\(\{ "Content-Security-Policy": DRAFT_PAGE_CSP, "Cache-Control": "no-store" \}\);/);
  assert.match(server, /const DRAFT_PAGE_CSP = "default-src 'self'; style-src 'self' 'unsafe-inline';[^"]*frame-ancestors 'none'/);
  assert.match(read("index.js"), /require\("\.\/lib\/draft-review"\)\.register\(ctx\.expressApp\);/);
  const sql = read("migrations/099_draft_reviews.sql");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS draft_reviews/);
  assert.ok(!/body|subject|wording|recipient|\bto\b text/i.test(sql.replace(/^--.*$/gm, "")), "the table has no column for the email");
  assert.match(read("lib/engine.js"), /\|\| await require\("\.\/draft-review"\)\.approvedByLink\(userId, conversation, block\.input\)\.catch\(\(\) => false\)\) \{\n\s*needsConfirmation = false;/);
});

// A short email is read and sent from its card; a long one from its page.
// Said in the reply too, a draft was said twice in a row.
test("a short draft's own words are on its card, a long one's only on its page", () => {
  const url = "https://robin.closedhand.example/draft/4d2c8e1a-0000-4000-8000-00000000c0de";
  const long = { ...draft, body: Array.from({ length: review.SHOWN_WORDS + 1 }, (_, i) => `word${i}`).join(" ") };
  assert.doesNotMatch(review.block("whatsapp_linked", url, long), /word0/, "past the limit, the page shows it");
  assert.equal(review.shownWording(long), null);
  assert.equal(review.shownWording({ body: "Thanks, will do.\n\nOn Mon, 30 Nov 2026 at 09:12, Sam <s@x.example> wrote:\n> Can you send it?" }), "Thanks, will do.");
  assert.equal(review.shownWording({ body: "  " }), null);
  assert.equal(read("webapp/draft-words.js"), read("lib/draft-words.js"), "one way of finding the own words, for the page and the card");
  assert.match(read("webapp/draft-page.js"), /const \{ split \} = require\("\.\/draft-words"\);/);
});

test("the wording repeated in the reply is taken out, quoted or not, and nothing else", () => {
  const wording = "Hi Tess,\n\nCould you send me Owen's phone number and email?\n\nThanks,\nRobin";
  const reply = "Draft's in the sales mailbox. Ask and I'll send it.\n\n> Hi Tess,\n>\n> Could you send me Owen’s phone number and email?\n>\n> Thanks,\n> Robin\n\nNothing has gone back on that thread since 11 December.";
  assert.equal(review.withoutWording(reply, wording), "Draft's in the sales mailbox. Ask and I'll send it.\n\nNothing has gone back on that thread since 11 December.");
  assert.equal(review.withoutWording("Drafted:\n\nHi Tess,\n\nCould you send me Owen's phone number and email?\n\nThanks,\nRobin", wording), "Drafted:");
  assert.equal(review.withoutWording("Done.\n\n[[next]]\n\n> Hi Tess,\n>\n> Could you send me Owen's phone number and email?\n>\n> Thanks,\n> Robin", wording), "Done.");
  const partly = "I asked: \"Could you send me Owen's phone number and email?\"";
  assert.equal(review.withoutWording(partly, wording), partly, "a sentence of it in the reply's own words stays");
  assert.equal(review.withoutWording("Only this.", ""), "Only this.");
});

test("a card showing the wording has no opening words in its link preview", async () => {
  reset();
  const made = { tool: "gmail_create_draft", draftId: "r-1", account: "robin@sampleloaf.example", holds: { wording: "Hi Sam" } };
  const out = await review.withReview("I've drafted it.\n\n> Hi Sam,\n>\n> The kettle leaked on first use, so I'd like a full refund of £45.00 (order #77120).\n>\n> Thanks,\n> Robin", made, { userId: "u1", platform: "whatsapp_linked", chatId: "447700900123" });
  assert.equal(out.split("£45.00").length, 2, "said once, on the card");
  assert.ok(out.startsWith("I've drafted it.\n\n[[next]]\n\n**Re: Your order"));
  assert.equal(review.previewOf(rows[rows.length - 1].id).description, "");
});

// Asked to see a waiting draft again, the LLM listed who it goes to and its
// files itself, and the card after it said the same: two messages alike.
test("a reply that lists the draft's own lines leaves them to its card", () => {
  const draft = { subject: "Re: RE: Harbour stock list", to: "Tess Vale <tess@harbour.example>", cc: "nobody", from: "Robin <robin@sampleloaf.example>", files: ["Stock-List-USD.xlsx", "GOODS DATA - Fixture.xlsx"], body: "Hi Tess" };
  const wrote = "Here's the draft, still unsent, with both spreadsheets attached:\n\n**Re: RE: Harbour stock list**\n**To:** Tess Vale <tess@harbour.example>\n**Attaching:** Stock-List-USD.xlsx, GOODS DATA - Fixture.xlsx\n\nSay send and it goes.";
  assert.equal(review.withoutCardLines(wrote, draft), "Here's the draft, still unsent, with both spreadsheets attached.\n\nSay send and it goes.");
  assert.equal(review.withoutCardLines("**Para:** Tess Vale\n**Asunto:** Re: RE: Harbour stock list\nAdjuntos:\n- Stock-List-USD.xlsx\n- GOODS DATA - Fixture.xlsx", draft), "", "whatever the language of its labels");
  for (const fine of ["It goes to Tess at tess@harbour.example.", "To: do before Friday\nCall Tess", "Stock-List-USD.xlsx and GOODS DATA - Fixture.xlsx are both attached.", "From Tess: she wants USD"]) assert.equal(review.withoutCardLines(fine, draft), fine, fine);
});

test("a card edited in a project keeps the project's emoji and says its subject once", () => {
  const id = "69d7caaf-1332-42d6-8d54-f80e07d76f04", draft = { subject: "Harbour stock list", to: "tess@harbour.example", cc: "nobody", from: "robin@sampleloaf.example", files: [], body: "Hi Tess" };
  const before = `Here.\n\n[[next]]\n\n🌊 ${review.block("whatsapp_linked", "https://robin.closedhand.example/draft/" + id, { ...draft, body: "word ".repeat(140) })}`;
  const after = review.withCard(before, id, draft);
  assert.equal(after.split("**Harbour stock list**").length, 2);
  assert.match(after, /\n\n🌊 \*\*Harbour stock list\*\*\n\*\*To:\*\* tess@harbour\.example[\s\S]*> Hi Tess\n\nReact 👍/);
  assert.equal(review.withCard(after, id, draft), after, "however often it is edited");
});

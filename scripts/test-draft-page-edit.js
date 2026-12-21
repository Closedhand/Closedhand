// A draft's review page (/draft/<id>) lets the person change the email there
// and open its files. Save writes their subject and wording into the draft in
// its mailbox, by the draft tools' own update, keeping the earlier email under
// it, its files and its people; Send then sends what was saved; a later turn
// in the chat is told what it now says. Each file opens for the draft's own
// signed-in person: a PDF or picture in the browser, anything else downloads.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };

// A stand-in database holding draft_reviews, and the conversations.
const rows = [], threads = [];
function table(rows) {
  const filters = [];
  let op = null, patch = null, returning = false, limit = Infinity;
  const matches = () => rows.filter((r) => filters.every((f) => f(r)));
  const api = {
    select: () => { if (op) returning = true; return api; },
    eq: (k, v) => { filters.push((r) => r[k] === v); return api; },
    in: (k, list) => { filters.push((r) => list.includes(r[k])); return api; },
    gt: (k, v) => { filters.push((r) => r[k] > v); return api; },
    lt: (k, v) => { filters.push((r) => r[k] < v); return api; },
    is: (k, v) => { filters.push((r) => (r[k] ?? null) === v); return api; },
    limit: (n) => { limit = n; return api; },
    update: (p) => { op = "update"; patch = p; return api; },
    then: (ok, bad) => Promise.resolve().then(() => {
      if (op === "update") { const hit = matches(); hit.forEach((r) => Object.assign(r, patch)); return { data: returning ? hit.map((r) => ({ id: r.id })) : null, error: null }; }
      return { data: matches().slice(0, limit), error: null };
    }).then(ok, bad),
  };
  return api;
}
stub("../lib/db", { supabase: { from: (name) => table(name === "conversation_threads" ? threads : rows) } });

// The mailbox: drafts by id, each with its files.
const mailbox = new Map();
const edits = [];
let refuse = null;
let imapNumbers = false;
stub("../lib/tools/handlers", {
  describeDraft: async (tool, input) => {
    const d = mailbox.get(input.draft_id);
    if (!d) throw new Error("it is no longer in Drafts");
    return { ...d, files: d.files.map((f) => f.name), draft_id: input.draft_id };
  },
  personEditsDraft: async (tool, input, change) => {
    edits.push([tool, input, change]);
    if (refuse) return { error: refuse };
    const d = mailbox.get(input.draft_id);
    const next = { ...d, ...(change.subject ? { subject: change.subject } : {}), ...(typeof change.body === "string" ? { body: change.body } : {}) };
    // IMAP saves a changed draft under a new number.
    const id = imapNumbers ? String(Number(input.draft_id) + 1) : input.draft_id;
    if (imapNumbers) mailbox.delete(input.draft_id);
    mailbox.set(id, next);
    return { success: true, draft_id: id };
  },
  draftFile: async (tool, input, n, name) => {
    const f = (mailbox.get(input.draft_id)?.files || [])[n];
    return f && f.name === name ? { buffer: Buffer.from(f.bytes), filename: f.name, mimeType: f.mime } : null;
  },
});
stub("../lib/config", { dashboardBase: async () => "https://robin.closedhand.example" });
stub("../lib/messaging", { sendToPlatform: async () => {} });
stub("../lib/user-mutex", { acquireUserMutex: async (u, fn) => fn() });
const kept = [];
// What counts as a yes, as the chat reads it (lib/confirmation.js loads packages Checks does not install).
stub("../lib/confirmation", { confirmationAnswer: (t) => (/^(yes|send|ok)\b/i.test(String(t).trim()) ? "yes" : null) });
const toWeb = [];
stub("../lib/web-chat-ws", { sendToUser: (userId, data) => toWeb.push([userId, data]) });
const inWhatsApp = [];
stub("../lib/platforms/whatsapp-linked", { editLinkedMessage: async (id, text) => { inWhatsApp.push([id, text]); } });
stub("../user-store", { UserStore: { load: async () => ({ activeThreadId: "t-main", conversations: kept, markDirty() {}, async save() {} }) } });

const review = require("../lib/draft-review");
const page = require("../webapp/draft-page");
const words = require("../lib/draft-words");

const ID = "7b1e4c2a-5d3f-4a6b-8c9d-0e1f2a3b4c5d";
const draft = {
  from: "Robin Hale <robin@sampleloaf.example>",
  to: "Kettle Help <help@fixturekettles.example>",
  subject: "Re: Your order has been dispatched",
  body: "Hi Sam,\n\nThe kettle leaked, so I'd like a refund of £45.00 (order #77120).\n\nThanks,\nRobin\n\nOn Mon, 30 Nov 2026 at 09:12, Kettle Help <help@fixturekettles.example> wrote:\n> Your order is on its way.",
  files: [{ name: "receipt.pdf", mime: "application/pdf", bytes: "%PDF-1.4 receipt" }, { name: "terms.docx", mime: "application/octet-stream", bytes: "PK terms" }],
};
function reset({ kind = "gmail", draftId = "r-1" } = {}) {
  threads.length = 0; toWeb.length = 0; inWhatsApp.length = 0; rows.length = 0; edits.length = 0; kept.length = 0; refuse = null; imapNumbers = kind === "imap";
  mailbox.clear(); mailbox.set(draftId, { ...draft });
  rows.push({ id: ID, user_id: "u1", kind, account: null, draft_id: draftId, seen: "card", platform: "whatsapp_linked", chat_id: "447700900123", created_at: new Date().toISOString(), sent_at: null });
  return review.look("u1", ID);
}

test("the own words are replaced and the earlier email under them kept as it was", () => {
  assert.equal(words.withOwn(draft.body, "Hello Sam,\r\n\r\nA refund please.\n"),
    "Hello Sam,\n\nA refund please.\n\nOn Mon, 30 Nov 2026 at 09:12, Kettle Help <help@fixturekettles.example> wrote:\n> Your order is on its way.");
  assert.equal(words.withOwn("Just this.", "Just that."), "Just that.");
  assert.equal(words.split(words.withOwn(draft.body, "New words.")).own, "New words.");
  assert.equal(read("webapp/draft-words.js"), read("lib/draft-words.js"), "vendored the same");
});

test("Save writes only what changed, by the mailbox's own update, and the page reads it back saved", async () => {
  const shown = await reset();
  // Nothing changed: nothing written.
  assert.equal((await review.save("u1", ID, shown.seen, { subject: draft.subject, body: words.split(draft.body).own })).state, "ready");
  assert.equal(edits.length, 0);
  // The subject alone: the wording is left as the mailbox has it.
  const out = await review.save("u1", ID, shown.seen, { subject: "Refund for order #77120\n", body: words.split(draft.body).own });
  assert.equal(out.state, "saved");
  assert.deepEqual(edits[0], ["gmail_send_draft", { draft_id: "r-1" }, { subject: "Refund for order #77120" }]);
  assert.equal(out.draft.subject, "Refund for order #77120");
  assert.notEqual(out.seen, shown.seen, "Send now carries the saved draft's fingerprint");
  // The wording: their words, then the earlier email as it was.
  const again = await review.save("u1", ID, out.seen, { subject: "Refund for order #77120", body: "Hi Sam,\n\nA full refund please.\n\nRobin" });
  assert.equal(again.state, "saved");
  assert.deepEqual(edits[1][2], { body: "Hi Sam,\n\nA full refund please.\n\nRobin\n\nOn Mon, 30 Nov 2026 at 09:12, Kettle Help <help@fixturekettles.example> wrote:\n> Your order is on its way." });
  assert.deepEqual(again.draft.files, ["receipt.pdf", "terms.docx"], "its files stay");
  // Send sends exactly what was saved, and nothing else.
  assert.equal((await review.send("u1", ID, out.seen)).state, "changed", "an older page's fingerprint does not send");
});

test("the conversation is told what the draft now says; the chat is not messaged", async () => {
  const shown = await reset();
  await review.save("u1", ID, shown.seen, { subject: draft.subject, body: "Hi Sam,\n\nA full refund please.\n\nRobin" });
  await new Promise((r) => setImmediate(r));
  assert.equal(kept.length, 1);
  assert.equal(kept[0].role, "assistant");
  assert.equal(kept[0].content, "You changed the draft \"Re: Your order has been dispatched\" on its review page, and it's saved in Gmail, not sent. It now reads:\n\n> Hi Sam,\n>\n> A full refund please.\n>\n> Robin");
  assert.equal(rows[0].seen, "card", "the card's own yes is still to what the card showed");
});

// Edited on its page, a draft's card went on showing the older words, and
// Send on it sent nothing: "Changed since. Review it first".
const card = (platform, url, d = draft) => review.block(platform, url, { ...d, files: d.files.map((f) => f.name) });
const settled = () => new Promise((r) => setTimeout(r, 10));
test("a saved edit shows on the draft's card, in Chat and in its project, and Send there sends it", async () => {
  const shown = await reset();
  rows[0].platform = "web";
  const lead = "Drafted for you.\n\n[[next]]\n\n";
  kept.push({ role: "user", content: `what is /draft/${ID}` }, { role: "assistant", content: lead + card("web", `/draft/${ID}`) }, { role: "assistant", content: "Something else." });
  threads.push({ id: "t-p", user_id: "u1", updated_at: "2999-01-01", messages: [{ role: "assistant", content: lead + card("web", `/draft/${ID}`), copied: true }] },
    { id: "t-other", user_id: "u2", updated_at: "2999-01-01", messages: [{ role: "assistant", content: card("web", `/draft/${ID}`) }] });
  const out = await review.save("u1", ID, shown.seen, { subject: "Refund, $& please", body: "Hi Sam,\n\nA full refund please.\n\nRobin" });
  await settled();
  const now = lead + card("web", `/draft/${ID}`, { ...draft, subject: "Refund, $& please", body: "Hi Sam,\n\nA full refund please.\n\nRobin" });
  assert.equal(kept[1].content, now);
  assert.equal(kept[0].content, `what is /draft/${ID}`, "their own words are left alone");
  assert.equal(kept[3].content, '[You changed the draft "Refund, $& please" on its review page, and it\'s saved in Gmail, not sent. Its card shows how it reads now.]', "Closedhand's own note: the web chat does not show it");
  assert.deepEqual(threads[0].messages, [{ role: "assistant", content: now, copied: true }]);
  assert.match(threads[1].messages[0].content, /The kettle leaked/, "only their own conversations");
  assert.equal(rows[0].seen, out.seen, "Send on the card is a yes to what it now shows");
  assert.deepEqual(toWeb, [["u1", { type: "draft_changed" }]]);
  // "send" typed after it goes in one step too.
  assert.equal(await review.approvedByLink("u1", [...kept, { role: "user", content: "send" }], { draft_id: "r-1", ...out.draft }), true);
});

test("in Telegram and WhatsApp the card's own message changes, and one too old to change holds its draft", async () => {
  const ctx = require("../lib/context"), before = ctx.bot, inTelegram = [];
  ctx.bot = { editMessageText: async (text, where) => { inTelegram.push([text, where]); } };
  const url = `https://robin.closedhand.example/draft/${ID}`;
  const edit = { subject: draft.subject, body: "Hi Sam,\n\nA full refund please.\n\nRobin" };
  const after = { ...draft, body: edit.body };
  try {
    let shown = await reset();
    rows[0].platform = "telegram"; rows[0].telegram_message = "42:901";
    kept.push({ role: "assistant", content: `Morning.\n\nI've put a reply in your Gmail drafts.\n${card("telegram", url)}` });
    let out = await review.save("u1", ID, shown.seen, edit); await settled();
    assert.deepEqual(inTelegram, [[`Morning.\n\nI've put a reply in your Gmail drafts.\n${card("telegram", url, after)}`, { chat_id: "42", message_id: 901 }]], "what was said around it stays");
    assert.equal(rows[0].seen, out.seen);
    for (const [age, changes] of [[60000, true], [20 * 60000, false]]) {
      shown = await reset();
      Object.assign(rows[0], { message_id: "WA-1", created_at: new Date(Date.now() - age).toISOString() });
      kept.push({ role: "assistant", content: card("whatsapp_linked", url) });
      out = await review.save("u1", ID, shown.seen, edit); await settled();
      assert.deepEqual(inWhatsApp, changes ? [["WA-1", card("whatsapp_linked", url, after)]] : []);
      assert.equal(rows[0].seen, changes ? out.seen : "card");
      assert.equal(kept[0].content, card("whatsapp_linked", url, changes ? after : draft), "the conversation says what the message says");
      assert.match(kept[1].content, changes ? /^\[[^\]]*Its card shows how it reads now\.\]$/ : /It now reads:\n\n> Hi Sam,/);
    }
  } finally { ctx.bot = before; }
});

test("an edit too long to show on the card is told in the note, and the card keeps its link", async () => {
  const shown = await reset();
  rows[0].platform = "web";
  kept.push({ role: "assistant", content: card("web", `/draft/${ID}`) });
  const long = Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ");
  await review.save("u1", ID, shown.seen, { subject: draft.subject, body: long }); await settled();
  assert.equal(kept[0].content, card("web", `/draft/${ID}`, { ...draft, body: long }));
  assert.doesNotMatch(kept[0].content, /word1|kettle leaked/);
  assert.match(kept[1].content, /It now reads:\n\n> word0 /);
});

test("the open web chat takes the card's new words where it stands, before it looks for what it missed", () => {
  const chat = read("webapp/views/index.html");
  assert.match(chat, /if \(msg\.type === 'draft_changed'\) \{ catchUp\(\); return; \}/);
  assert.match(chat, /redrawCards\(conv\.messages\);\n\s*var shown = /);
});

test("a draft changed in the mailbox meanwhile is not overwritten unseen, and what they typed comes back", async () => {
  const shown = await reset();
  mailbox.get("r-1").body = draft.body.replace("Thanks,", "Many thanks,");
  const typed = { subject: draft.subject, body: "Hi Sam,\n\nMy own words." };
  const out = await review.save("u1", ID, shown.seen, typed);
  assert.equal(out.state, "edit-changed");
  assert.deepEqual(out.typed, typed);
  assert.equal(edits.length, 0, "nothing written");
  assert.match(out.draft.body, /Many thanks,/, "the page shows how it reads now");
  // Saving again, having been told, puts their words in place.
  assert.equal((await review.save("u1", ID, out.seen, typed)).state, "saved");
  refuse = "Gmail draft update failed: 503";
  const failed = await review.save("u1", ID, (await review.look("u1", ID)).seen, { subject: draft.subject, body: "Other words." });
  assert.equal(failed.state, "save-failed");
  assert.equal(failed.typed.body, "Other words.");
});

test("an IMAP draft saved under a new number keeps its link", async () => {
  const shown = await reset({ kind: "imap", draftId: "41" });
  const out = await review.save("u1", ID, shown.seen, { subject: draft.subject, body: "New words." });
  assert.equal(out.state, "saved");
  assert.equal(rows[0].draft_id, "42");
  assert.equal((await review.look("u1", ID)).state, "ready");
});

test("a sent or lapsed link saves nothing", async () => {
  await reset();
  rows[0].sent_at = new Date().toISOString();
  assert.equal((await review.save("u1", ID, "x", { subject: "a", body: "b" })).state, "sent");
  rows[0].sent_at = null; rows[0].created_at = new Date(Date.now() - 2 * 86400000).toISOString();
  assert.equal((await review.save("u1", ID, "x", { subject: "a", body: "b" })).state, "gone");
  assert.equal((await review.save("u2", ID, "x", { subject: "a", body: "b" })).state, "gone", "another person's link is not theirs");
  assert.equal(edits.length, 0);
});

test("a file opens by its place and name, for the link's own person, while the draft is unsent", async () => {
  await reset();
  const f = await review.file("u1", ID, 0, "receipt.pdf");
  assert.equal(f.buffer.toString(), "%PDF-1.4 receipt");
  assert.equal(f.mimeType, "application/pdf");
  await assert.rejects(review.file("u1", ID, 1, "receipt.pdf"), (e) => e.status === 404 && /isn't on the draft any more/.test(e.message), "another file in that place now");
  await assert.rejects(review.file("u2", ID, 0, "receipt.pdf"), (e) => e.status === 404, "not another person's");
  await assert.rejects(review.file("u1", ID, -1, "receipt.pdf"), (e) => e.status === 404);
  rows[0].sent_at = new Date().toISOString();
  await assert.rejects(review.file("u1", ID, 0, "receipt.pdf"), (e) => e.status === 404 && /sent/.test(e.message));
});

test("the page lists each file as a link: PDFs and pictures open, others download", () => {
  const html = page.html(ID, { state: "ready", kind: "gmail", seen: "abc", draft: { ...draft, files: ["receipt.pdf", "photo.JPG", "terms & notes.docx"] } });
  assert.match(html, new RegExp(`<a class="file" href="/draft/${ID}/file/0/receipt\\.pdf" target="_blank" rel="noopener">`));
  assert.match(html, new RegExp(`<a class="file" href="/draft/${ID}/file/1/photo\\.JPG" target="_blank" rel="noopener">`));
  assert.match(html, new RegExp(`<a class="file" href="/draft/${ID}/file/2/terms%20%26%20notes\\.docx" download="terms &amp; notes\\.docx">`));
  assert.match(html, /<span class="how">Open<svg/);
  assert.match(html, /<span class="how">Download<svg/);
});

test("the page edits in place: Edit beside Send, the subject and wording as fields, Save and Cancel", () => {
  const at = { state: "ready", kind: "outlook", seen: "abc", draft: { ...draft, subject: "Refund <now>", files: [] } };
  const html = page.html(ID, at);
  assert.match(html, /<body><main>/, "opens reading");
  assert.match(html, new RegExp(`<form class="draft" method="post" action="/draft/${ID}/save">\\n<input type="hidden" name="seen" value="abc">`));
  assert.match(html, /<textarea class="subject" name="subject" rows="1" placeholder="Subject" autocomplete="off" spellcheck="true" required>Refund &lt;now&gt;<\/textarea>/);
  assert.match(html, /<textarea class="wording" name="body" rows="8" placeholder="Write your email" spellcheck="true">Hi Sam,\n\nThe kettle leaked, so I'd like a refund of £45\.00 \(order #77120\)\.\n\nThanks,\nRobin<\/textarea>/, "their own words only");
  assert.match(html, /<button class="go" type="submit"><svg[^>]*>.*?<\/svg><span class="label">Save<\/span><\/button>\n<a class="quiet cancel" href="\/draft\/[^"]+">Cancel<\/a>\n<p class="note">Saves to your Outlook draft\. Nothing is kept here\.<\/p>/);
  assert.match(html, new RegExp(`<a class="other edit" href="/draft/${ID}\\?edit">`));
  assert.equal((html.match(/class="go"/g) || []).length, 2, "one main action showing at a time: Send reading, Save editing");
  assert.match(html, /body:not\(\.editing\) \.when-editing, body\.editing \.when-reading \{ display: none !important; \}/);
  assert.ok(!/To change it, tell Closedhand/.test(html));
  assert.match(page.html(ID, at, { editing: true }), /<body class="editing"><main>/, "?edit opens it on its fields without the script");
});

test("after a save, and when one did not go through", () => {
  const at = { kind: "gmail", seen: "abc", draft: { ...draft, files: [] } };
  const saved = page.html(ID, { ...at, state: "saved" });
  assert.match(saved, /<body><main>/);
  assert.match(saved, /<p class="saved when-reading" role="status"><svg[^>]*>.*?<\/svg>Saved to your Gmail draft\.<\/p>/);
  const typed = { subject: "My subject", body: "My <own> words" };
  const changed = page.html(ID, { ...at, state: "edit-changed", typed });
  assert.match(changed, /<body class="editing">/);
  assert.match(changed, /<form class="draft" method="post" action="[^"]+" data-typed>/);
  assert.match(changed, /It changed in Gmail while you were editing\. Save puts your words in place of that change, or Cancel shows how it reads now\./);
  assert.match(changed, />My subject<\/textarea>/);
  assert.match(changed, />My &lt;own&gt; words<\/textarea>/);
  const failed = page.html(ID, { ...at, kind: "imap", state: "save-failed", typed });
  assert.match(failed, /Your mailbox didn't save your changes just now\. Try again\./);
  assert.match(failed, />My &lt;own&gt; words<\/textarea>/);
});

test("the page's script saves in place, keeps unsaved words, and asks before they are lost", () => {
  const js = read("webapp/public/draft-page.js");
  assert.doesNotThrow(() => new Function(js));
  assert.match(js, /fetch\(form\.action, \{ method: "POST", credentials: "same-origin"/);
  assert.match(js, /if \(!r\.ok && r\.status !== 404\) throw new Error\("not saved"\);/, "the mailbox not answering keeps the words");
  assert.match(js, /problem\("Your changes didn't save just now\. Try again\."\);/);
  assert.match(js, /window\.askFirst\(cancel, \{ text: "Discard your changes\?", yes: "Discard", no: "Keep editing" \}\)/, "asked in place, as every page asks");
  assert.match(js, /!e\.target\.closest\("\.ask"\)/, "Esc in the question answers it, never asks again");
  assert.match(read("webapp/draft-page.js"), /<script src="\/ask\.js" defer><\/script>\n<script src="\/draft-page\.js" defer><\/script>/);
  assert.match(js, /window\.addEventListener\("beforeunload"/);
  assert.match(js, /e\.key === "Enter" && \(e\.metaKey \|\| e\.ctrlKey\)/);
});

test("the web server saves through the bot and serves a draft's files as booking cards' are", () => {
  const server = read("webapp/server.js");
  const gate = server.indexOf("app.use(async (req, res, next) => {\n  try {\n    if (!(await passwordConfigured()))");
  for (const route of ['app.post("/draft/:id/save"', 'app.get("/draft/:id/file/:n/:name"']) assert.ok(server.indexOf(route) > gate, `${route} is behind the sign-in`);
  assert.match(server, /app\.post\("\/draft\/:id\/save", express\.urlencoded\(\{ extended: false, limit: "96kb" \}\)/);
  assert.match(server, /draftReview\(getUserIdFromRequest\(req\), "\/internal\/draft-review\/save"/);
  assert.match(server, /askBot\(getUserIdFromRequest\(req\), `\/internal\/draft-review\/file\?id=\$\{encodeURIComponent\(req\.params\.id\)\}&n=\$\{n\}&name=\$\{encodeURIComponent\(req\.params\.name\)\}`\)/);
  assert.equal((server.match(/await sendMailFile\(res, r\);/g) || []).length, 2, "one way of serving a mail file");
  const serve = server.slice(server.indexOf("async function sendMailFile"), server.indexOf("\n}\n", server.indexOf("async function sendMailFile")));
  assert.match(serve, /"Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"/);
  assert.match(serve, /viewable \? "inline" : "attachment"/);
  assert.match(server, /const VIEWABLE = \/\^\(application\\\/pdf\|image\\\/\(png\|jpeg\|gif\|webp\)\)\$\/;/, "no SVG or HTML opens");
  const bot = read("lib/draft-review.js");
  assert.match(bot, /app\.post\("\/internal\/draft-review\/save", guard\(/);
  assert.match(bot, /app\.get\("\/internal\/draft-review\/file", async \(req, res\) => \{\n\s*const userId = verifyToken\(req\.get\("x-closedhand-token"\)\);/);
});

// The mailbox side, run from lib/tools/handlers.js's own source.
const handlers = read("lib/tools/handlers.js");
const fnSrc = (name) => { const a = handlers.indexOf(`async function ${name}(`); return handlers.slice(a, handlers.indexOf("\n}\n", a) + 2); };

test("a Gmail draft's file is read by its place among the draft's named parts", async () => {
  const calls = [];
  const api = async (method, url) => {
    calls.push(url);
    if (url.includes("/drafts/r-1?format=full")) return { id: "r-1", message: { id: "m-9", payload: { parts: [
      { mimeType: "text/plain", body: { data: "x" } },
      { filename: "receipt.pdf", mimeType: "application/pdf", body: { attachmentId: "att-1" } },
      { filename: "tiny.txt", mimeType: "text/plain", body: { data: Buffer.from("small").toString("base64url") } },
    ] } } };
    if (url.includes("/messages/m-9/attachments/att-1")) return { data: Buffer.from("%PDF-1.4 r").toString("base64url") };
    throw new Error("404 Not Found");
  };
  const draftFile = new Function("draftAccountFor", "googleReqFor", "liveGmailDraft", "microsoftReqFor", "liveOutlookMessage", "require", "ctx", "imapDraftUid",
    fnSrc("draftFile") + "\nreturn draftFile;")(async (id, a) => a || null, () => api, async (a, id, format) => ({ draftId: id, draft: await a("GET", `https://gmail.googleapis.com/gmail/v1/users/me/drafts/${id}?format=${format}`) }));
  const pdf = await draftFile("gmail_send_draft", { draft_id: "r-1" }, 0, "receipt.pdf");
  assert.deepEqual([pdf.buffer.toString(), pdf.filename, pdf.mimeType], ["%PDF-1.4 r", "receipt.pdf", "application/pdf"]);
  assert.equal((await draftFile("gmail_send_draft", { draft_id: "r-1" }, 1, "tiny.txt")).buffer.toString(), "small", "a small file comes inside the draft");
  assert.equal(await draftFile("gmail_send_draft", { draft_id: "r-1" }, 1, "receipt.pdf"), null, "the name must match the place");
  assert.equal(await draftFile("gmail_send_draft", { draft_id: "r-1" }, 5, "x.pdf"), null);
});

test("the person's save counts as seen, is not taken for Closedhand's own change, and Closedhand's next rewrite is handed it", async () => {
  const src = fnSrc("personEditsDraft");
  const updateFor = handlers.slice(handlers.indexOf("const UPDATE_FOR = "), handlers.indexOf("\n", handlers.indexOf("const UPDATE_FOR = ")));
  const lastSeen = new Map([["r-1", "m-1"]]);
  const called = [];
  const run = new Function("draftAccountFor", "draftVersion", "draftLastSeen", "handleInternalTool", updateFor + "\n" + src + "\nreturn personEditsDraft;")(
    async (id, a) => a || "robin@sampleloaf.example",
    async (tool, account, id) => { called.push(["version", tool, account, id]); return "m-2"; },
    lastSeen,
    async (tool, input) => {
      called.push(["update", tool, input, lastSeen.get("r-1")]);
      lastSeen.set("r-1", "m-3"); // the update notes the version it wrote
      return { success: true, draft_id: "r-1" };
    });
  const out = await run("gmail_send_draft", { draft_id: "r-1" }, { subject: "New" });
  assert.equal(out.success, true);
  assert.deepEqual(called[1], ["update", "gmail_draft_update", { draft_id: "r-1", account: "robin@sampleloaf.example", subject: "New" }, "m-2"], "the version the person saw counts as seen");
  assert.equal(lastSeen.get("r-1"), "m-2", "not the saved one: Closedhand has not seen their words");
  // The raw tool, not the noted one that records Closedhand's own drafts.
  assert.match(src, /await handleInternalTool\(update, /);
  assert.doesNotMatch(src, /handleInternalToolNoted/);
  assert.match(updateFor, /gmail_send_draft: "gmail_draft_update", outlook_send_draft: "outlook_draft_update", send_mail_draft: "update_mail_draft"/);
});

test("a draft's owning account is found through an index, not by reading every cached email", () => {
  const sql = read("migrations/107_data_cache_email_draft.sql");
  assert.match(sql, /CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_data_cache_email_draft\n\s+ON data_cache \(user_id, \(data->>'draft_id'\)\) WHERE type = 'email' AND \(data->>'draft_id'\) IS NOT NULL;/);
  // The lookup it serves: one person's emails, matched on the draft id.
  const src = read("lib/tools/handlers.js");
  const lookup = src.slice(src.indexOf("async function draftAccountFor"), src.indexOf("async function liveGmailDraft"));
  assert.match(lookup, /\.eq\("user_id", ctx\.activeUserId\)\s*\.eq\("type", "email"\)\s*\.eq\("data->>draft_id", draftId\)/);
});

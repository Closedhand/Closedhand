// A reply draft its thread has moved on from: said beside the draft and
// beside the new mail, and the draft moved on to answer the newer email in
// every mailbox, wording and files kept. A customer wrote twice more under a
// draft that answered her first email, and nothing said so.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const behind = require("../lib/draft-behind");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const handlers = read("lib/tools/handlers.js");
const fnSrc = (name) => { const a = handlers.indexOf(`async function ${name}(`); return handlers.slice(a, handlers.indexOf("\n}\n", a) + 2); };
const block = (name) => handlers.slice(handlers.indexOf(`case "${name}": {`), handlers.indexOf('\n    case "', handlers.indexOf(`case "${name}": {`) + 10));

// One thread in the hi@ mailbox: Dana's first email, the reply draft to it,
// then two more from her and one the person sent from their phone.
const rows = [
  { external_id: "m1", source: "gmail_hi", received_at: "2026-11-30T09:00:00Z", from: "Dana Okafor <dana@fixturecafe.example>", account: "robin@sampleloaf.example", threadId: "t1", messageId_header: "<m1@fixturecafe.example>", inReplyTo: "", is_draft: "false", labels: ["INBOX"] },
  { external_id: "d1", source: "gmail_hi", received_at: "2026-11-30T21:50:00Z", from: "Robin <robin@sampleloaf.example>", account: "robin@sampleloaf.example", threadId: "t1", messageId_header: "<d1@sampleloaf.example>", inReplyTo: "<m1@fixturecafe.example>", is_draft: "true", draft_id: "r-77", labels: ["DRAFT"] },
  { external_id: "m2", source: "gmail_hi", received_at: "2026-12-01T07:09:00Z", from: "Dana Okafor <dana@fixturecafe.example>", account: "robin@sampleloaf.example", threadId: "t1", messageId_header: "<m2@fixturecafe.example>", is_draft: "false", labels: ["INBOX"] },
  { external_id: "s1", source: "gmail_hi", received_at: "2026-12-01T07:20:00Z", from: "Robin <robin@sampleloaf.example>", account: "robin@sampleloaf.example", threadId: "t1", is_draft: "false", labels: ["SENT"] },
  { external_id: "m3", source: "gmail_hi", received_at: "2026-12-01T07:31:00Z", from: "Dana Okafor <dana@fixturecafe.example>", account: "robin@sampleloaf.example", threadId: "t1", messageId_header: "<m3@fixturecafe.example>", is_draft: "false", labels: ["INBOX"] },
  // The same conversation copied into another of their mailboxes is not this draft's.
  { external_id: "x1", source: "gmail", received_at: "2026-12-01T08:00:00Z", from: "Dana Okafor <dana@fixturecafe.example>", account: "robin.personal@sample.example", threadId: "t1", is_draft: "false", labels: ["INBOX"] },
];

test("a draft is told how many emails came in after the one it answers, and the latest", () => {
  const draft = { ...rows[1], is_draft: true };
  const b = behind.behindOf([draft], rows).get("r-77");
  assert.equal(b.emails, 2, "her two later emails; not the one they sent, nor another mailbox's copy");
  assert.deepEqual(b.latest, { id: "m3", source: "gmail_hi", from: "Dana Okafor <dana@fixturecafe.example>", date: "2026-12-01T07:31:00Z" });
  // Edited after her new emails came in, it still answers her first one.
  const edited = { ...draft, received_at: "2026-12-01T08:30:00Z" };
  assert.equal(behind.behindOf([edited], rows).get("r-77").emails, 2, "what it answers counts, not when it was last saved");
  // Without In-Reply-To (Outlook, or mail cached before it was kept) its last save stands in.
  assert.equal(behind.behindOf([{ ...edited, inReplyTo: "" }], rows).size, 0);
  assert.equal(behind.behindOf([{ ...draft, inReplyTo: "" }], rows).get("r-77").emails, 2);
  // Nothing newer: nothing said.
  assert.equal(behind.behindOf([{ ...draft, inReplyTo: "<m3@fixturecafe.example>" }], rows).size, 0);
  const shown = behind.field(b);
  assert.equal(shown.newer_on_thread.emails, 2);
  assert.match(shown.newer_on_thread.note, /^2 emails have come in on this thread since the one this draft answers, the latest from Dana Okafor <dana@fixturecafe\.example> \(id m3\)\. Say so, and offer to move the draft to answer it: the draft update's reply_to_message_id does that, keeping its wording and files\.$/);
  assert.deepEqual(behind.field(null), {});
});

test("new mail on a thread where their reply draft waits finds the draft", async () => {
  const asked = [];
  const db = { from: () => { const q = { select: () => q, eq: () => q, order: () => q, in: (f, v) => { asked.push([f, v]); return q; }, limit: async () => ({ data: rows }) }; return q; } };
  const found = await behind.onThreads(db, "u1", ["t1", "t1", null]);
  assert.deepEqual(asked, [["data->>threadId", ["t1"]]], "one look, each thread once");
  assert.deepEqual(found.get("t1"), { draft_id: "r-77", account: "robin@sampleloaf.example", emails: 2, latest: { id: "m3", source: "gmail_hi", from: "Dana Okafor <dana@fixturecafe.example>", date: "2026-12-01T07:31:00Z" } });
  assert.equal((await behind.onThreads(db, "u1", [])).size, 0);
  const forOne = await behind.forDrafts(db, "u1", [{ ...rows[1], is_draft: true }, { ...rows[0], is_draft: false }]);
  assert.deepEqual([...forOne.keys()], ["r-77"], "drafts only");
});

test("it is shown beside the draft wherever Closedhand reads it, and beside the new mail in Pulse", () => {
  const access = read("lib/services/data-access.js");
  assert.equal((access.match(/\.\.\.\(e\.is_draft \? \{ is_draft: true, draft_id: e\.draft_id, \.\.\.require\("\.\.\/draft-behind"\)\.field\(behind\.get\(String\(e\.draft_id \|\| e\.id\)\)\) \} : \{\}\),/g) || []).length, 2, "the cached and the live search results");
  assert.match(read("lib/task-retrieval.js"), /\.\.\.require\("\.\/draft-behind"\)\.field\(behind\),/);
  for (const name of ["gmail_draft_update", "outlook_draft_update", "update_mail_draft"]) assert.match(block(name), /\.\.\.\(answers \? \{ moved_to_answer: answers \} : await draftBehindNow\(/, name);
  const pulse = read("lib/pulse.js");
  assert.match(pulse, /const draftsBehind = await require\("\.\/draft-behind"\)\.onThreads\(supabase, userId, realEmails\.map/);
  assert.match(pulse, /facts\.replyNote\(e, wrote\), answers, draftNote\(e\)\);/);
  // What it answers is kept from the mailbox's own header.
  assert.match(read("lib/services/data-sync.js"), /inReplyTo: getGmailHeader\(headers, "In-Reply-To"\) \|\| "",/);
  assert.match(read("lib/services/imap-mail.js"), /inReplyTo: parsed\.inReplyTo \|\| "",/);
  assert.equal(require("../lib/services/email-record").emailRecord({ id: "g1", inReplyTo: "<m1@fixturecafe.example>" }).inReplyTo, "<m1@fixturecafe.example>");
});

test("every mailbox's draft update can move a draft on to answer a newer email", () => {
  const defs = require("../lib/tools/definitions").INTERNAL_TOOLS;
  for (const name of ["gmail_draft_update", "outlook_draft_update", "update_mail_draft"]) {
    const t = defs.find((d) => d.name === name);
    assert.match(t.input_schema.properties.reply_to_message_id.description, /^Only to move the draft on to answer a newer email on its own thread/, name);
  }
  assert.match(read("lib/services/imap-mail.js"), /inReplyTo: inReplyTo \|\| p\.inReplyTo \|\| undefined,\n\s+references: references \|\| p\.references \|\| undefined,/);
});

test("a Gmail draft moved on replies to the newer email, in its thread, wording kept", async () => {
  const raw = Buffer.from("From: robin@sampleloaf.example\r\nTo: dana@fixturecafe.example\r\nSubject: Re: December prices\r\nIn-Reply-To: <m1@fixturecafe.example>\r\nReferences: <m1@fixturecafe.example>\r\nContent-Type: text/plain\r\n\r\nThe price list is attached.\r\n").toString("base64url");
  let put = null;
  const dApi = async (method, url, body) => {
    if (method === "PUT") { put = body; return { id: "r-77", message: { id: "msg-9" } }; }
    if (method === "GET" && /messages\/m3\?/.test(url)) return { id: "m3", threadId: "t1", payload: { headers: [{ name: "Message-ID", value: "<m3@fixturecafe.example>" }, { name: "References", value: "<m1@fixturecafe.example> <m2@fixturecafe.example>" }, { name: "From", value: "Dana Okafor <dana@fixturecafe.example>" }] } };
    if (method === "GET" && /messages\/x9\?/.test(url)) return { id: "x9", threadId: "t-other", payload: { headers: [{ name: "Message-ID", value: "<x9@elsewhere.example>" }] } };
    throw new Error("unexpected " + method + " " + url);
  };
  const run = new Function("gmailDraftHolds", "isGoogleConnected", "draftAccountFor", "googleReqFor", "require", "liveGmailDraft", "draftSeenVersions", "draftLastSeen", "changedDraft", "gmailPlainText", "gmailFrom", "resolveOutgoingAttachments", "draftBehindNow",
    'return async (toolInput) => { switch ("gmail_draft_update") {\n' + block("gmail_draft_update") + "\n} };")(
    async () => ({ to: "dana@fixturecafe.example" }), () => true, async () => null, () => dApi, (m) => require(m === "../gmail-draft" ? "../lib/gmail-draft" : m),
    async () => ({ draftId: "r-77", draft: { message: { id: "msg-8", threadId: "t1", raw } } }), async () => null, new Map(), null, null, null,
    async () => ({ attachments: [], missing: [] }), async () => ({ newer_on_thread: "should not show after a move" }));

  const elsewhere = await run({ draft_id: "r-77", reply_to_message_id: "x9" });
  assert.match(elsewhere.error, /not on this draft's thread/);
  assert.equal(put, null, "nothing changed");

  const done = await run({ draft_id: "r-77", reply_to_message_id: "m3" });
  assert.equal(done.success, true, JSON.stringify(done));
  assert.equal(done.moved_to_answer, "Dana Okafor <dana@fixturecafe.example>");
  assert.equal(done.newer_on_thread, undefined);
  assert.match(done.note, /^Draft moved on to answer the email from Dana Okafor <dana@fixturecafe\.example>\. /);
  assert.equal(put.message.threadId, "t1", "still in its thread");
  const sent = Buffer.from(put.message.raw, "base64url").toString("utf-8");
  assert.match(sent, /\r\nIn-Reply-To: <m3@fixturecafe\.example>\r\n/);
  assert.match(sent, /\r\nReferences: <m1@fixturecafe\.example> <m2@fixturecafe\.example> <m3@fixturecafe\.example>\r\n/);
  assert.match(sent, /The price list is attached\./, "its wording kept");
  assert.equal((sent.match(/In-Reply-To:/g) || []).length, 1);
});

test("an Outlook draft moved on is a reply to the newer email with the draft's wording, people and files, and the old one goes", async () => {
  const calls = [];
  const old = { id: "AAMk-old", isDraft: true, conversationId: "conv-1", subject: "RE: December prices", from: null,
    toRecipients: [{ emailAddress: { address: "dana@fixturecafe.example" } }], ccRecipients: [{ emailAddress: { address: "orders@fixturecafe.example" } }], bccRecipients: [],
    body: { contentType: "html", content: '<p>The price list is attached.</p><img src="cid:logo1">' } };
  let failOn = null;
  const msApi = async (method, url, body) => {
    calls.push([method, url.replace("https://graph.microsoft.com/v1.0/me/messages/", ""), body]);
    if (method === "GET" && /^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/messages\/AAMk-old\?/.test(url)) return old;
    if (method === "GET" && /messages\/AAMk-m3\?/.test(url)) return { id: "AAMk-m3", conversationId: "conv-1", from: { emailAddress: { name: "Dana Okafor", address: "dana@fixturecafe.example" } } };
    if (method === "GET" && /messages\/AAMk-x\?/.test(url)) return { id: "AAMk-x", conversationId: "conv-2" };
    if (method === "POST" && /AAMk-m3\/createReply$/.test(url)) return { id: "AAMk-new" };
    if (method === "GET" && /AAMk-old\/attachments\?/.test(url)) return { value: [{ "@odata.type": "#microsoft.graph.fileAttachment", id: "a1", name: "price-list-dec.pdf", contentType: "application/pdf", isInline: false }, { "@odata.type": "#microsoft.graph.fileAttachment", id: "a2", name: "logo.png", contentType: "image/png", isInline: true }] };
    if (method === "GET" && /AAMk-old\/attachments\/a1$/.test(url)) return { contentBytes: Buffer.from("%PDF fixture").toString("base64") };
    if (method === "GET" && /AAMk-old\/attachments\/a2$/.test(url)) return { contentBytes: Buffer.from("png").toString("base64"), contentId: "logo1" };
    if (method === "POST" && /AAMk-new\/attachments$/.test(url)) { if (failOn === body.name) throw new Error("Outlook said no"); return {}; }
    if (method === "PATCH" || method === "DELETE") return {};
    throw new Error("unexpected " + method + " " + url);
  };
  const move = new Function("OUTLOOK_ONE_REQUEST", "addOutlookAttachments", "Buffer", fnSrc("moveOutlookDraft") + "\nreturn moveOutlookDraft;")(3 * 1024 * 1024, async () => { throw new Error("small files only here"); }, Buffer);

  assert.match((await move(msApi, "AAMk-old", "AAMk-x")).error, /not on this draft's thread/);
  assert.ok(!calls.some(([m]) => m !== "GET"), "nothing written");

  calls.length = 0;
  const done = await move(msApi, "AAMk-old", "AAMk-m3");
  assert.deepEqual(done, { draftId: "AAMk-new", answers: "Dana Okafor <dana@fixturecafe.example>" });
  const patch = calls.find(([m, u]) => m === "PATCH" && u === "AAMk-new")[2];
  assert.deepEqual(patch.body, old.body, "the wording as it was, pictures placed where they were");
  assert.deepEqual([patch.subject, patch.toRecipients, patch.ccRecipients], [old.subject, old.toRecipients, old.ccRecipients], "the same people");
  const added = calls.filter(([m, u]) => m === "POST" && u === "AAMk-new/attachments").map(([, , b]) => [b.name, b.isInline, b.contentId || null]);
  assert.deepEqual(added, [["price-list-dec.pdf", false, null], ["logo.png", true, "logo1"]]);
  const last = calls[calls.length - 1];
  assert.deepEqual([last[0], last[1]], ["DELETE", "AAMk-old"], "the old draft goes last, once the new one holds everything");

  calls.length = 0; failOn = "logo.png";
  assert.match((await move(msApi, "AAMk-old", "AAMk-m3")).error, /^The draft was not moved: Outlook said no\. Nothing was changed\.$/);
  assert.deepEqual(calls.filter(([m]) => m === "DELETE").map(([, u]) => u), ["AAMk-new"], "a move that fails part way removes the new draft, never the old");
});

test("new mail under a waiting draft is found within a minute, from where the last look ended", async () => {
  const asked = [];
  let fresh = [];
  const db = { from: () => { const q = { select: () => q, eq: () => q, order: () => q,
    gt: (f, v) => { asked.push(["since", v]); return q; },
    in: () => { q.thread = true; return q; },
    limit: async () => (q.thread ? { data: rows } : { data: fresh }) }; return q; } };
  const t0 = new Date("2026-12-01T07:00:00Z");
  assert.equal(await behind.newUnderDraft(db, "u-new", t0), null, "the first look only marks where to start");
  assert.equal(asked.length, 0);
  assert.equal(await behind.newUnderDraft(db, "u-new"), null, "nothing new: nothing");
  assert.deepEqual(asked.pop(), ["since", "2026-12-01T07:00:00.000Z"]);
  // Dana's 07:31 email reaches Closedhand late, at 07:40.
  fresh = [{ created_at: "2026-12-01T07:40:00Z", threadId: "t1", is_draft: "false", labels: ["INBOX"] }];
  const found = await behind.newUnderDraft(db, "u-new");
  assert.equal(found.get("t1").draft_id, "r-77");
  assert.deepEqual(asked.pop(), ["since", "2026-12-01T07:00:00.000Z"]);
  fresh = [];
  await behind.newUnderDraft(db, "u-new");
  assert.deepEqual(asked.pop(), ["since", "2026-12-01T07:40:00Z"], "the next look starts after it");
  // Their own sent mail or a draft saved is not news.
  fresh = [{ created_at: "2026-12-01T07:50:00Z", threadId: "t1", is_draft: "false", labels: ["SENT"] }, { created_at: "2026-12-01T07:51:00Z", threadId: "t1", is_draft: "true", labels: ["DRAFT"] }];
  assert.equal(await behind.newUnderDraft(db, "u-new"), null);
});

test("Pulse looks at once when it happens, one look at a time", () => {
  const pulse = read("lib/pulse.js");
  assert.match(pulse, /setInterval\(\(\) => \{ void lookAtDraftMail\(\); \}, 60 \* 1000\);/);
  assert.match(pulse, /const found = await require\("\.\/draft-behind"\)\.newUnderDraft\(supabase, userId\);\n\s*if \(!found\) continue;[\s\S]{0,200}await runPulseForUser\(userId\);/);
  assert.match(pulse, /for \(const userId of Object\.keys\(pulseJobs\)\)/, "only for people with Pulse on");
  assert.match(pulse, /if \(_looking\.has\(userId\)\) \{[^\n]*return; \}\n\s*_looking\.add\(userId\);\n\s*try \{ await lookFor\(userId\); \} finally \{ _looking\.delete\(userId\); \}/);
});

// The order in Dana's first email was replaced by the one in her second, sent
// hours later on the same thread; opened alone, the first read as the order.
test("an email opened from the middle of its thread brings what was written after it, and its files' newer versions", async () => {
  const { readCachedRecord } = require("../lib/task-retrieval");
  const mail = (external_id, received_at, extra = {}) => ({ external_id, received_at, from: "Dana Okafor <dana@fixturecafe.example>", labels: ["INBOX"], ...extra });
  const thread = [
    mail("o2", "2026-12-01T13:31:00Z", { attachments: [{ filename: "Bread Order_20261201_V1.xlsx" }, { filename: "logo.png", inline: true }] }),
    mail("s1", "2026-12-01T20:43:00Z", { from: "Robin <robin@sampleloaf.example>", labels: ["SENT"] }),
    mail("d1", "2026-12-02T09:00:00Z", { is_draft: "true", labels: ["DRAFT"] }),
  ];
  const bodies = [{ external_id: "o2", body: "Dear Robin,\r\n\r\nKindly consider the attached as our order.\r\n\r\n________________________________\r\nFrom: Dana\r\nSent: Tuesday\r\nPlease find our order attached.", file_texts: [{ name: "Bread Order_20261201_V1.xlsx", text: "Rye,25 Spelt,24" }] },
    { external_id: "s1", body: "Thanks, got it.\n\nOn Tue, 1 Dec 2026 at 13:31, Dana wrote:\n> Kindly consider" }];
  const asked = [];
  const first = { external_id: "o1", source: "gmail_hi", received_at: "2026-12-01T07:18:00Z", synced_at: "2026-12-01T07:20:00Z", data: { id: "o1", threadId: "t1", subject: "Order", body: "Please find our order attached.", attachments: [{ filename: "Bread Order_20261201.xlsx" }, { filename: "logo.png", inline: true }] } };
  const db = (rows) => ({ from: () => { let give; const q = { select: (c) => { give = /synced_at/.test(c) ? [first] : /body/.test(c) ? bodies : rows; return q; }, eq: (k, v) => { asked.push([k, v]); return q; }, in: () => q, gt: (k, v) => { asked.push([k, v]); return q; }, order: () => q, limit: async () => ({ data: give }) }; return q; } });
  const open = (rows, extra = {}) => readCachedRecord(db(rows), "u1", { id: "o1", source: "gmail_hi", ...extra });
  const got = await open(thread);
  assert.deepEqual(got.later_on_thread.list, [
    { id: "o2", date: "2026-12-01T13:31:00Z", from: "Dana Okafor <dana@fixturecafe.example>", files: ["Bread Order_20261201_V1.xlsx"], begins: "Dear Robin, Kindly consider the attached as our order." },
    { id: "s1", date: "2026-12-01T20:43:00Z", from: "the person", begins: "Thanks, got it." },
  ], "each in its own words, with its files; no logo, no unsent draft");
  assert.deepEqual(got.files_replaced, { "Bread Order_20261201.xlsx": { newer_version: "Bread Order_20261201_V1.xlsx", sent: "2026-12-01T13:31:00Z", from: "Dana Okafor <dana@fixturecafe.example>", email_id: "o2", text: "Rye,25 Spelt,24" } });
  assert.ok(asked.some(([k, v]) => k === "received_at" && v === "2026-12-01T07:18:00.000Z") && asked.some(([k, v]) => k === "source" && v === "gmail_hi"), "after this email, in its own mailbox");
  assert.equal((await open([])).later_on_thread, undefined, "the newest says nothing");
  assert.equal((await open(thread, { offset: 5 })).later_on_thread, undefined, "once, on the first page");
  const long = Array.from({ length: 60 }, (_, i) => mail("n" + i, new Date(Date.UTC(2026, 11, 2, i)).toISOString(), i === 3 ? { attachments: [{ filename: "Prices.pdf" }] } : {}));
  const kept = (await open(long)).later_on_thread;
  assert.deepEqual([kept.emails, kept.list[0].id, kept.list.at(-1).id, kept.list.length], [60, "n3", "n59", 11], "the ones with files and the newest");
});

test("a file sent again is known by the name it keeps", () => {
  const same = [["Order_20261201.xlsx", "Order_20261201_V1.xlsx"], ["Order.pdf", "Order (2).pdf"], ["Order v1.pdf", "Order_final_v2.pdf"], ["Menu.docx", "Menu revised.docx"]];
  const apart = [["Order.pdf", "Order.xlsx"], ["Invoice_20261101.pdf", "Invoice_20261201.pdf"], ["Menu.pdf", "Prices.pdf"], ["Renew.pdf", "Re.pdf"], ["final.pdf", "copy.pdf"]];
  for (const [a, b] of same) assert.ok(behind.sameFile(a, b), a + " / " + b);
  for (const [a, b] of apart) assert.ok(!behind.sameFile(a, b), a + " / " + b);
});

test("a reply draft is told who was on the thread lately and is not on it", async () => {
  const on = (id, received_at, from, to, cc, more = {}) => ({ external_id: id, source: "gmail_hi", type: "email", received_at, from, to, cc, threadId: "t9", is_draft: "false", labels: ["INBOX"], ...more });
  const mails = [
    on("old", "2026-08-01T09:00:00Z", "Lee Longago <lee@fixturecafe.example>", "robin@sampleloaf.example", ""),
    on("a1", "2026-12-01T09:00:00Z", "Priya Okafor <priya@fixturecafe.example>", "robin@sampleloaf.example", '"Example, Lou" <lou@fixturecafe.example>, no-reply@fixturecafe.example'),
    on("a2", "2026-12-02T09:00:00Z", "Robin <robin.alias@sampleloaf.example>", "Priya Okafor <priya@fixturecafe.example>", "", { labels: ["SENT"] }),
    on("a3", "2026-12-20T09:00:00Z", "Dana Okafor <dana@fixturecafe.example>", "Robin <robin@sampleloaf.example>", ""),
  ];
  const db = { from: () => { let list = mails; const q = { then: (ok) => ok({ data: list, error: null }), eq: (k, v) => { const f = k.replace("data->>", ""); if (f !== "user_id") list = list.filter((r) => r[f] === v); return q; }, gt: (k, v) => { list = list.filter((r) => r[k] > v); return q; }, order: () => { list = [...list].reverse(); return q; } }; for (const k of ["select", "limit"]) q[k] = () => q; return q; } };
  const off = (messageId, draft) => behind.leftOff(db, "u1", { messageId, draft, own: ["robin@sampleloaf.example"] });
  const got = await off("a3", { to: "Dana Okafor <dana@fixturecafe.example>", cc: "nobody" });
  assert.deepEqual(got.also_on_thread.people, ["Priya Okafor <priya@fixturecafe.example> (last wrote on 2026-12-01)", "Example, Lou <lou@fixturecafe.example> (was copied on the email of 2026-12-01)"],
    "not the person under any of their addresses, a no-reply address, or someone from months ago");
  assert.match(got.also_on_thread.note, /otherwise say nothing about them\. Never add them unasked\.$/);
  assert.deepEqual(await off("a3", { to: "dana@fixturecafe.example, priya@fixturecafe.example", cc: "lou@fixturecafe.example" }), {}, "everyone is on it");
  assert.deepEqual(await off("gone", { to: "dana@fixturecafe.example" }), {});
  assert.match(handlers, /if \(toolInput && toolInput\.message_id && \/create\/\.test\(toolName\)\) \{[\s\S]{0,500}leftOff\(/, "in every mailbox, where a reply draft is made");
});

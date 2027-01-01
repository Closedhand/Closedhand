// A reply copies everyone else on the email, as Reply all does, in every
// mailbox, unless Closedhand is asked to answer the sender alone or names its
// own Cc. A reply drafted to the sender alone left three people off a
// supplier's order thread, the chat had said one of them was copied, and the
// card before sending named no Cc. Invented people and addresses only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const handlers = read("lib/tools/handlers.js");
const fnSrc = (name) => {
  const a = handlers.search(new RegExp(`(async )?function ${name}\\(`));
  return handlers.slice(a, handlers.indexOf("\n}\n", a) + 2);
};
const othersOnMail = new Function(fnSrc("othersOnMail") + "\nreturn othersOnMail;")();
const replyCc = new Function("othersOnMail", fnSrc("replyCc") + "\nreturn replyCc;")(othersOnMail);
const gmailFrom = async () => { throw new Error("not used"); };
const mailboxes = [];
const replyGoesTo = new Function("require", "ctx", "othersOnMail", fnSrc("replyGoesTo") + "\nreturn replyGoesTo;")(
  () => ({ addresses: require("../lib/self-send").addresses, ownAddresses: () => new Set(mailboxes) }), { activeUserStore: {} }, othersOnMail);
const sendHeadersFor = new Function("gmailFrom", "replyCc", "replyGoesTo", fnSrc("sendHeadersFor") + "\nreturn sendHeadersFor;")(gmailFrom, replyCc, replyGoesTo);

const ORDER = [
  { name: "Subject", value: "Spring stock list" },
  { name: "From", value: "Rosa Fixture <rosa@shop.example>" },
  { name: "To", value: "Sam Example <sam@mine.example>, \"Lee, Dana\" <dana@shop.example>" },
  { name: "Cc", value: "kit@shop.example; Mo Sample <mo@shop.example>, sam@mine.example" },
  { name: "Message-ID", value: "<order-1@shop.example>" },
];
const gApi = async (method, url) => {
  if (url.endsWith("/settings/sendAs")) return { sendAs: [{ sendAsEmail: "sam@mine.example", isPrimary: true }, { sendAsEmail: "hello@mine.example", verificationStatus: "accepted" }] };
  if (url.includes("/messages/m-1?")) {
    assert.match(url, /metadataHeaders=To&metadataHeaders=Cc/, "the original's To and Cc are read");
    return { payload: { headers: ORDER } };
  }
  throw new Error(`unexpected ${method} ${url}`);
};
const line = (lines, n) => (lines.find((l) => l.startsWith(`${n}: `)) || "").slice(n.length + 2);

test("everyone else on the email, less the person and whoever the reply goes to, names and commas kept", () => {
  assert.equal(othersOnMail(["Sam Example <sam@mine.example>, \"Lee, Dana\" <dana@shop.example>", "kit@shop.example; Mo Sample <mo@shop.example>, SAM@mine.example"], "Rosa Fixture <rosa@shop.example>", ["sam@mine.example"]),
    "\"Lee, Dana\" <dana@shop.example>, kit@shop.example, Mo Sample <mo@shop.example>");
  assert.equal(othersOnMail(["rosa@shop.example", ""], "rosa@shop.example", []), "", "nobody else, nobody copied");
  assert.equal(othersOnMail(["a@x.example, a@x.example"], "", []), "a@x.example", "once each");
});

test("a Gmail reply copies everyone else on the email; asked to, the sender alone or its own Cc", async () => {
  const all = await sendHeadersFor("gmail_reply", { message_id: "m-1", thread_id: "t-1" }, gApi);
  assert.equal(line(all.headerLines, "To"), "Rosa Fixture <rosa@shop.example>");
  assert.equal(line(all.headerLines, "Cc"), "\"Lee, Dana\" <dana@shop.example>, kit@shop.example, Mo Sample <mo@shop.example>", "never the person's own address");
  const alone = await sendHeadersFor("gmail_reply", { message_id: "m-1", thread_id: "t-1", reply_all: false }, gApi);
  assert.equal(line(alone.headerLines, "Cc"), "");
  const chosen = await sendHeadersFor("gmail_reply", { message_id: "m-1", thread_id: "t-1", cc: "kit@shop.example" }, gApi);
  assert.equal(line(chosen.headerLines, "Cc"), "kit@shop.example");
  // A reply given its recipients goes to them, as IMAP's does, and nobody it
  // goes to is copied too: a reply draft given two went to the sender alone.
  const given = await sendHeadersFor("gmail_reply", { message_id: "m-1", thread_id: "t-1", to: "Rosa Fixture <rosa@shop.example>, \"Lee, Dana\" <dana@shop.example>" }, gApi);
  assert.equal(line(given.headerLines, "To"), "Rosa Fixture <rosa@shop.example>, \"Lee, Dana\" <dana@shop.example>");
  assert.equal(line(given.headerLines, "Cc"), "kit@shop.example, Mo Sample <mo@shop.example>");
  assert.match(line(given.headerLines, "In-Reply-To"), /order-1@shop\.example/, "still a reply in its thread");
  assert.match(fnSrc("createGmailDraft"), /return \{ draftId: draft\.id, messageId: draft\.message\?\.id, threadId: draft\.message\?\.threadId \|\| threadId \|\| null, to: header\("To"\), cc: header\("Cc"\) \};/, "and the draft says who it went to");
});

// A follow-up to a customer was addressed to the person, who had sent the mail
// it answered from another of their mailboxes, the customer only copied (2026-12-21).
test("a follow-up to a mail they sent themselves goes to the people they sent it to", async () => {
  const own = async () => ["hello@mine.example"];
  mailboxes.push("sam@mine.example");
  try {
    assert.equal(await replyGoesTo("", "Sam Example <sam@mine.example>", "Rosa Fixture <rosa@shop.example>", own), "Rosa Fixture <rosa@shop.example>", "sent from another mailbox of theirs");
    assert.equal(await replyGoesTo("sam@mine.example", "Sam Example <sam@mine.example>", "Rosa Fixture <rosa@shop.example>, hello@mine.example", own), "Rosa Fixture <rosa@shop.example>", "given as the sender, too");
    assert.equal(await replyGoesTo("", "Rosa Fixture <rosa@shop.example>", "sam@mine.example", own), "Rosa Fixture <rosa@shop.example>", "anyone else's mail: its sender");
    assert.equal(await replyGoesTo("dana@shop.example", "sam@mine.example", "rosa@shop.example", own), "dana@shop.example", "whoever it is given");
    assert.equal(await replyGoesTo("", "sam@mine.example", "sam@mine.example", own), "sam@mine.example", "a note to themselves stays one");
  } finally { mailboxes.length = 0; }
  assert.match(fnSrc("replyRecipients"), /await replyGoesTo\(input\.to, m\.from/); assert.match(fnSrc("createImapDraft"), /to = await replyGoesTo\(to, orig\.from, orig\.to,/);
  assert.match(fnSrc("createOutlookDraft"), /\|\| await outlookFollowUpTo\(msApi, input\)\);/);
});

test("Outlook and other mail copy the same people the same way", async () => {
  const outlookAddresses = (list) => (list || []).map((r) => r.emailAddress?.address).filter(Boolean).join(", ");
  const outlookReplyCc = new Function("replyCc", "outlookAddresses", "ownAddresses", fnSrc("outlookReplyCc") + "\nreturn outlookReplyCc;")(replyCc, outlookAddresses, async () => ["sam@mine.example"]);
  const msApi = async (method, url) => {
    assert.match(url, /\$select=from,toRecipients,ccRecipients/);
    return { from: { emailAddress: { address: "rosa@shop.example" } }, toRecipients: [{ emailAddress: { address: "sam@mine.example" } }, { emailAddress: { address: "dana@shop.example" } }], ccRecipients: [{ emailAddress: { address: "kit@shop.example" } }] };
  };
  assert.equal(await outlookReplyCc(msApi, { message_id: "o-1" }), "dana@shop.example, kit@shop.example");
  assert.equal(await outlookReplyCc(msApi, { message_id: "o-1", reply_all: false }), "");
  assert.equal(await outlookReplyCc(msApi, { message_id: "o-1", to: "rosa@shop.example, dana@shop.example" }), "kit@shop.example", "whoever it is given to is not copied as well");
  assert.match(fnSrc("createOutlookDraft"), /\.\.\.\(replyTo \? \{ toRecipients: outlookRecipients\(replyTo\) \} : \{\}\),/, "and an Outlook reply draft goes to them");
  const create = fnSrc("createOutlookDraft");
  assert.match(create, /const replyCcList = input\.message_id \? await outlookReplyCc\(msApi, input\) : "";/);
  assert.match(create, /\.\.\.\(replyCcList \? \{ ccRecipients: outlookRecipients\(replyCcList\) \} : \{\}\),/, "set on the reply draft");
  assert.match(fnSrc("createImapDraft"), /cc = await replyCc\(input, \[orig\.to, orig\.cc\], to, \(\) => ownAddresses\("reply_to_mail"\)\);/);
  assert.match(handlers, /const to = await replyGoesTo\(toolInput\.to, orig\.from, orig\.to, \(\) => ownAddresses\("reply_to_mail"\)\);\n\s*const cc = await replyCc\(toolInput, \[orig\.to, orig\.cc\], to, \(\) => ownAddresses\("reply_to_mail"\)\);/, "a reply sent straight away too");
  for (const tool of ["gmail_create_draft", "outlook_create_draft", "create_mail_draft"]) {
    const at = handlers.indexOf(`case "${tool}": {`);
    assert.match(handlers.slice(at, handlers.indexOf('\n    case "', at + 10)), /cc: (result|d|r)\.cc \|\| "nobody"/, `${tool} says who is copied`);
  }
  const defs = read("lib/tools/definitions.js");
  for (const tool of ["reply_to_mail", "create_mail_draft", "gmail_reply", "gmail_create_draft", "outlook_reply", "outlook_create_draft"]) {
    const at = defs.indexOf(`name: "${tool}",`);
    assert.match(defs.slice(at, defs.indexOf('    name: "', at + 10)), /reply_all: \{ type: "boolean", description: "A reply copies everyone else on the email, as Reply all does\. Set false to answer the sender alone\." \},/, tool);
  }
});

test("the question before sending names who is copied, a reply's included", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /facts\.push\(\["URL", block\.input\.url\], \["To", block\.input\.to\], \["Cc", block\.input\.cc\], \["Invites", block\.input\.attendees\]\);/);
  assert.match(engine, /if \(needsConfirmation && \/\^\(gmail_reply\|outlook_reply\|reply_to_mail\)\$\/\.test\(block\.name\)\) \{\n\s*try \{ const r = await require\("\.\/tools\/handlers"\)\.replyRecipients\(block\.name, block\.input\); if \(r\.to\) block\.input\.to = r\.to; if \(r\.cc\) block\.input\.cc = r\.cc; \}/);
  assert.match(read("lib/send-gate.js"), /const fields = \[\["To", i\.to\], \["Cc", i\.cc\], \["From", i\.from \|\| i\.account\], \["Subject", i\.subject\]\];/);
  assert.match(read("lib/agents.js"), /if \(d && !d\.error\) \{ if \(d\.to\) pendingSend\.input\.to = d\.to; if \(d\.cc\) pendingSend\.input\.cc = d\.cc; \}/);
});

// Nothing asked about is cut short: an email shown to "Could you confirm t..."
// was sent unseen to its end, and later written out again from the card with
// its last line guessed.
test("the question before sending shows all of what goes, never cut short", () => {
  process.env.CTX_STRICT = "off";
  const body = "Hi Rosa,\n\n" + "Thanks for the order, received. ".repeat(40) + "\n\nCan you check the delivery address hasn't changed?\n\nBest,\nSam";
  const q = require("../lib/send-gate").mailSendQuestion("gmail_reply", { to: "rosa@shop.example", cc: "dana@shop.example", body });
  assert.ok(q.includes(require("../lib/chat-format").quote(body)), "the whole body, as a quote");
  assert.match(q, /\*\*Cc:\*\* dana@shop\.example/);
  assert.doesNotMatch(q, /\.\.\.$/m);
  const engine = read("lib/engine.js");
  assert.match(engine, /quoted: typeof block\.input\.body === "string" \? block\.input\.body : null, extra: \[warned\], reply: CONFIRM \}\);/);
  assert.match(engine, /facts\.push\(\["Content", String\(bodyStr\)\]\);/);
  assert.match(engine, /if \(input\.description\) lines \+= `\*\*Description:\*\* \$\{String\(input\.description\)\}\\n`;/);
  assert.doesNotMatch(engine, /`\$\{k\}: \$\{typeof v === "string" \? v : JSON\.stringify\(v\)\}`\.slice\(/, "a connected tool's arguments in full");
  const spend = read("lib/spend-guard.js");
  assert.doesNotMatch(spend, /String\(page\.title\)\.slice\(0, 60\)|\.slice\(0, 4\)\.join/, "the page and every amount on it");
});

// What was just sent is in the synced mail within seconds, so the next
// message can pass it on word for word: a minute after sending, Closedhand
// could not find a reply it had sent and wrote it out again from its card.
test("the mailbox a message went from is synced straight after the send", async () => {
  const sync = read("lib/services/data-sync.js");
  const at = sync.indexOf("async function syncMailboxNow(");
  const synced = [];
  const syncMailboxNow = new Function("require", "listGoogleAccounts", "listMicrosoftAccounts", "syncGmail", "syncOutlookMail", "withTimeout",
    sync.slice(at, sync.indexOf("\n}\n", at) + 2) + "\nreturn syncMailboxNow;")(
    (m) => (m === "./google" ? { resolveGoogleAccount: (s, a) => (a ? "google_extra_shop" : "google") } : { resolveMicrosoftAccount: () => "microsoft" }),
    () => [{ serviceKey: "google", slug: "", primary: true }, { serviceKey: "google_extra_shop", slug: "shop", primary: false }],
    () => [{ serviceKey: "microsoft", slug: "", primary: true }],
    async (...a) => { synced.push(["gmail", ...a.slice(2)]); },
    async (...a) => { synced.push(["outlook", ...a.slice(2)]); },
    (p) => p);
  await syncMailboxNow("u1", {}, "gmail", "hello@shop.example");
  await syncMailboxNow("u1", {}, "gmail", null);
  await syncMailboxNow("u1", {}, "outlook", null);
  assert.deepEqual(synced, [["gmail", "google_extra_shop", "gmail_shop"], ["gmail"], ["outlook"]], "the account it went from, and only that one");
  assert.match(fnSrc("sendGmailDraft"), /syncSentSoon\("gmail", account\);/);
  assert.match(fnSrc("sendOutlookDraft"), /syncSentSoon\("outlook", account\);/);
  for (const tool of ["gmail_send", "gmail_reply"]) {
    const c = handlers.indexOf(`case "${tool}": {`);
    assert.match(handlers.slice(c, handlers.indexOf('\n    case "', c + 10)), /syncSentSoon\("gmail", toolInput\.account\);/, tool);
  }
});

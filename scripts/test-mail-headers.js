// A name, subject or file name in any alphabet arrives as it was written. A
// Japanese name on a Gmail reply once arrived as "é»’è¶Š": the headers were
// sent as they were, and headers hold ASCII alone. Read back here by another
// mail reader where one is installed. Invented people only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { headerLine, setHeader, splitHeaders, addAttachmentParts, removeAttachmentParts, attachmentNames } = require("../lib/gmail-draft");
const handlers = fs.readFileSync(path.join(__dirname, "../lib/tools/handlers.js"), "utf8");
const from = handlers.indexOf("function buildGmailRaw(");
const buildGmailRaw = new Function("require", handlers.slice(from, handlers.indexOf("\n}\n", from) + 2) + "\nreturn buildGmailRaw;")((f) => require(f === "../gmail-draft" ? "../lib/gmail-draft" : f));
let simpleParser = null;
for (const at of ["mailparser", "../webapp/node_modules/mailparser"]) try { simpleParser ||= require(at).simpleParser; } catch (_) { /* not installed here */ }

const people = '"佐藤 花子" <hanako@school.test>, Zoë O\'Brien <zoe@harbour.test>, "Reed, Tom" <tom@harbour.test>, ann@harbour.test';
const subject = "Re: 入学についてのお問い合わせ、ありがとうございます – été 2027 🌸 and a good deal more to say so that it is long";
const file = { fileName: "願書 (été's).pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF invented") };
const lines = ["From: \"José Núñez\" <jose@harbour.test>", "To: " + people, "Cc: Łukasz <lukasz@harbour.test>", "Subject: " + subject, "In-Reply-To: <a@b.test>"];

test("every header is ASCII, in lines short enough, and an ASCII one is left as it was", () => {
  for (const raw of [buildGmailRaw(lines, "Hello", []), buildGmailRaw(lines, "Hello", [file])].map((r) => Buffer.from(r, "base64url").toString("utf8"))) {
    assert.doesNotMatch(raw, /[^\x00-\x7f]/);
    for (const l of raw.split("\r\n")) assert.ok(!/=\?/.test(l) || l.length < 140, l);
    for (const w of raw.match(/=\?[^\s]*\?=/g)) assert.ok(w.length <= 75, w);
  }
  assert.equal(headerLine("To", '"Reed, Tom" <tom@harbour.test>'), 'To: "Reed, Tom" <tom@harbour.test>');
  assert.equal(headerLine("Subject", "Hi\r\nBcc: other@harbour.test"), "Subject: Hi Bcc: other@harbour.test", "a line break starts no header of its own");
  const to = headerLine("To", people);
  for (const a of ["<hanako@school.test>", "<zoe@harbour.test>", '"Reed, Tom" <tom@harbour.test>', "ann@harbour.test"]) assert.ok(to.includes(a), "addresses stay readable: " + a);
});

test("a draft edited in place takes them too, and a file by such a name comes off again", () => {
  let raw = "To: a@b.test\r\nSubject: x\r\nContent-Type: text/plain\r\n\r\nHello";
  raw = setHeader(setHeader(raw, "To", people), "Subject", "Costs $& and $1 – déjà vu");
  assert.doesNotMatch(raw, /[^\x00-\x7f]/);
  const again = setHeader(raw, "To", "ann@harbour.test");
  assert.match(splitHeaders(again).headers, /^To: ann@harbour\.test\r\nSubject: /, "the folded lines go with the header they were part of");
  const held = addAttachmentParts(raw, [file]);
  assert.doesNotMatch(held, /[^\x00-\x7f]/);
  assert.deepEqual(attachmentNames(held), [file.fileName]);
  assert.deepEqual(removeAttachmentParts(held, [file.fileName]).removed, [file.fileName]);
  const gmails = held.replace(/filename\*=[^\r\n]*/, `filename="=?UTF-8?B?${Buffer.from("願書").toString("base64")}?= =?UTF-8?Q?_=C3=A9t=C3=A9.pdf?="`);
  assert.deepEqual(attachmentNames(gmails), ["願書 été.pdf"], "as Gmail itself writes one");
});

test("another mail reader reads back what was written", { skip: !simpleParser && "mailparser is not installed" }, async () => {
  const mail = await simpleParser(Buffer.from(buildGmailRaw(lines, "こんにちは", [file]), "base64url"));
  assert.deepEqual(mail.to.value.map((p) => [p.name, p.address]), [["佐藤 花子", "hanako@school.test"], ["Zoë O'Brien", "zoe@harbour.test"], ["Reed, Tom", "tom@harbour.test"], ["", "ann@harbour.test"]]);
  assert.deepEqual([mail.from.value[0].name, mail.cc.value[0].name, mail.subject, mail.text.trim()], ["José Núñez", "Łukasz", subject, "こんにちは"]);
  assert.deepEqual([mail.attachments[0].filename, mail.attachments[0].content.toString()], [file.fileName, "%PDF invented"]);
});

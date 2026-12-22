// A reply that ends asking the person to pick from a few named options marks
// them on a last line (lib/choices.js). The mark never reaches anyone: the turn
// takes it out, and linked WhatsApp shows the options as a poll, headed by the
// reply's question, whose vote is answered as if the option were typed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const choices = require("../lib/choices");

test("the mark comes out of the reply, and its options are two to four short ones", () => {
  assert.deepEqual(choices.take("Two chases is enough.\n\nLeave it, or add a short third?\n\n[[choices: Leave it | Add a short third]]"),
    { text: "Two chases is enough.\n\nLeave it, or add a short third?", options: ["Leave it", "Add a short third"] });
  assert.deepEqual(choices.take("Which?\n[[Choices:  Friday delivery |Saturday collection|Friday delivery ]]  "), { text: "Which?", options: ["Friday delivery", "Saturday collection"] }, "none twice");
  assert.deepEqual(choices.take("Which?\n[[choices: only one]]"), { text: "Which?", options: null }, "one is no choice, and the mark still goes");
  assert.equal(choices.take("Which?\n[[choices: a | b | c | d | e]]").options, null, "five is too many for a poll");
  assert.equal(choices.take(`Which?\n[[choices: ${"x".repeat(101)} | b]]`).options, null);
  assert.deepEqual(choices.take("No choices here [[next]] at all."), { text: "No choices here [[next]] at all.", options: null });
  const files = { text: "x", files: [] };
  assert.equal(choices.take(files).text, files, "anything but words goes as it came");
  assert.equal(choices.take(null).text, null);
});

test("the question a reply ends on heads the poll, taken out of the words", () => {
  assert.deepEqual(choices.lastQuestion("My mistake was the time.\n\nWant me to leave it now - two chases is enough - or add a short third?"),
    { text: "My mistake was the time.", question: "Want me to leave it now - two chases is enough - or add a short third?" });
  assert.deepEqual(choices.lastQuestion("Done. Shall I send the £7.26 one?"), { text: "Done.", question: "Shall I send the £7.26 one?" });
  assert.deepEqual(choices.lastQuestion("Shall I send it?"), { text: "Shall I send it?", question: null }, "a reply that is only its question keeps it");
  assert.deepEqual(choices.lastQuestion("Done! Which one, e.g. the red?"), { text: "Done! Which one, e.g. the red?", question: null }, "no question cut in two");
  assert.deepEqual(choices.lastQuestion("No question here."), { text: "No question here.", question: null });
});

test("a vote names the option it chose by the SHA-256 of its words", () => {
  const hash = (o) => crypto.createHash("sha256").update(o).digest();
  assert.equal(choices.chosen(["Leave it", "Add a short third"], [hash("Add a short third")]), "Add a short third");
  assert.equal(choices.chosen(["Leave it", "Add a short third"], []), null, "a vote taken back");
});

// Measured with prompt-probes choices_* on WhatsApp, 5 runs each. Every
// written answer marks the pick that holds up what it would do next: which of
// two Sams to message, which of two slots to confirm, the recipe for
// whichever dinner they pick. Asked for ideas for a Saturday special, 0 of 5
// across two runs, where the line before this one marked 2 of 2. Asked for a
// few haircut times, which nothing waits on, it still marks some (4 of 5, then
// 1 of 5); a line saying options they only weigh up stay words "even when you
// offer more once they choose" marked 2 of 4 and was not kept. The turn once
// also dropped a poll unless the reply ended on a question; replies that ask
// and then say what they will do ("Morning or afternoon? I'll put it in for
// whatever you pick") lost theirs, so every marked pick shows.
test("the chat apps tell the LLM how to mark options to pick from, and the web chat does not", () => {
  const { presentationFor } = require("../lib/response-presentation");
  assert.match(presentationFor("whatsapp_linked"), /Only when you can't act until they pick one of two to four named options \(which slot to book, which Sam to message; not a yes or no\), end asking which, with \[\[choices: first \| second\]\] as the last line, a poll they tap\. Times or ideas offered for them to weigh up stay words; nothing else you write becomes a button\./);
  assert.match(presentationFor("telegram"), /pick one of two to four named options \(which slot to book, which Sam to message; not a yes or no\), end asking which, with \[\[choices: first \| second\]\] as the last line, buttons they tap/);
  assert.doesNotMatch(presentationFor("web"), /choices/, "nowhere else shows them");
});

test("no mark leaves a turn or a message sent on its own, nor shows while the reply is written", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /const picking = require\("\.\/choices"\)\.take\(finalText\);\n\s*finalText = picking\.text;\n\s*if \(picking\.options && typeof opts\.onChoices === "function"\)/);
  assert.match(engine, /const said = await ask\(userId, userMessage, fileData, chatId, false, turnOpts\);\n\s*const reply = typeof said === "string" \? require\("\.\/choices"\)\.take\(said\)\.text : said;/);
  assert.match(read("lib/messaging.js"), /noEmDashes\(require\("\.\/choices"\)\.take\(message\)\.text\)/);
  const { shownSoFar } = require("../lib/reply-as-written");
  assert.equal(shownSoFar("Friday or Saturday?\n\n[[choices: Friday | Sat"), "Friday or Saturday?");
  assert.equal(shownSoFar("Friday or Saturday?\n\n[[choi"), "Friday or Saturday?");
  assert.match(read("webapp/views/index.html"), /\.replace\(\/\^\[ \\t\]\*\\\[\\\[choices:\[\^\\n\]\*\$\/gim, ''\)/, "nor in the web chat");
});

test("linked WhatsApp sends the options as a poll after the reply, and a vote answers as the option", () => {
  const wa = read("lib/platforms/whatsapp-linked.js");
  assert.match(wa, /onChoices\(options\) \{ work\.choices = options; \},/);
  assert.match(wa, /const asked = work\.choices && last\.text \? require\("\.\.\/choices"\)\.lastQuestion\(last\.text\) : null;\n\s*if \(asked\) last\.text = asked\.text;/);
  assert.match(wa, /await polled\(asked && asked\.question\);/);
  assert.match(wa, /try \{ await sendPoll\(question, work\.choices\); \}\n\s*catch \(err\) \{\n\s*console\.error\("\[wa-linked\] poll not sent:", err\.message\);\n\s*if \(question\) await sayInSelfChat\(question\);/, "a poll that cannot go leaves the question in words");
  assert.match(wa, /poll: \{ name: `\\u270A \$\{question \|\| "Tap one"\}`, values: options, selectableCount: 1, messageSecret: secret \}/);
  assert.match(wa, /if \(m\.pollUpdateMessage\) \{ if \(isSelfJid\(jid\)\) await voteFrom\(m\.pollUpdateMessage\); continue; \}/);
  assert.match(wa, /b\.decryptPollVote\(update\.vote, \{ pollEncKey: Buffer\.from\(poll\.secret, "base64"\), pollCreatorJid, pollMsgId: pollKey\.id, voterJid \}\)/);
  assert.match(wa, /if \(!poll\?\.secret \|\| !update\.vote\) return;/, "the first vote is the answer");
  // A vote is a turn of the chat's own, as typing is: run outside one, it
  // read no settings ("Choose a chat model in Settings.") and was taken for
  // the web chat, so its words came back into the chat.
  assert.match(wa, /taps\.drop\(pollKey\.id\);\n\s*await answerAs\(\{ remoteJid: _selfJid, fromMe: true, id: pollKey\.id \}, option\);/);
  assert.match(wa, /await answerAs\(key, taps\.asReply\(card\.card \|\| card\.asked\?\.text\)\);/, "a 👍 on a card the same way, as a reply to that card");
  assert.match(wa, /function answerAs\(key, text\) \{\n\s*return inSelfChatTurn\(async \(userId\) => \{[\s\S]{0,200}await work\.reply\(await queuedAsk\(userId, text, null, _selfJid, work\.opts\)\);[\s\S]{0,200}\}, \{ text, platform: "whatsapp_linked", chatId: _selfJid, ref: key \}\);/);
  assert.equal((wa.match(/queuedAsk\(_ownerUserId/g) || []).length, 0, "every turn from a tap runs in the chat's own");
});

test("a poll's vote is read with the library's own decryption, as WhatsApp seals it", () => {
  // Sealed the way WhatsApp seals a vote, so a change in the library shows here.
  let b;
  try { b = require("@whiskeysockets/baileys"); } catch (_) { return; } // CI's unit job has no packages
  const secret = crypto.randomBytes(32), pollMsgId = "3EB0POLL", me = "447700900123@s.whatsapp.net";
  const sign = Buffer.concat([Buffer.from(pollMsgId), Buffer.from(me), Buffer.from(me), Buffer.from("Poll Vote"), Buffer.from([1])]);
  const key0 = crypto.createHmac("sha256", Buffer.alloc(32)).update(secret).digest();
  const decKey = crypto.createHmac("sha256", key0).update(sign).digest();
  const vote = b.proto.Message.PollVoteMessage.encode({ selectedOptions: [crypto.createHash("sha256").update("Friday delivery").digest()] }).finish();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", decKey, iv);
  cipher.setAAD(Buffer.from(`${pollMsgId}\u0000${me}`));
  const encPayload = Buffer.concat([cipher.update(vote), cipher.final(), cipher.getAuthTag()]);
  const read = b.decryptPollVote({ encPayload, encIv: iv }, { pollEncKey: secret, pollCreatorJid: me, pollMsgId, voterJid: me });
  assert.equal(choices.chosen(["Friday delivery", "Saturday collection"], read.selectedOptions), "Friday delivery");
});

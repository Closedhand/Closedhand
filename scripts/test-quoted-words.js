// Words that go to someone (an email, a message) show as a quote on every
// chat, apart from what Closedhand says about them; a card asking for a yes
// has bold labels and its warnings under a heading; and on WhatsApp a 👍 on
// the card waiting for a yes answers yes.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { quote, formatWhatsApp } = require("../lib/chat-format");

const EMAIL = "Hi Rosa,\n\nThe rye order is confirmed for Friday.\nDelivery by 7am.\n\nThanks,\nSam";

test("a quote is each paragraph as \"> \" lines, with a plain blank line between", () => {
  assert.equal(quote(EMAIL), "> Hi Rosa,\n\n> The rye order is confirmed for Friday.\n> Delivery by 7am.\n\n> Thanks,\n> Sam");
  assert.equal(quote("  One line \r\n"), "> One line");
  assert.doesNotMatch(quote("A\n\n\n\nB"), /^>\s*$/m, "no line is a lone >");
});

test("WhatsApp gets a quote it can draw, whoever wrote it", () => {
  assert.equal(formatWhatsApp("> Hi Rosa,\n>\n> Thanks"), "> Hi Rosa,\n\n> Thanks", "a lone > is the blank line it stands for");
  assert.equal(formatWhatsApp(">Hi Rosa"), "> Hi Rosa");
  assert.equal(formatWhatsApp("**To:** rosa@shop.example\n\n> Hi"), "*To:* rosa@shop.example\n\n> Hi");
  const wa = read("lib/platforms/whatsapp-linked.js");
  const stamp = new Function(wa.match(/function stamp\(name, text\) \{[\s\S]*?\n\}/)[0] + " return stamp;")();
  assert.equal(stamp("Pete", "> Hi Rosa"), "\u270A *Pete:*\n> Hi Rosa", "a quote opening a message starts on its own line");
  assert.equal(stamp("Pete", "- one\n- two"), "\u270A *Pete:*\n- one\n- two");
  assert.equal(stamp("Pete", "Done."), "\u270A *Pete:* Done.");
  const { quoteOf } = require("../lib/whatsapp-quote");
  const quoted = (text) => quoteOf({ extendedTextMessage: { contextInfo: { quotedMessage: { conversation: text } } } }, new Set());
  assert.equal(quoted("\u270A *Pete:*\n> Hi Rosa").who, "Closedhand", "still known as Closedhand's own");
  assert.equal(quoted("\u270A *Pete:*\n> Hi Rosa").text, "> Hi Rosa");
});

test("the web chat draws a quote as one block, its paragraphs kept", () => {
  const page = read("webapp/views/index.html");
  const start = page.indexOf("  function formatReply(text) {");
  const box = { CODE_COPY: "<button class=\"code-copy\"></button>" };
  vm.runInNewContext(page.slice(start, page.indexOf("\n  }\n", start) + 4) + "\nthis.formatReply = formatReply;", box);
  assert.equal(box.formatReply("**To:** rosa@shop.example\n\n" + quote(EMAIL) + "\n\nReply \"yes\" to confirm."),
    "<strong>To:</strong> rosa@shop.example<br>"
    + "<blockquote class=\"reply-quote\">Hi Rosa,<br><br>The rye order is confirmed for Friday.<br>Delivery by 7am.<br><br>Thanks,<br>Sam</blockquote>"
    + "Reply &quot;yes&quot; to confirm.", "a block needs no break after it");
  assert.equal(box.formatReply("> <b>x</b>"), "<blockquote class=\"reply-quote\">&lt;b&gt;x&lt;/b&gt;</blockquote>", "nothing in a quote becomes markup");
  // A card's command or code (lib/confirm-card.js fence), as written, beside the same rule.
  const card = require("../lib/confirm-card").shape({ title: "Create this file", code: "rm -rf ~/old <b>\n  ls", reply: 'Reply "yes" to go ahead, or "no" to leave it.' });
  // With Copy at its corner, the message's own copy button.
  assert.match(page, /var CODE_COPY = '<button type="button" class="msg-tool code-copy" title="Copy" aria-label="Copy">' \+ COPY_ICON \+ '<\/button>';/);
  assert.equal(box.formatReply(card), "<strong>Create this file</strong><br><div class=\"reply-code-box\"><pre class=\"reply-code\">rm -rf ~/old &lt;b&gt;\n  ls</pre><button class=\"code-copy\"></button></div>Reply &quot;yes&quot; to go ahead, or &quot;no&quot; to leave it.");
  assert.match(page, /\.message\.bot \.reply-code \{ margin: 0\.5rem 0; padding: 0\.125rem 0 0\.125rem 0\.75rem; border-left: 0\.1875rem solid rgba\(var\(--fg-rgb\),0\.22\); font: 0\.8125rem\/1\.5 ui-monospace, Menlo, monospace; white-space: pre-wrap;/);
  assert.match(page, /\.message\.bot \.reply-quote \{ margin: 0\.5rem 0; padding: 0\.125rem 0 0\.125rem 0\.75rem; border-left: 0\.1875rem solid rgba\(var\(--fg-rgb\),0\.22\);/);
  // Shown whole: the reply box's own two-line quote once shared the class,
  // and a draft quoted in a reply ended in "…" (2026-12-10).
  for (const rule of page.match(/[^{}]*\.reply-quote\b[^{}]*\{[^}]*\}/g) || []) assert.doesNotMatch(rule, /line-clamp|overflow: hidden/, rule.trim().slice(0, 60));
});

test("Telegram draws a quote as its own, and a long one opens when tapped", () => {
  const { telegramHtml } = require("../lib/telegram-in-app");
  assert.equal(telegramHtml(quote(EMAIL)), "<blockquote>Hi Rosa,\n\nThe rye order is confirmed for Friday.\nDelivery by 7am.\n\nThanks,\nSam</blockquote>");
  assert.match(telegramHtml(quote("word ".repeat(100))), /^<blockquote expandable>word/);
  assert.match(telegramHtml(quote("a\nb\nc\nd\ne\nf\ng")), /^<blockquote expandable>/, "past six lines");
  assert.equal(telegramHtml("I'd say 5 > 3"), "I'd say 5 &gt; 3", "a > inside a line is not a quote");
});

// Measured with prompt-probes quote_* on WhatsApp and the web chat: words to
// send were quoted in 1 of 14 written answers without the line, 13 of 13 with
// it, and a plain answer had no quote either way.
test("the LLM is told to quote words to send or someone else's, apart from its own", () => {
  assert.match(require("../lib/response-presentation").sharedPresentation(), /Words for them to send, or that someone else wrote, go as a quote \(> before each line\), apart from your own\./);
});

test("the cards before a send show the words that go as a quote, under bold labels", () => {
  const gate = require("../lib/send-gate");
  const mail = gate.mailSendQuestion("gmail_send", { to: "rosa@shop.example", subject: "Rye", body: EMAIL });
  assert.equal(mail, `**Send this email**\n\n**To:** rosa@shop.example\n**Subject:** Rye\n\n${quote(EMAIL)}\n\nReply "yes" to send it, or "no" to skip it.`);
  assert.equal(gate.whatsappSendQuestion({ body: "On my way" }, "Rosa"), '**Send this WhatsApp message**\n\n**To:** Rosa\n\n> On my way\n\nReply "yes" to send it, or "no" to skip it.');
  assert.match(require("../lib/claims-check").renderWarnings([{ claim: "Friday 5 December", because: "5 December is a Saturday." }]), /^\n\*\*Check before you say yes\*\*\n- The message says "Friday 5 December"\./);
  assert.match(read("lib/send-preview.js"), /quoted: shown\.text, extra: \[files, changed\]/);
  const engine = read("lib/engine.js");
  // What it does in bold, the lines about it, the words, then the warnings and the question.
  assert.match(engine, /confirmSummary = shape\(\{ title: `\$\{friendlyNames\[block\.name\] \|\| block\.name\}\$\{shownName \? `: \$\{shownName\}` : ""\}`, fields: facts,\n\s*quoted: typeof block\.input\.body === "string" \? block\.input\.body : null, extra: \[warned\], reply: CONFIRM \}\);/);
  const card = engine.slice(engine.indexOf("const shownName = eventNow ? eventNow.title"), engine.indexOf("quoted: typeof block.input.body"));
  assert.doesNotMatch(card, /confirmSummary \+=/, "every line goes through the one card shape");
});

test("on WhatsApp a 👍 on the card waiting for a yes answers yes, and on no other", () => {
  const wa = read("lib/platforms/whatsapp-linked.js");
  const ASK_YES = new Function(wa.match(/const ASK_YES = .*;/)[0] + " return ASK_YES;")();
  const ask = (t) => t.replace(ASK_YES, 'React 👍 or reply "yes" to $1, or "no" to $2.');
  assert.equal(ask('Reply "yes" to confirm or "no" to cancel.'), 'React 👍 or reply "yes" to confirm, or "no" to cancel.');
  assert.equal(ask('**3 things to do**\n\n1. A\n\nReply "yes" to do all 3, or "no" to cancel them.'), '**3 things to do**\n\n1. A\n\nReact 👍 or reply "yes" to do all 3, or "no" to cancel them.');
  assert.equal(ask('**Send this email**\n\nReply "yes" to send it, or "no" to skip it.'), '**Send this email**\n\nReact 👍 or reply "yes" to send it, or "no" to skip it.');
  // A payment, or trusting a site from now on, takes the word itself.
  assert.match(wa, /if \(!ASK_YES\.test\(String\(message \|\| ""\)\)\) return \{ message, waiting: null \};/);
  // Only a card that waits, the one this message carries: a /clear or bug
  // report question sent meanwhile is not it, nor a payment or a site to trust.
  assert.match(wa, /const titleOf = \(q\) => String\(q\.card \|\| q\.asked\?\.text \|\| ""\)\.split\("\\n"\)\[0\]\.trim\(\);\n\s*const waiting = require\("\.\.\/open-questions"\)\.of\(ctx, _ownerUserId\)\.filter\(\(q\) => !q\.spend && !q\.outbound && q\.kind !== "sign_in"\)\n\s*\.reverse\(\)\.find\(\(q\) => titleOf\(q\) && String\(message\)\.includes\(titleOf\(q\)\)\) \|\| null;\n\s*if \(!waiting\) return \{ message, waiting: null \};/);
  assert.match(read("lib/engine.js"), /    asked\.card = card;\n/);
  assert.match(read("lib/spend-guard.js"), /    card: verdict\.card,\n/);
  // The message carrying it is kept on what waits, sent or the live message changed into it.
  assert.match(wa, /function noteAsked\(waiting, sentId\) \{\n\s*if \(!waiting \|\| !sentId\) return;\n\s*waiting\.cardRef = sentId;\n\s*keepAsked\(sentId\);/);
  assert.match(wa, /const asked = askShown\(message\);\n\s*const text = stamp\(await botName\(\), require\("\.\.\/chat-format"\)\.formatWhatsApp\(require\("\.\.\/page-links"\)\.absolutePageLinks\(asked\.message, base\)\)\);\n\s*const chunks =/);
  assert.match(wa, /const asked = askShown\(message\);\n\s*const text = stamp\(await botName\(\), require\("\.\.\/chat-format"\)\.formatWhatsApp\(require\("\.\.\/page-links"\)\.absolutePageLinks\(asked\.message, base\)\)\);\n\s*if \(text\.length > 4000\)/);
  // Only that message: the yes goes the way a typed one does, through the one chokepoint.
  // As a reply to that card saying yes would, in the chat's own turn (test-choices),
  // so with several questions waiting it answers that card (test-open-questions).
  assert.match(wa, /const card = require\("\.\.\/open-questions"\)\.of\(ctx, _ownerUserId\)\.find\(\(q\) => q\.cardRef === key\.id\);\n\s*if \(card\) \{\n[^\n]*\n[^\n]*\n\s*await answerAs\(key, `\[replying to Closedhand's message: "\$\{said\}"\]\\nyes`\);\n\s*return true;/);
  assert.match(wa, /if \(_askedOn\.has\(key\.id\)\) \{ await sayInSelfChat\("That one isn't waiting for a yes any more, so nothing was done just now\. Ask again if you still want it\."\); return true; \}/);
  // Kept across restarts: a 👍 on a card from before an update once got nothing.
  assert.match(wa, /const _askedOn = new Set\(\(\(\) => \{ try \{ return JSON\.parse\(fs\.readFileSync\(ASKED_FILE, "utf8"\)\); \} catch \{ return \[\]; \} \}\)\(\)\);/);
  assert.match(wa, /emoji\.startsWith\("\\u\{1F44D\}"\) && !\(await yesFromCard\(m\.reactionMessage\.key\)\)\) await sendFromCard\(m\.reactionMessage\.key\);/);
});

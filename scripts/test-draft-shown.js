// A mail draft made or changed in a turn is shown whole after the reply, as
// the mailbox read it back, so a plain "send" after it goes in one step. Told
// only that it was rewritten and saved, the person opened their drafts to see
// what would go and came back to say send.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
// What counts as a yes, as the chat reads it (lib/confirmation.js loads packages Checks does not install).
require.cache[require.resolve("../lib/confirmation")] = { id: "confirmation", loaded: true, exports: { confirmationAnswer: (t) => (/^(yes|send|ok)\b/i.test(String(t).trim()) ? "yes" : null) } };
const shown = require("../lib/draft-shown");
const { approvedAsShown } = require("../lib/send-preview");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const holds = {
  read_back: "From Gmail just now, after this save: the draft as the mailbox holds it.",
  from: "Robin Hale <robin@sampleloaf.example>", to: "Kettle Help <help@fixturekettles.example>", cc: "nobody",
  subject: "Re: Your order has been dispatched", in_reply_to: "<m3@fixturekettles.example>", files: ["receipt.pdf"],
  wording: "Hi Sam,\n\nThanks for the reply. The kettle leaked on first use, so I'd like a full refund of £45.00 (order #77120).\n\nI'll post it back this week.\n\nThanks,\nRobin",
};

test("only a draft tool's successful read-back counts, with where the draft is", () => {
  assert.deepEqual(shown.madeBy("gmail_draft_update", { success: true, draft_id: "r-1", account: "robin@sampleloaf.example", holds }), { tool: "gmail_draft_update", draftId: "r-1", account: "robin@sampleloaf.example", holds });
  assert.equal(shown.madeBy("gmail_draft_update", { error: "Not changed yet", holds }), null);
  assert.equal(shown.heldBy("gmail_draft_update", { success: true, draft_id: "r-1", holds }), holds);
  for (const name of ["gmail_create_draft", "outlook_create_draft", "outlook_draft_update", "create_mail_draft", "update_mail_draft"]) assert.equal(shown.heldBy(name, { success: true, holds }), holds, name);
  assert.equal(shown.heldBy("gmail_draft_update", { error: "Not changed yet", holds }), null, "a refused change shows nothing");
  assert.equal(shown.heldBy("gmail_draft_update", { success: true }), null, "not read back: nothing to show");
  assert.equal(shown.heldBy("search_cache", { success: true, holds }), null);
});

test("it follows the reply as its own message, with who it goes to and its files", () => {
  const reply = "Rewritten and saved, still unsent. Friendlier now.\n\nSay send when it is ready.";
  const out = shown.withDraft(reply, holds);
  const parts = require("../lib/follow-on").parts(out);
  assert.equal(parts.length, 2);
  assert.equal(parts[0], reply);
  assert.equal(parts[1], [
    "*To:* Kettle Help <help@fixturekettles.example>",
    "*From:* Robin Hale <robin@sampleloaf.example>",
    "*Subject:* Re: Your order has been dispatched",
    "*Attaching:* receipt.pdf",
    "",
    "> Hi Sam,", ">", "> Thanks for the reply. The kettle leaked on first use, so I'd like a full refund of £45.00 (order #77120).", ">", "> I'll post it back this week.", ">", "> Thanks,", "> Robin",
  ].join("\n"), "no Cc line for nobody");
  // Shown that way, a plain yes is approval of exactly this draft: no second ask.
  const messages = [{ role: "user", content: "Make it a bit less blunt" }, { role: "assistant", content: out }, { role: "user", content: "send" }];
  const draft = { to: holds.to, body: holds.wording, files: holds.files };
  assert.equal(approvedAsShown(messages, draft), true);
  assert.equal(approvedAsShown(messages, { ...draft, body: holds.wording.replace("this week", "tomorrow") }), false, "changed since: asked again");
});

test("a reply that already shows the wording is left as it is; no draft, nothing added", () => {
  const already = "Here it is:\n\n[[next]]\n\n> " + holds.wording.split("\n").join("\n> ");
  assert.equal(shown.withDraft(already, holds), already);
  assert.equal(shown.withDraft("Done.", null), "Done.");
});

test("the chat and background tasks both show it; a sent draft is not shown", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /const made = require\("\.\/draft-shown"\)\.madeBy\(block\.name, result\);\n\s*if \(made\) \{ madeDraft = made;/, "the last draft made or changed");
  assert.match(engine, /finalText = await require\("\.\/draft-review"\)\.withReview\(finalText, madeDraft, \{ userId, platform: deliverPlatform, chatId, conversation, userMessage, early: draftRead \}\);/);
  const agents = read("lib/agents.js");
  assert.match(agents, /const made = require\("\.\/draft-shown"\)\.madeBy\(block\.name, toolResult\);\n\s*if \(made\) \{ shownDraft = made;/);
  assert.match(agents, /runtime: \{ \.\.\.\(currentTask\.runtime \|\| \{\}\), budget: budgetSnapshot\(\), iteration, verification, \.\.\.\(shownDraft \? \{ shownDraft \} : \{\}\) \},/);
  assert.equal((agents.match(/SENDS_MAIL\.test\((?:change|pending)\.toolName\)\) saved\.runtime = \{ \.\.\.\(saved\.runtime \|\| \{\}\), shownDraft: null \};/g) || []).length, 2, "a confirmed send, alone or in a batch, clears it");
  const SENDS_MAIL = new Function(agents.match(/const SENDS_MAIL = (\/.*\/);/)[0] + " return SENDS_MAIL;")();
  for (const name of ["gmail_send_draft", "outlook_send_draft", "send_mail_draft", "reply_to_mail", "gmail_send"]) assert.ok(SENDS_MAIL.test(name), name);
  assert.ok(!SENDS_MAIL.test("gmail_draft_update"));
  assert.match(read("lib/task-delivery.js"), /await require\("\.\/draft-review"\)\.withReview\(require\("\.\/follow-on"\)\.withBreaks\(marked\), row\.runtime\?\.shownDraft \|\| null, \{ userId: row\.user_id, platform: dest\.platform, chatId: dest\.chatId \}\)/);
});

test("a reply that could not read something on a site they are signed out of says where to sign in", () => {
  const wall = require("../lib/sign-in-wall");
  const out = require("../lib/signed-out");
  assert.equal(wall.offersSignIn('[1] link "Flights" -> /\n[4] button "Sign in"\n[5] heading "How can we help?"'), true);
  assert.equal(wall.offersSignIn('[4] link "Log in or sign up"'), true);
  assert.equal(wall.offersSignIn('[9] link "Sign out"\n[2] heading "Sign in to your account"'), false, "signed in, or a heading only");
  const result = (signed_out) => JSON.stringify({ url: "https://www.fixtureair.example/en/help/", outline: "[4] button \"Sign in\"", ...(signed_out ? { signed_out } : {}) });
  const turn = [{ role: "user", content: "who sent the last message on my helpdesk thread?" },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "sandbox_browse", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: result({ site: "fixtureair.example", sign_in_at: "https://quiet-fixture-12.example/#sandbox" }) }] }];
  const found = out.foundIn(turn);
  assert.deepEqual(found, { site: "fixtureair.example", sign_in_at: "https://quiet-fixture-12.example/#sandbox" });
  const reply = "The thread lives in their helpdesk, so I can't read it directly right now.";
  assert.equal(out.withSignInLine(reply, found), `${reply}\n\n[[next]]\n\nYou're signed out of fixtureair.example on Closedhand's sandbox computer. Sign in there at https://quiet-fixture-12.example/#sandbox and I can read it.`);
  assert.equal(out.withSignInLine("Nathan answered on 21 November.", found), "Nathan answered on 21 November.", "a reply that read it says nothing more");
  assert.equal(out.withSignInLine("I couldn't see it. Sign in on the Sandbox tab and I'll look.", found), "I couldn't see it. Sign in on the Sandbox tab and I'll look.", "nor one that already asks");
  assert.equal(out.withSignInLine(reply, out.foundIn([turn[0]])), reply, "no signed-out page seen: nothing");
  assert.equal(out.withSignInLine(reply, { site: "fixtureair.example", sign_in_at: null }).split("\n").pop(), "You're signed out of fixtureair.example on Closedhand's sandbox computer. Sign in there on the Sandbox tab of the web chat and I can read it.");
  assert.match(read("lib/tools/handlers.js"), /else if \(page && wall\.offersSignIn\(parsed\.outline\)\) parsed\.signed_out = await wall\.signedOut\(page\);/);
  assert.match(read("lib/engine.js"), /finalText = require\("\.\/signed-out"\)\.withSignInLine\(finalText, require\("\.\/signed-out"\)\.foundIn\(messages\)\);/);
  assert.match(read("lib/task-delivery.js"), /const signedIn = marked && report \? require\("\.\/signed-out"\)\.withSignInLine\(shown, require\("\.\/signed-out"\)\.foundIn\(row\.messages\)\) : shown;\n[\s\S]{0,120}?const withDraft = signedIn \? await require\("\.\/signed-out"\)\.withSandboxLink\(signedIn\) : signedIn;/);
});

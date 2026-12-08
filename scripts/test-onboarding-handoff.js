const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

function onboarding({ env = {}, engineFails = false, saveFails = false, settings = {}, displayName = "Alex Example", facts = {}, readings = null } = {}) {
  const conversation = [], sent = [], calls = [], shown = [], warmed = [], beats = [];
  const waits = { bug: false };
  const ctx = { store: { facts: { ...facts } }, activeUserStore: { userId: "fixture-user", profile: { display_name: displayName, settings } }, runWithInheritedContext: (fn) => fn() };
  let saved = structuredClone(settings);
  const dependencies = {
    "./context": ctx,
    // The reply's words, so a model's readings (readings below) are read.
    "./model-wire": { responseText: (r) => (r?.content || []).map((b) => b.text || "").join("") },
    "./storage": { saveStore() {} },
    "./conversation": { getConversation: () => conversation },
    "./messaging": { sendText: async (chatId, text) => { sent.push({ chatId, text }); } },
    "./services/google": { isGoogleConnected: () => false },
    "./services/shopify": { isShopifyConnected: () => false },
    "./services/slack-api": { isSlackConnected: () => false },
    "../user-store": { supabase: { from: () => ({ update: value => ({ eq: async () => {
      if (typeof saveFails === "function" ? saveFails(value.settings) : saveFails) return { error: new Error("database unavailable") };
      saved = structuredClone(value.settings);
      return { error: null };
    } }) }) } },
    // Settings change against the saved record (here, saved), never the copy.
    "./profile-settings": { updateSettings: async (userId, change, { store } = {}) => {
      const next = structuredClone(saved);
      if (typeof change === "function") change(next); else Object.assign(next, change);
      if (typeof saveFails === "function" ? saveFails(next) : saveFails) throw new Error("database unavailable");
      saved = structuredClone(next);
      if (store && store.profile) store.profile.settings = next;
      return next;
    } },
    "./flights": {}, "./flights-scheduler": {}, "./llm": { warmRole: (role) => warmed.push(role), ...(readings ? { getInternalClient: () => ({ model: "m", client: { messages: { create: async () => ({ content: [{ type: "text", text: JSON.stringify(readings.shift() || {}) }] }) } } }) } : {}) }, "./telegram-name": { showName: async () => {} },
    "./services/fact-vectors": { factVectors: () => ({ mirrorFact: async () => {} }) },
    "./task-model": { modelCall: (client, params) => client.messages.create(params) },
    // The other places they talk to Closedhand (lib/one-chat.js).
    "./one-chat": { after: async (turn) => { shown.push(turn); } },
    // A bug report's card waits for its yes or no (lib/bug-reports.js).
    "./bug-reports": { waitsForAnswer: () => waits.bug },
    "./clear-command": { waitsForAnswer: () => false },
    "./shortcuts": require("../lib/shortcuts"), "./follow-on": { GAP_MS: 900 },
    "./engine": { HANDED_ON: "[handed on]", queuedAsk: async (...args) => {
      calls.push(args);
      if (engineFails) throw new Error("provider unavailable");
      // Handed to a background task: the web chat's turn ends without a word (lib/engine.js).
      if (/instagram/i.test(args[1])) { conversation.push({ role: "user", content: args[1] }, { role: "assistant", content: "[handed on]" }); return null; }
      if (/^\/bug\b/.test(args[1])) { waits.bug = true; return 'Send this bug report. Reply "yes" to send it, or "no" to drop it.'; }
      if (waits.bug && args[1] === "yes") { waits.bug = false; return "Sent to Closedhand as report abc."; }
      return "Request answered.";
    } },
  };
  // A model call races a timer (readPlace): never fired here, it holds nothing open.
  // A beat between two messages (follow-on's gap) passes at once.
  const sandbox = { module: { exports: {} }, process: { env }, console: { log() {}, error() {} }, setTimeout: (fn, ms) => { if (ms <= 1000) { beats.push(ms); fn(); } return 0; },
    require: name => {
      assert.ok(Object.hasOwn(dependencies, name), "Unexpected dependency: " + name);
      return dependencies[name];
    },
    fetch: async () => { throw new Error("Unexpected network request"); },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../lib/onboarding.js"), "utf8"), sandbox);
  return {
    ctx, sent, calls, shown, conversation, warmed, beats, saved: () => saved,
    message: (text, opts) => sandbox.module.exports.handleOnboardingMessage("fixture-user", "fixture-chat", text, opts),
    reload: () => { ctx.activeUserStore.profile.settings = structuredClone(saved); },
    exports: () => sandbox.module.exports,
  };
}

// In the web chat the pinned message's tips follow the closing line (lib/shortcuts.js).
const TIPS = require("../lib/shortcuts").tipsText();
const closing = (flow) => flow.sent.filter((m) => m.text !== TIPS).at(-1).text;

// Met in the web chat with no chat app linked, the last line says where to link one.
const NO_APP = "To message me from your phone, [connect WhatsApp or Telegram](/dashboard#connections).";

// The account says Alex, so Closedhand checks it: a name for itself, yes,
// then where they are, which they skip.
async function finish(flow, botName = "Robin") {
  await flow.message(botName);
  await flow.message("yes");
  await flow.message("skip");
}

test("a first request is answered at once, and the introductions go on after it", async () => {
  // 2026-12-06: held until names and place were done, "hello what can you do
  // for me" met only "Is it Sam?".
  const flow = onboarding(), request = "What is on my calendar tomorrow?";
  await flow.message(request);
  assert.deepEqual(JSON.parse(JSON.stringify(flow.calls)), [["fixture-user", request, null, "fixture-chat", { elsewhere: false, introducing: true }]], "the answer is shown elsewhere with the rest of the reply, not on its own, and the LLM is told the question follows it");
  assert.equal(flow.sent[0].text, "Request answered.\n\nBy the way, is it Alex? And what would you like to call me?");
  assert.equal(flow.saved().onboarding_step, "names");
  assert.deepEqual(JSON.parse(JSON.stringify(flow.conversation)), [{ role: "user", content: request, via: "web" }, { role: "assistant", content: flow.sent[0].text, via: "web" }], "what they said and the one reply to it");
  flow.reload();
  await finish(flow);
  assert.equal(flow.calls.length, 1, "nothing held to answer later");
  assert.equal(flow.saved().onboarding_step, "done");
});

// 2026-12-06: introductions on linked WhatsApp never reached the web chat open
// beside it; only a turn after them did.
test("each message of introductions is shown in the other places, like any turn", async () => {
  const flow = onboarding();
  flow.ctx.activePlatform = "whatsapp_linked";
  await flow.message(null);
  await flow.message("Robin, and you're Pat");
  assert.deepEqual(flow.shown.map(({ via, said, reply }) => ({ via, said, reply })), [
    { via: "whatsapp_linked", said: null, reply: flow.sent[0].text },
    { via: "whatsapp_linked", said: "Robin, and you're Pat", reply: flow.sent[1].text },
  ]);
  assert.ok(flow.conversation.every((m) => m.via === "whatsapp_linked"), "each carries the app it came from");
});

test("a request in a reply about names is answered then, with the next question after it", async () => {
  const flow = onboarding();
  await flow.message("Find my train booking");
  await flow.message("Robin. Also check the arrival time please");
  assert.equal(flow.calls.length, 2);
  assert.equal(flow.calls[1][1], "Also check the arrival time please");
  assert.equal(flow.saved().bot_name, "Robin");
  assert.equal(flow.sent.at(-1).text, "Request answered.\n\nAnd is it Alex?");
  assert.equal(flow.conversation.at(-2).content, "Robin. Also check the arrival time please", "the record keeps what they said, whole");
});

test("greetings, /start and an automatic opener are not requests", async () => {
  for (const opener of ["Hi!", "/start", "/start a1b2c3", null]) {
    const flow = onboarding();
    await flow.message(opener);
    assert.match(flow.sent[0].text, /^Hey!/);
    await finish(flow);
    assert.equal(flow.calls.length, 0);
    assert.ok(flow.conversation.every(turn => turn.content != null));
  }
});

test("a bare no to a guessed name is not a name, and asks for theirs", async () => {
  const flow = onboarding();
  await flow.message(null);
  await flow.message("no");
  assert.equal(flow.calls.length, 0);
  assert.equal(flow.saved().preferred_name, undefined, "no is not a name");
  assert.equal(flow.saved().bot_name, undefined, "no is not a name");
  assert.equal(flow.sent.at(-1).text, "What should I call you, and what would you like to call me?");
});

test("a refusal is answered as itself before the introductions go on", async () => {
  // 2026-12-06: "no", then "not your business" to "what would you like to
  // call me?", met a set "Nice to meet you, Sam." that ignored it.
  const flow = onboarding({ settings: { preferred_name: "Alex" }, readings: [{ user_name: null, guess_confirmed: null, bot_name: null, declined: true, other: null }] });
  await flow.message("no");
  assert.deepEqual(flow.calls.map((c) => c[1]), ["no"]);
  assert.equal(flow.sent[0].text, "Request answered.\n\nBy the way, what would you like to call me?");
  await flow.message("not your business");
  assert.deepEqual(flow.calls.map((c) => c[1]), ["no", "not your business"], "the refusal gets Closedhand's own reply");
  assert.match(flow.sent.at(-1).text, /^Request answered\.\n\nNice to meet you, Alex\. And where are you/);
  assert.equal(flow.saved().bot_name, undefined);
  assert.equal(flow.saved().onboarding_step, "place");
  // If that reply fails, the refusal is still taken.
  const failing = onboarding({ engineFails: true, readings: [{ user_name: null, guess_confirmed: null, bot_name: null, declined: true, other: null }] });
  await failing.message(null);
  await failing.message("not telling you");
  assert.match(failing.sent.at(-1).text, /^No problem\. And where are you/);
});

// /bug during introductions was read as the answer to the names question,
// and its card went out with the place question after it, so the "yes" to
// send the report answered where they live (report e7c36863).
test("a command, and the yes or no it waits for, stand aside from the introductions", async () => {
  const asked = "Is it Alex? And what would you like to call me?";
  const flow = onboarding({ settings: { onboarding_step: "names", onboarding_asked: asked, onboarding_name_asks: 1 } });
  await flow.message("/bug that message asked twice");
  assert.equal(flow.sent.at(-1).text, 'Send this bug report. Reply "yes" to send it, or "no" to drop it.', "the card is the last thing said");
  assert.equal(flow.saved().onboarding_step, "names", "not an answer to the names question");
  assert.equal(flow.saved().onboarding_name_asks, 1);
  await flow.message("yes");
  assert.deepEqual(flow.calls.map((c) => c[1]), ["/bug that message asked twice", "yes"], "the yes goes to the report");
  assert.equal(flow.sent.at(-1).text, `Sent to Closedhand as report abc.\n\n${asked}`, "then the introductions' question again");
  assert.equal(flow.saved().onboarding_step, "names");
  assert.deepEqual(flow.conversation.map((m) => m.content), ["/bug that message asked twice", 'Send this bug report. Reply "yes" to send it, or "no" to drop it.', "yes", `Sent to Closedhand as report abc.\n\n${asked}`]);
  // Kept when the place question is asked, so it too can be asked again.
  const src = fs.readFileSync(path.join(__dirname, "../lib/onboarding.js"), "utf8");
  assert.match(src, /const question = await placeQuestion\(userId, clues\);\n\s+const line = met \+ question;\n\s+await saveProfileSetting\("onboarding_asked", question\);/);
});

test("every question asked during introductions is answered when it is asked", async () => {
  const flow = onboarding();
  await flow.message("Find my train booking");
  await flow.message("Can you check the date too?");
  assert.deepEqual(flow.calls.map((c) => c[1]), ["Find my train booking", "Can you check the date too?"]);
  assert.match(flow.sent.at(-1).text, /^Request answered\.\n\n/);
});

test("an answer that fails says so, and the introductions carry on", async () => {
  const flow = onboarding({ engineFails: true });
  await flow.message("Find my train booking");
  assert.equal(flow.sent[0].text, "I couldn't answer that just now, so ask me again in a moment.\n\nBy the way, is it Alex? And what would you like to call me?");
  assert.equal(flow.saved().onboarding_step, "names");
});

test("a name they won't give is not asked for again, and nothing is asked a third time", async () => {
  // 2026-12-06: "not telling you" met "And is it Sam?", twice.
  const declined = onboarding({ readings: [{ user_name: null, guess_confirmed: null, bot_name: null, declined: true, other: null }] });
  await declined.message("hello what can you do for me");
  await declined.message("not telling you");
  assert.equal(declined.sent.at(-1).text, "Request answered.\n\nAnd where are you these days? A city's plenty, so I get your timezone right.");
  assert.equal(declined.saved().bot_name, undefined, "a refusal is never a name");
  assert.equal(declined.saved().onboarding_step, "place");
  // Read without a model, a refusal is a refusal too.
  const plain = onboarding();
  await plain.message(null);
  await plain.message("not telling you");
  assert.equal(plain.saved().bot_name, undefined);
  assert.match(plain.sent.at(-1).text, /^Request answered\.\n\nAnd where are you/);
  // Asked twice without an answer, introductions go on without the names.
  const twice = onboarding({ readings: [{ user_name: null, guess_confirmed: null, bot_name: null, declined: false, other: "What's the weather?" }, { user_name: null, guess_confirmed: null, bot_name: null, declined: false, other: "And tomorrow?" }] });
  await twice.message(null);
  await twice.message("What's the weather?");
  assert.match(twice.sent.at(-1).text, /^Request answered\.\n\nIs it Alex\? And what would you like to call me\?$/);
  await twice.message("And tomorrow?");
  assert.match(twice.sent.at(-1).text, /^Request answered\.\n\nAnd where are you/);
});

test("failed profile persistence does not advance onboarding in memory", async () => {
  const flow = onboarding({ saveFails: true });
  await assert.rejects(flow.message("Find my train booking"), /database unavailable/);
  assert.equal(flow.ctx.activeUserStore.profile.settings.onboarding_step, undefined);
  assert.equal(flow.calls.length, 0);
});

test("introductions start with names: a likely name is checked, then a short hello", async () => {
  const flow = onboarding();
  await flow.message(null);
  assert.equal(flow.sent[0].text, "Hey! Is it Alex? And what would you like to call me?");
  await flow.message("Robin");
  assert.equal(flow.sent.at(-1).text, "And is it Alex?");
  await flow.message("yes");
  assert.equal(flow.sent.at(-1).text, "Nice to meet you, Alex. Robin it is. And where are you these days? A city's plenty, so I get your timezone right.");
  assert.equal(flow.saved().bot_name, "Robin");
  assert.equal(flow.saved().preferred_name, "Alex");
  await flow.message("skip");
  assert.equal(closing(flow), "No problem, tell me any time.\n\nAsk me anything, or send me something to remember. " + NO_APP);
  assert.equal(flow.saved().onboarding_step, "done");
});

test("a name two sources agree on is used from the off, over the account's", async () => {
  // The chat app and the mail agree on Sam; the account says Sammy.
  const flow = onboarding({ displayName: "Sammy Example", facts: { "profile-name": "Sam" } });
  await flow.message(null, { platformName: "Sam Example" });
  assert.equal(flow.sent[0].text, "Hey Sam! Before we start, what would you like to call me?");
  await flow.message("Max", { platformName: "Sam Example" });
  assert.match(flow.sent.at(-1).text, /^Nice to meet you, Sam\. Max it is\./);
  const signed = onboarding({ displayName: "Sam Example", facts: { "profile-name": "Sam" }, settings: { name_certainty: "certain" } });
  await signed.message(null);
  assert.equal(signed.sent[0].text, "Hey Sam! Before we start, what would you like to call me?", "their own mail signs it, and nothing says otherwise");
});

test("a scanned name another source contradicts is checked, never assumed", async () => {
  // The scan read "Robbie" (from mail greeting the address); the account says Robert.
  const flow = onboarding({ displayName: "Robert H", facts: { "profile-name": "Robbie Hale" }, settings: { name_certainty: "certain" } });
  await flow.message(null);
  assert.equal(flow.sent[0].text, "Hey! Is it Robbie? And what would you like to call me?");
  await flow.message("Pete");
  assert.equal(flow.sent.at(-1).text, "And is it Robbie?");
  await flow.message("no, Robert");
  assert.match(flow.sent.at(-1).text, /^Nice to meet you, Robert\. Pete it is\./);
  assert.equal(flow.saved().preferred_name, "Robert");
});

test("the scan counts only the person's own mail and people writing to them as proof of a name", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../lib/onboarding.js"), "utf8");
  assert.match(src, /certain only if their own sent mail signs off with that name, or people writing to them personally greet them by it/);
  assert.match(src, /Automated mail \(shops, services, newsletters\) greets people by whatever their address or a sign-up form suggests, so it never makes a name certain\./);
});

test("with no name to go on, it asks for both", async () => {
  const flow = onboarding({ displayName: null });
  await flow.message(null);
  assert.equal(flow.sent[0].text, "Hey! Before anything else, what should I call you, and what would you like to call me?");
});

test("a plan of theirs the scan found is mentioned once, in passing", async () => {
  const flow = onboarding({ settings: { welcome_highlight: "your trip to Lisbon on 12 October" } });
  await flow.message(null);
  await finish(flow);
  assert.equal(closing(flow), "No problem, tell me any time. Looks like your trip to Lisbon on 12 October is coming up, so I'll keep an eye on that.\n\nAsk me anything, or send me something to remember. " + NO_APP);
});

test("a plan already under way is not called coming up", async () => {
  const flow = onboarding({ settings: { welcome_highlight: "your stay in Porto until 7 October", welcome_highlight_when: "now" } });
  await flow.message(null);
  await finish(flow);
  assert.equal(closing(flow), "No problem, tell me any time. I see you're in the middle of your stay in Porto until 7 October, so I'll keep an eye on that.\n\nAsk me anything, or send me something to remember. " + NO_APP);
});

test("a failed completion write keeps onboarding open", async () => {
  const flow = onboarding({ saveFails: settings => settings.onboarding_step === "done" });
  await flow.message("hi");
  await flow.message("Robin");
  await flow.message("yes");
  await assert.rejects(flow.message("skip"), /database unavailable/);
  assert.equal(flow.ctx.store.facts._onboarded, undefined);
  assert.equal(flow.saved().onboarding_step, "place");
});

test("where they are: a guess from their calendar, and asked to guess, it says what gave it away", async () => {
  const flow = onboarding({ settings: { calendar_timezone: "Asia/Bangkok" } });
  await flow.message(null);
  await flow.message("Robin");
  await flow.message("yes");
  assert.equal(flow.sent.at(-1).text, "Nice to meet you, Alex. Robin it is. Is Bangkok where you are at the moment?");
  await flow.message("guess");
  assert.equal(flow.sent.at(-1).text, "My money's on Bangkok, going by your calendar running on Bangkok time. Close?");
  assert.notEqual(flow.saved().onboarding_step, "done", "a guess is not an answer");
  await flow.message("yes");
  assert.match(closing(flow), /^Got it, Bangkok\./);
  assert.equal(flow.saved().onboarding_step, "done");
});

test("a chat app linked after introductions says hello as the same assistant, never asks again", async () => {
  const flow = onboarding({ settings: { onboarding_step: "done", preferred_name: "Alex", bot_name: "Robin" } });
  const { hereTooLine } = flow.exports();
  assert.equal(hereTooLine("Telegram"), "Hey Alex, it's Robin, here on Telegram too. Same conversation as everywhere else, so carry on wherever suits.");
});

test("the first scan reads the calendar's timezone from its events, never from the calendar itself", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "lib", "onboarding.js"), "utf8");
  // Reading calendars/primary needs a calendar scope Closedhand does not request (calendar.events.owned only).
  assert.doesNotMatch(src, /calendar\/v3\/calendars\/primary["'`]/);
  assert.match(src, /saveProfileSetting\("calendar_timezone", calData\.timeZone\)/);
});

test("a reply that is only a name is Closedhand's while it has none, whatever the model reads it as", async () => {
  // Asked both names in one message, a model read a bare "Richard" as the
  // person's name, asked for Closedhand's again, then said "Nice to meet you,
  // Richard. Richard it is."
  const flow = onboarding({ readings: [{ user_name: "Richard", bot_name: null, guess_confirmed: null, other: null }, { user_name: null, guess_confirmed: true, bot_name: null, other: null }] });
  await flow.message(null);
  assert.equal(flow.sent[0].text, "Hey! Is it Alex? And what would you like to call me?");
  assert.equal(flow.saved().onboarding_asked, "Hey! Is it Alex? And what would you like to call me?", "the reply is read against the words sent");
  await flow.message("Richard");
  assert.equal(flow.saved().bot_name, "Richard");
  assert.equal(flow.saved().preferred_name, undefined);
  assert.equal(flow.sent.at(-1).text, "And is it Alex?", "never Closedhand's name asked twice");
  await flow.message("yes");
  assert.match(flow.sent.at(-1).text, /^Nice to meet you, Alex\. Richard it is\./);
  const named = onboarding({ settings: { preferred_name: "Sam" } });
  await named.message(null);
  assert.equal(named.sent[0].text, "Hey Sam! Before we start, what would you like to call me?", "a name chosen in Settings is not asked again");
});

test("Telegram opens introductions from setup's link, which sends /start with a word after it", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../lib/platforms/telegram.js"), "utf8");
  assert.match(src, /if \(\/\^\\\/start\(\\s\|\$\)\/\.test\(msg\.text \|\| ""\)\) \{/);
  const opens = (t) => /^\/start(\s|$)/.test(t);
  assert.ok(opens("/start") && opens("/start hello"));
  assert.ok(!opens("/started") && !opens("/startle"));
  assert.match(require("node:fs").readFileSync(require("node:path").join(__dirname, "../webapp/views/setup.html"), "utf8"), /\$\("#tg-link"\)\.setAttribute\("href", state\.botLink\);/, "the link it comes from, /start with the secret that claims the bot (webapp/server.js telegramLink)");
});

// The web chat has its Dashboard button and nothing pinned, so the rest of
// what each chat app's pinned message says follows introductions there, once.
test("introductions ending in the web chat are followed by the pinned message's tips, a beat after; a chat app's are not", async () => {
  const web = onboarding();
  await web.message("hi");
  await finish(web);
  assert.equal(web.saved().onboarding_step, "done");
  assert.equal(web.sent.at(-1).text, TIPS);
  assert.match(web.sent.at(-2).text, /Ask me anything, or send me something to remember\./, "after the closing line");
  assert.doesNotMatch(TIPS, /dashboard/i, "the web chat has its Dashboard button");
  assert.ok(require("../lib/shortcuts").shortcutsText("https://example.test/dashboard").endsWith(TIPS), "the pinned message's own words");
  assert.deepEqual(web.beats, [900], "a beat after, as a follow-on message is");
  assert.deepEqual(JSON.parse(JSON.stringify(web.conversation.at(-1))), { role: "assistant", content: TIPS, via: "web" });
  assert.equal(web.saved().intro.messages, web.conversation.length, "counted as introductions, so pick up where you left off never offers them");
  assert.ok(web.shown.every((turn) => turn.reply !== TIPS), "never shown in the chat apps, whose pinned message says it");
  await web.message("Thanks");
  assert.equal(web.sent.filter((m) => m.text === TIPS).length, 1, "once");
  for (const here of ["WhatsApp", "Telegram"]) {
    const app = onboarding();
    for (const reply of ["hi", "Robin", "yes", "skip"]) await app.message(reply, { here });
    assert.equal(app.saved().onboarding_step, "done");
    assert.ok(app.sent.every((m) => m.text !== TIPS), here);
  }
});

test("introductions end by saying where else to message Closedhand, or with no chat app, where to link one", async () => {
  const ends = async (opts) => {
    const flow = onboarding();
    await flow.message("hi", opts);
    for (const reply of ["Robin", "yes", "skip"]) await flow.message(reply, opts);
    assert.equal(flow.saved().onboarding_step, "done");
    return closing(flow);
  };
  assert.match(await ends(), /Ask me anything, or send me something to remember\. To message me from your phone, \[connect WhatsApp or Telegram\]\(\/dashboard#connections\)\.$/);
  // 2026-12-06: setup's welcome pointed to WhatsApp alone; the conversation says it instead.
  assert.match(await ends({ apps: ["WhatsApp"] }), /remember\. You can message me in the web chat or on WhatsApp, and it's the same conversation whichever you use\.$/);
  assert.match(await ends({ here: "WhatsApp", apps: ["WhatsApp"] }), /remember\. You can message me on WhatsApp or in the web chat, and it's the same conversation whichever you use\.$/);
  assert.match(await ends({ here: "Telegram", apps: ["WhatsApp", "Telegram"] }), /You can message me on Telegram, in the web chat or on WhatsApp, and it's/);
  // Shown in every place they talk to Closedhand, so each place is named:
  // "here" read right only where it was sent (2026-12-06).
  for (const opts of [{ apps: ["WhatsApp"] }, { here: "WhatsApp", apps: ["WhatsApp"] }]) assert.doesNotMatch(await ends(opts), /\bhere\b/i);
});

test("the web chat introduces someone new as the chat apps do, never someone already talking with Closedhand", () => {
  const ws = fs.readFileSync(path.join(__dirname, "../lib/web-chat-ws.js"), "utf8");
  assert.match(ws, /if \(!fileData && !project && introducing\(userId\)\) \{/);
  assert.match(ws, /await require\("\.\/onboarding"\)\.handleOnboardingMessage\(userId, userId, text, \{ apps: await require\("\.\/one-chat"\)\.linkedApps\(userId\) \}\);/);
  // Ended here, the chat apps' pinned messages follow at once, as when they end there.
  assert.match(ws, /onboarding_step === "done"\) pinInChatApps\(\);/);
  assert.match(fs.readFileSync(path.join(__dirname, "../lib/platforms/whatsapp-linked.js"), "utf8"), /here: "WhatsApp", apps: await require\("\.\.\/one-chat"\)\.linkedApps\(userId\)/);
  // Begun anywhere, they run to the end here; not begun, only before Closedhand's first reply.
  assert.match(ws, /if \(step === "done"\) return false;\n\s+return !!step \|\| !getConversation\(userId\)\.some\(\(m\) => m\.role === "assistant"\);/);
});

test("the first scan waits until there is an LLM, rather than failing once and never running again", () => {
  const src = fs.readFileSync(path.join(__dirname, "../lib/onboarding.js"), "utf8");
  const watch = src.slice(src.indexOf("function watchForFirstGoogle"), src.indexOf("// First contact"));
  assert.match(watch, /try \{ getInternalClient\(row\.user_id, userStore\); \} catch \(_\) \{ return; \}\n[\s\S]*?if \(\+\+tries >= 4\) clearInterval\(timer\);\n\s+swapToCloudStore/);
  // A scan that failed on something passing is tried again on a later tick:
  // only a scan saved, or four tries, stops the watch, and never one while a
  // scan runs.
  assert.equal(watch.match(/clearInterval\(timer\)/g).length, 2);
  assert.match(watch, /const tick = async \(\) => \{\n\s+if \(_scanning\) return;/);
  assert.match(watch, /if \(prof\?\.settings\?\.onboarding_scan\) \{ clearInterval\(timer\); return; \}/);
});

// The LLM's connection proves its enclave before its first request (12 to 17 s
// in a setup run). Opening the introductions starts that, so the person's
// first reply does not wait on it.
test("opening the introductions starts proving the LLM's connection, before any reply needs it", async () => {
  const flow = onboarding();
  await flow.message(null, { here: "WhatsApp" });
  assert.deepEqual(flow.warmed, ["background", "chat"]);
  assert.ok(flow.sent.length >= 1, "the opener went out as well");
  const before = flow.warmed.length;
  await flow.message("Alex");
  assert.equal(flow.warmed.length, before, "once, at the opening");
});

// A reply to "hello wasup" asked their name and its own, and the question
// after it asked both again: three times in one message (2026-12-08). The LLM
// is told an introductions question follows its answer, and asks nothing
// (probe intro_asks_nothing: 5/5 with the note, 1/5 without). Not for the
// closing line, which asks nothing.
test("the LLM is told an introductions question follows its answer, so it asks nothing itself", () => {
  const onboardingCode = fs.readFileSync(path.join(__dirname, "../lib/onboarding.js"), "utf8");
  const engine = fs.readFileSync(path.join(__dirname, "../lib/engine.js"), "utf8");
  assert.match(onboardingCode, /queuedAsk\(userId, ask, null, chatId, \{ elsewhere: false, introducing: !!line && getSettings\(\)\.onboarding_step !== "done" \}\)/);
  assert.match(onboardingCode, /await saveProfileSetting\("onboarding_step", "done"\);[\s\S]{0,200}await reply\(userId, chatId, said, request, line\);\n/, "the closing line is said once introductions are done");
  assert.match(engine, /const INTRO_TURN = "Your introductions with them are under way, and your next introduction question follows this reply on its own: answer what they said, and ask them nothing\.";/);
  assert.equal((engine.match(/\(opts\.introducing \? "\\n\\n" \+ INTRO_TURN : ""\)/g) || []).length, 2, "in a quick reply's instructions and a full one's");
  assert.match(fs.readFileSync(path.join(__dirname, "prompt-probes.js"), "utf8"), /\["intro_asks_nothing_note", "intro_asks_nothing_plain"\]/, "measured, and measurable again");
});

// A setup run (2026-12-08): "hey wad bro", then "what could be better than
// wad? well ok you can be wally", was met with "Nice to meet you, wad".
test("a name they greeted Closedhand by is never taken as their own", async () => {
  const flow = onboarding({ readings: [{ user_name: "wad", bot_name: "wally", guess_confirmed: null, other: null }] });
  flow.conversation.push({ role: "user", content: "hey wad bro" });
  await flow.message("hey wad bro");
  await flow.message("what could be better than wad? well ok you can be wally");
  assert.equal(flow.saved().bot_name, "wally");
  assert.equal(flow.saved().preferred_name, undefined);
  assert.equal(flow.sent.at(-1).text, "And is it Alex?");
});

// The same run: asked where they are, they asked for an Instagram DM, which
// went to a background task, and the reply was the closing line alone.
test("a request in place of the last answer is said to be under way, and the line after it invites nothing", async () => {
  const dm = "send a dm on instagram to closedhand.ai, anything witty";
  const flow = onboarding({ settings: { welcome_highlight: "your trip to Lisbon on 12 October" }, readings: [
    { user_name: null, bot_name: "Robin", guess_confirmed: null, other: null },
    { user_name: null, bot_name: null, guess_confirmed: true, other: null },
    { place: null, agrees: null, wants_guess: false, skip: false, other: dm },
  ] });
  await flow.message(null);
  await flow.message("Robin");
  await flow.message("yes");
  await flow.message(dm);
  assert.equal(flow.saved().onboarding_step, "done");
  assert.equal(closing(flow), "On it, and I'll tell you when it's done.\n\nLooks like your trip to Lisbon on 12 October is coming up, so I'll keep an eye on that.\n\n" + NO_APP);
});

test("the plan the first scan mentions says where or when, so nothing bought stands in for one", () => {
  const src = fs.readFileSync(path.join(__dirname, "../lib/onboarding.js"), "utf8");
  const says = new Function(src.match(/function saysWhereOrWhen[\s\S]*?\n}\n/)[0] + "; return saysWhereOrWhen;")();
  assert.equal(says("your digital 26-30 Railcard (1 Year)"), false);
  for (const plan of ["your trip to Lisbon on 12 October", "your stay in Porto until 7 October", "your wedding in May"]) assert.ok(says(plan), plan);
  assert.match(src, /value\.length <= 80 && saysWhereOrWhen\(value\)\)/);
});

test("read without a model, a question is never taken for a name", async () => {
  // 2026-12-08: "why do you care", to "And is it Alex?", was met with "Nice to
  // meet you, why do" while the LLM could not be reached.
  const flow = onboarding();
  await flow.message(null);
  await flow.message("Robin");
  assert.equal(flow.saved().bot_name, "Robin");
  await flow.message("why do you care");
  assert.equal(flow.saved().preferred_name, undefined, "no name from a question");
  assert.doesNotMatch(flow.sent.at(-1).text, /why do/i);
  assert.ok(flow.calls.some((c) => c[1] === "why do you care"), "the question is answered as itself");
  // A name stays a name, even one that is also a word.
  const will = onboarding();
  await will.message(null);
  await will.message("Robin");
  await will.message("Will");
  assert.equal(will.saved().preferred_name, "Will");
});

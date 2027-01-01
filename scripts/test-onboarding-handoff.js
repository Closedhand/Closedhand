const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

// places: what the map finds for a name looked up (lib/onboarding.js locate),
// each a hit as OpenStreetMap gives it; a name not in it finds nothing.
// weaves: the LLM ends its answer by asking the introductions question it was
// given (lib/engine.js introTurn), as told; without it, it asks nothing.
function onboarding({ env = {}, engineFails = false, saveFails = false, settings = {}, displayName = "Alex Example", facts = {}, readings = null, places = {}, weaves = false } = {}) {
  const conversation = [], sent = [], calls = [], shown = [], warmed = [], beats = [], lookups = [];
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
    "./open-questions": require("../lib/open-questions"),
    "./timezone": { fetchTimezoneFor: async () => "Europe/London" },
    "./japanese-answer": require("../lib/japanese-answer"), "./in-their-language": { heard: async () => {} }, "./shortcuts": require("../lib/shortcuts"), "./follow-on": { GAP_MS: 900 },
    "./engine": { HANDED_ON: "[handed on]", queuedAsk: async (...args) => {
      calls.push(args);
      if (engineFails) throw new Error("provider unavailable");
      // Handed to a background task: the web chat's turn ends without a word (lib/engine.js).
      if (/instagram/i.test(args[1])) { conversation.push({ role: "user", content: args[1] }, { role: "assistant", content: "[handed on]" }); return null; }
      if (/^\/bug\b/.test(args[1])) { waits.bug = true; return 'Send this bug report. Reply "yes" to send it, or "no" to drop it.'; }
      if (waits.bug && args[1] === "yes") { waits.bug = false; return "Sent to Closedhand as report abc."; }
      return weaves && args[4].introducing ? `Request answered. ${args[4].introducing}` : "Request answered.";
    } },
  };
  // A model call races a timer (readPlace): never fired here, it holds nothing open.
  // A beat between two messages (follow-on's gap) passes at once.
  const sandbox = { module: { exports: {} }, process: { env }, console: { log() {}, error() {} }, setTimeout: (fn, ms) => { if (ms <= 1000) { beats.push(ms); fn(); } return 0; },
    require: name => {
      assert.ok(Object.hasOwn(dependencies, name), "Unexpected dependency: " + name);
      return dependencies[name];
    },
    fetch: async (url) => {
      const q = new URL(url).searchParams.get("q");
      if (!/^https:\/\/nominatim\.openstreetmap\.org\/search\?/.test(url)) throw new Error("Unexpected network request");
      lookups.push(q);
      return { json: async () => (places[q] ? [places[q]] : []) };
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../lib/onboarding.js"), "utf8"), sandbox);
  return {
    ctx, sent, calls, shown, conversation, warmed, beats, lookups, saved: () => saved,
    message: (text, opts) => sandbox.module.exports.handleOnboardingMessage("fixture-user", "fixture-chat", text, opts),
    reload: () => { ctx.activeUserStore.profile.settings = structuredClone(saved); },
    exports: () => sandbox.module.exports,
  };
}

// Introductions end with one welcome of their own (lib/onboarding.js welcomeText).
const { TIPS } = require("../lib/shortcuts");
const closing = (flow) => flow.sent.at(-1).text;
const NEXT = "\n\n[[next]]\n\n";

// Met in the web chat with no chat app linked, it says where to link one.
const NO_APP = "- **On your phone too.** [Connect a chat app](/dashboard#connections) to message me from it.";
const TRY = "Try \u201cremind me to call the dentist tomorrow at 9\u201d, or \u201cremember my car's MOT is due in May\u201d.";
const welcome = (done, everywhere = NO_APP) => `${done}\n\n${everywhere}\n${TIPS.map((t) => `- ${t}`).join("\n")}\n\n${TRY}`;
const WHERE = "**And where are you these days?** A city's plenty, so I get your timezone right.";
// The same question asked after an answer, on its own.
const WHERE_AGAIN = "**Where are you these days?** A city's plenty, so I get your timezone right.";

// The account says Alex, so Closedhand greets them as Alex: a name for
// itself, then where they are, which they skip.
async function finish(flow, botName = "Robin") {
  await flow.message(botName);
  await flow.message("skip");
}

test("a first request is answered at once, and the introductions go on after it", async () => {
  // 2026-12-06: held until names and place were done, "hello what can you do
  // for me" met only "Is it Sam?".
  // 2026-12-10: the answer was followed by "Now, let's get introduced, Alex."
  // as a message of its own, which read as a script.
  const flow = onboarding({ weaves: true }), request = "What is on my calendar tomorrow?";
  await flow.message(request);
  assert.deepEqual(JSON.parse(JSON.stringify(flow.calls)), [["fixture-user", request, null, "fixture-chat", { elsewhere: false, introducing: "What would you like to call me, Alex?" }]], "the answer is shown elsewhere with the rest of the reply, not on its own, and the LLM is given the question to end on");
  assert.equal(flow.sent[0].text, "Request answered. **What would you like to call me, Alex?**", "one reply: the answer, then the question it ends on, in bold, the name it has for them in it");
  assert.equal(flow.saved().onboarding_step, "names");
  assert.equal(flow.saved().onboarding_name_asks, 1, "the first of its two asks");
  assert.deepEqual(JSON.parse(JSON.stringify(flow.conversation)), [{ role: "user", content: request, via: "web" }, { role: "assistant", content: flow.sent[0].text, via: "web" }], "what they said and the one reply to it");
  flow.reload();
  await finish(flow);
  assert.equal(flow.calls.length, 1, "nothing held to answer later");
  assert.equal(flow.saved().onboarding_step, "done");
  // An answer that ends asking nothing has the question after it, on its own.
  const plain = onboarding();
  await plain.message(request);
  assert.equal(plain.sent[0].text, `Request answered.${NEXT}**What would you like to call me, Alex?**`);
  for (const f of [flow, plain]) for (const m of f.sent) assert.doesNotMatch(m.text, /let's get introduced|Back to introductions/, "no scripted bridge");
});

// First words that give a name are read for it, and where they are with it.
test("a name in their first words is taken, and where they are, said with names, is never asked", async () => {
  const flow = onboarding({ weaves: true, places: { Fernmoor: { display_name: "Fernmoor, Fixture County, England, United Kingdom", lat: "54.97", lon: "-2.10" } }, readings: [
    { user_name: "Sam", bot_name: null, guess_confirmed: false, declined: false, place: "Fernmoor", other: "what can you do?" },
    { user_name: null, bot_name: "Max", guess_confirmed: null, declined: false, place: null, other: null },
  ] });
  await flow.message("Hi, I'm Sam from Fernmoor, what can you do?");
  assert.equal(flow.saved().preferred_name, "Sam", "never the account's Alex");
  assert.equal(flow.calls[0][1], "what can you do?");
  assert.equal(flow.sent[0].text, "Nice to meet you, Sam.\n\nRequest answered. **What would you like to call me?**", "the name said back first, the question last");
  await flow.message("Max");
  assert.equal(flow.saved().onboarding_step, "done", "where they are was said already");
  assert.equal(closing(flow), "Max it is. Got it, Fernmoor. I'll keep your reminders on Fernmoor time.\n\n" + welcome("**You're all set, Sam.**"));
  assert.equal(flow.saved().location.name, "Fernmoor");
  assert.equal(flow.saved().onboarding_place_said, null, "nothing left waiting");
  // Read without a model, first words that answered no question are answered as themselves.
  const plain = onboarding();
  await plain.message("Find my train booking");
  assert.deepEqual(plain.calls.map((c) => c[1]), ["Find my train booking"]);
  assert.equal(plain.saved().bot_name, undefined);
  assert.equal(plain.saved().preferred_name, "Alex");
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
  assert.equal(flow.sent.at(-1).text, `Robin it is.\n\nRequest answered.${NEXT}${WHERE_AGAIN}`, "the name said back first, then the answer, then the question");
  assert.equal(flow.conversation.at(-2).content, "Robin. Also check the arrival time please", "the record keeps what they said, whole");
});

test("greetings, /start and an automatic opener are not requests", async () => {
  for (const opener of ["Hi!", "/start", "/start a1b2c3", null]) {
    const flow = onboarding();
    await flow.message(opener);
    assert.match(flow.sent[0].text, /^Hey Alex!/);
    await finish(flow);
    assert.equal(flow.calls.length, 0);
    assert.ok(flow.conversation.every(turn => turn.content != null));
  }
});

test("a bare no to the name question is not a name: it is answered as itself, and the introductions go on", async () => {
  const flow = onboarding();
  await flow.message(null);
  await flow.message("no");
  assert.deepEqual(flow.calls.map((c) => c[1]), ["no"]);
  assert.equal(flow.saved().bot_name, undefined, "no is not a name");
  assert.equal(flow.saved().preferred_name, "Alex", "the name they were greeted by, which they did not say no to");
  assert.equal(flow.sent.at(-1).text, `Request answered.${NEXT}${WHERE_AGAIN}`);
});

test("no in Japanese is no name either", async () => {
  for (const no of ["いいえ", "いや"]) {
    const flow = onboarding();
    await flow.message(null);
    await flow.message(no);
    assert.deepEqual(flow.calls.map((c) => c[1]), [no]);
    assert.equal(flow.saved().bot_name, undefined);
  }
});

test("a refusal is answered as itself before the introductions go on", async () => {
  // 2026-12-06: "no", then "not your business" to "what would you like to
  // call me?", met a set "Nice to meet you, Sam." that ignored it.
  const flow = onboarding({ weaves: true, settings: { preferred_name: "Alex" }, readings: [{ user_name: null, guess_confirmed: null, bot_name: null, declined: true, other: null }] });
  await flow.message(null);
  await flow.message("not your business");
  assert.deepEqual(flow.calls.map((c) => c[1]), ["not your business"], "the refusal gets Closedhand's own reply");
  assert.equal(flow.sent.at(-1).text, "Request answered. **Where are you these days?** A city's plenty, so I get your timezone right.", "taken, and the next question asked at the end of that reply, its reason kept");
  assert.equal(flow.calls[0][4].introducing, "Where are you these days? A city's plenty, so I get your timezone right.");
  assert.equal(flow.saved().bot_name, undefined);
  assert.equal(flow.saved().onboarding_step, "place");
  // If that reply fails, the refusal is still taken.
  const failing = onboarding({ engineFails: true, readings: [{ user_name: null, guess_confirmed: null, bot_name: null, declined: true, other: null }] });
  await failing.message(null);
  await failing.message("not telling you");
  assert.equal(failing.sent.at(-1).text, `No problem. ${WHERE}`, "a short one stays with the question");
});

// /bug during introductions was read as the answer to the names question,
// and its card went out with the place question after it, so the "yes" to
// send the report answered where they live (report e7c36863).
test("a command, and the yes or no it waits for, stand aside from the introductions", async () => {
  const asked = "**What would you like to call me?**";
  const flow = onboarding({ settings: { onboarding_step: "names", onboarding_asked: asked, onboarding_name_asks: 1, onboarding_greeted: "Alex" } });
  await flow.message("/bug that message asked twice");
  assert.equal(flow.sent.at(-1).text, 'Send this bug report. Reply "yes" to send it, or "no" to drop it.', "the card is the last thing said");
  assert.equal(flow.saved().onboarding_step, "names", "not an answer to the names question");
  assert.equal(flow.saved().onboarding_name_asks, 1);
  await flow.message("yes");
  assert.deepEqual(flow.calls.map((c) => c[1]), ["/bug that message asked twice", "yes"], "the yes goes to the report");
  assert.equal(flow.sent.at(-1).text, `Sent to Closedhand as report abc.${NEXT}${asked}`, "then the introductions' question again, as a message of its own");
  assert.equal(flow.saved().onboarding_step, "names");
  assert.deepEqual(flow.conversation.map((m) => m.content), ["/bug that message asked twice", 'Send this bug report. Reply "yes" to send it, or "no" to drop it.', "yes", `Sent to Closedhand as report abc.${NEXT}${asked}`]);
  // Kept when the place question is asked, so it too can be asked again.
  const src = fs.readFileSync(path.join(__dirname, "../lib/onboarding.js"), "utf8");
  assert.match(src, /const question = boldQuestion\(await placeQuestion\(userId, clues\)\);\n\s+const line = met \? `\$\{met\} \$\{question\}` : question;\n\s+await saveProfileSetting\("onboarding_asked", question\);/);
  // A command's own question to answer as the first words: the names question waits for it.
  const first = onboarding();
  await first.message("/bug the setup page froze");
  assert.equal(first.sent.at(-1).text, 'Send this bug report. Reply "yes" to send it, or "no" to drop it.');
  await first.message("yes");
  assert.equal(first.sent.at(-1).text, `Sent to Closedhand as report abc.${NEXT}${asked}`);
  assert.equal(first.saved().onboarding_name_asks, 1, "asked once, after it");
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
  assert.equal(flow.sent[0].text, "I couldn't answer that just now, so ask me again in a moment. **What would you like to call me, Alex?**");
  assert.equal(flow.saved().onboarding_step, "names");
});

test("a name they won't give is not asked for again, and nothing is asked a third time", async () => {
  // 2026-12-06: "not telling you" met "And is it Sam?", twice.
  const declined = onboarding({ readings: [{ user_name: null, guess_confirmed: null, bot_name: null, declined: false, other: "hello what can you do for me" }, { user_name: null, guess_confirmed: null, bot_name: null, declined: true, other: null }] });
  await declined.message("hello what can you do for me");
  await declined.message("not telling you");
  assert.equal(declined.sent.at(-1).text, `Request answered.${NEXT}${WHERE_AGAIN}`);
  assert.equal(declined.saved().bot_name, undefined, "a refusal is never a name");
  assert.equal(declined.saved().onboarding_step, "place");
  // Read without a model, a refusal is a refusal too.
  const plain = onboarding();
  await plain.message(null);
  await plain.message("not telling you");
  assert.equal(plain.saved().bot_name, undefined);
  assert.match(plain.sent.at(-1).text, /^Request answered\.\n\n\[\[next\]\]\n\n\*\*Where are you/);
  // Asked twice without an answer, introductions go on without the names.
  const twice = onboarding({ readings: [{ user_name: null, guess_confirmed: null, bot_name: null, declined: false, other: "What's the weather?" }, { user_name: null, guess_confirmed: null, bot_name: null, declined: false, other: "And tomorrow?" }] });
  await twice.message(null);
  await twice.message("What's the weather?");
  assert.equal(twice.sent.at(-1).text, `Request answered.${NEXT}**What would you like to call me?**`);
  await twice.message("And tomorrow?");
  assert.match(twice.sent.at(-1).text, /^Request answered\.\n\n\[\[next\]\]\n\n\*\*Where are you/);
  assert.equal(twice.saved().onboarding_step, "place");
  // Asked why, it says why, and asks again at the end of that answer: a set
  // "Back to introductions." after it read as if it had been elsewhere (2026-12-10).
  const why = onboarding({ weaves: true, readings: [{ user_name: null, guess_confirmed: null, bot_name: null, declined: false, other: "Why do you need a name for yourself?" }] });
  await why.message(null);
  await why.message("Why do you need a name for yourself?");
  assert.equal(why.calls[0][4].introducing, "What would you like to call me?");
  assert.equal(why.sent.at(-1).text, "Request answered. **What would you like to call me?**");
});

test("failed profile persistence does not advance onboarding in memory", async () => {
  const flow = onboarding({ saveFails: true });
  await assert.rejects(flow.message("Find my train booking"), /database unavailable/);
  assert.equal(flow.ctx.activeUserStore.profile.settings.onboarding_step, undefined);
  assert.equal(flow.calls.length, 0);
});

test("introductions start with names: greeted by the name Closedhand has, asked only for its own", async () => {
  const flow = onboarding();
  await flow.message(null);
  assert.equal(flow.sent[0].text, "Hey Alex! Before we start, **what would you like to call me?**");
  await flow.message("Robin");
  assert.equal(flow.sent.at(-1).text, `Robin it is. ${WHERE}`);
  assert.equal(flow.saved().bot_name, "Robin");
  assert.equal(flow.saved().preferred_name, "Alex");
  await flow.message("skip");
  assert.equal(closing(flow), "No problem, tell me any time.\n\n" + welcome("**You're all set, Alex.**"));
  assert.equal(flow.saved().onboarding_step, "done");
});

test("a name two sources agree on is used from the off, over the account's", async () => {
  // The chat app and the mail agree on Sam; the account says Sammy.
  const flow = onboarding({ displayName: "Sammy Example", facts: { "profile-name": "Sam" } });
  await flow.message(null, { platformName: "Sam Example" });
  assert.equal(flow.sent[0].text, "Hey Sam! Before we start, **what would you like to call me?**");
  await flow.message("Max", { platformName: "Sam Example" });
  assert.match(flow.sent.at(-1).text, /^Max it is\./);
  assert.equal(flow.saved().preferred_name, "Sam");
});

test("a name they were greeted by that is not theirs is put right in their reply", async () => {
  // The scan read "Robbie" (from mail greeting the address); the account says Robert.
  const flow = onboarding({ displayName: "Robert H", facts: { "profile-name": "Robbie Hale" } });
  await flow.message(null);
  assert.equal(flow.sent[0].text, "Hey Robbie! Before we start, **what would you like to call me?**");
  await flow.message("no, Robert");
  assert.equal(flow.sent.at(-1).text, "Nice to meet you, Robert. **And what would you like to call me?**");
  assert.equal(flow.saved().preferred_name, "Robert");
  await flow.message("Pete");
  assert.equal(flow.sent.at(-1).text, `Pete it is. ${WHERE}`, "each name said back once, in the reply that gave it");
  // Read by the model, a no to the greeting with no name in it asks theirs, and the greeting is not taken later.
  const read = onboarding({ readings: [{ user_name: null, guess_confirmed: false, bot_name: "Pete", other: null }, { user_name: null, bot_name: null, guess_confirmed: null, other: "What's the weather?" }] });
  await read.message(null);
  await read.message("I'm not Alex, but you can be Pete");
  assert.equal(read.sent.at(-1).text, "Pete it is. **And what should I call you?**");
  await read.message("What's the weather?");
  assert.equal(read.saved().preferred_name, undefined, "the name they said no to is not theirs");
});

test("with no name to go on, it asks for both", async () => {
  const flow = onboarding({ displayName: null });
  await flow.message(null);
  assert.equal(flow.sent[0].text, "Hey! Before anything else, **what should I call you, and what would you like to call me?**");
});

test("a plan of theirs the scan found is mentioned once, in passing", async () => {
  const flow = onboarding({ settings: { welcome_highlight: "your trip to Lisbon on 12 October" } });
  await flow.message(null);
  await finish(flow);
  assert.equal(closing(flow), "No problem, tell me any time.\n\n" + welcome("**You're all set, Alex.** Looks like your trip to Lisbon on 12 October is coming up, so I'll keep an eye on that."));
});

test("a plan already under way is not called coming up", async () => {
  const flow = onboarding({ settings: { welcome_highlight: "your stay in Porto until 7 October", welcome_highlight_when: "now" } });
  await flow.message(null);
  await finish(flow);
  assert.equal(closing(flow), "No problem, tell me any time.\n\n" + welcome("**You're all set, Alex.** I see you're in the middle of your stay in Porto until 7 October, so I'll keep an eye on that."));
});

test("a failed completion write keeps onboarding open", async () => {
  const flow = onboarding({ saveFails: settings => settings.onboarding_step === "done" });
  await flow.message("hi");
  await flow.message("Robin");
  await assert.rejects(flow.message("skip"), /database unavailable/);
  assert.equal(flow.ctx.store.facts._onboarded, undefined);
  assert.equal(flow.saved().onboarding_step, "place");
});

test("where they are: a guess from their calendar, and asked to guess, it says what gave it away", async () => {
  const flow = onboarding({ settings: { calendar_timezone: "Asia/Bangkok" } });
  await flow.message(null);
  await flow.message("Robin");
  assert.equal(flow.sent.at(-1).text, "Robin it is. **Is Bangkok where you are at the moment?**");
  await flow.message("guess");
  assert.equal(flow.sent.at(-1).text, "My money's on Bangkok, going by your calendar running on Bangkok time. **Close?**");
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

test("a reply that is only a name answers the name the question asks for, whatever the model reads it as", async () => {
  // Asked both names in one message, a model read a bare "Richard" as the
  // person's name, asked for Closedhand's again, then said "Nice to meet you,
  // Richard. Richard it is."
  const flow = onboarding({ readings: [{ user_name: "Richard", bot_name: null, guess_confirmed: null, other: null }] });
  await flow.message(null);
  assert.equal(flow.saved().onboarding_asked, "**What would you like to call me?**", "the reply is read against the question asked");
  await flow.message("Richard");
  assert.equal(flow.saved().bot_name, "Richard");
  assert.equal(flow.saved().preferred_name, "Alex");
  assert.equal(flow.sent.at(-1).text, `Richard it is. ${WHERE}`);
  // With no name for them, theirs is asked first, so a lone name is theirs.
  const none = onboarding({ displayName: null, readings: [{ user_name: null, bot_name: "Richard", guess_confirmed: null, other: null }] });
  await none.message(null);
  await none.message("Richard");
  assert.equal(none.saved().preferred_name, "Richard");
  assert.equal(none.saved().bot_name, undefined);
  assert.equal(none.sent.at(-1).text, "Nice to meet you, Richard. **And what would you like to call me?**");
  const named = onboarding({ settings: { preferred_name: "Sam" } });
  await named.message(null);
  assert.equal(named.sent[0].text, "Hey Sam! Before we start, **what would you like to call me?**", "a name chosen in Settings is not asked again");
});

test("Telegram opens introductions from setup's link, which sends /start with a word after it", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../lib/platforms/telegram.js"), "utf8");
  assert.match(src, /if \(\/\^\\\/start\(\\s\|\$\)\/\.test\(msg\.text \|\| ""\)\) \{/);
  const opens = (t) => /^\/start(\s|$)/.test(t);
  assert.ok(opens("/start") && opens("/start hello"));
  assert.ok(!opens("/started") && !opens("/startle"));
  assert.match(require("node:fs").readFileSync(require("node:path").join(__dirname, "../webapp/views/setup.html"), "utf8"), /\$\("#tg-link"\)\.setAttribute\("href", state\.botLink\);/, "the link it comes from, /start with the secret that claims the bot (webapp/server.js telegramLink)");
});

// 2026-12-09: the closing line was glued to a weather forecast, and the tips
// followed as a message with nothing to say what they were. Introductions end
// with one welcome of their own, shown in every place they talk to
// Closedhand, the pinned message's tips in it where nothing is pinned: a chat
// app pins them right after, and both back to back read as a repeat
// (2026-12-10).
test("introductions end with one welcome of their own, the pinned message's tips in it only where nothing is pinned", async () => {
  for (const here of ["web", "WhatsApp", "Telegram"]) {
    const app = onboarding();
    for (const reply of ["hi", "Robin", "skip"]) await app.message(reply, { here });
    assert.equal(app.saved().onboarding_step, "done");
    const last = closing(app);
    for (const tip of TIPS) assert.equal(last.includes(`- ${tip}`), here === "web", `${here}: ${tip}`);
    assert.ok(app.shown.at(-1).reply === last, `${here}: shown in the other places`);
    assert.deepEqual(app.beats, [], `${here}: nothing more after it`);
    assert.equal(app.saved().intro.messages, app.conversation.length, "counted as introductions, so pick up where you left off never offers them");
  }
  assert.ok(require("../lib/shortcuts").shortcutsText("https://example.test/dashboard").endsWith(TIPS.join("\n\n")), "the pinned message's own words");
  for (const tip of TIPS) assert.doesNotMatch(tip, /dashboard|\bhere\b/i, "the web chat has its Dashboard button, and a message shown everywhere never says here");
});

test("introductions end by saying where else to message Closedhand, or with no chat app, where to link one", async () => {
  const ends = async (opts) => {
    const flow = onboarding();
    await flow.message("hi", opts);
    for (const reply of ["Robin", "skip"]) await flow.message(reply, opts);
    assert.equal(flow.saved().onboarding_step, "done");
    return closing(flow);
  };
  assert.ok((await ends()).includes(NO_APP));
  // 2026-12-06: setup's welcome pointed to WhatsApp alone; the conversation says it instead.
  assert.ok((await ends({ apps: ["WhatsApp"] })).includes("- **One conversation, everywhere.** Message me in the web chat or on WhatsApp, and it's the same conversation whichever you use."));
  assert.match(await ends({ here: "WhatsApp", apps: ["WhatsApp"] }), /Message me on WhatsApp or in the web chat, and it's the same conversation whichever you use\./);
  assert.match(await ends({ here: "Telegram", apps: ["WhatsApp", "Telegram"] }), /Message me on Telegram, in the web chat or on WhatsApp, and it's/);
  // Shown in every place they talk to Closedhand, so each place is named:
  // "here" read right only where it was sent (2026-12-06).
  for (const opts of [{}, { apps: ["WhatsApp"] }, { here: "WhatsApp", apps: ["WhatsApp"] }]) assert.doesNotMatch(await ends(opts), /\bhere\b/i);
  // The tips once per place: ended in a chat app, the pinned message right
  // after carries them; the web chat, with nothing pinned, keeps them here
  // (2026-12-10, read twice back to back on WhatsApp).
  for (const tip of TIPS) {
    assert.ok((await ends({ apps: ["WhatsApp"] })).includes("- " + tip));
    for (const here of ["WhatsApp", "Telegram"]) assert.ok(!(await ends({ here, apps: [here] })).includes(tip), `${here}'s pin carries the tips`);
  }
});

test("the web chat introduces someone new as the chat apps do, never someone already talking with Closedhand", () => {
  const ws = fs.readFileSync(path.join(__dirname, "../lib/web-chat-ws.js"), "utf8");
  assert.match(ws, /if \(!fileData && !project && introducing\(userId\)\) \{/);
  assert.match(ws, /await require\("\.\/onboarding"\)\.handleOnboardingMessage\(userId, userId, text, \{ apps: await require\("\.\/one-chat"\)\.linkedApps\(userId\), hello \}\);/);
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
// after it asked both again: three times in one message (2026-12-08); a set
// "Back to introductions." after an answer read as a script (2026-12-10). The
// LLM is given the one question still to ask and ends its answer on it; an
// answer that ends asking nothing has it after it, once. Not for the closing
// line, which asks nothing.
test("the LLM ends its answer on the introductions' question, asked once, and is told nothing once they are done", async () => {
  const onboardingCode = fs.readFileSync(path.join(__dirname, "../lib/onboarding.js"), "utf8");
  assert.match(onboardingCode, /await saveProfileSetting\("onboarding_step", "done"\);[\s\S]{0,260}await reply\(userId, chatId, said, request, line\);\n/, "the closing line is said once introductions are done");
  const src = fs.readFileSync(path.join(__dirname, "../lib/engine.js"), "utf8");
  const introTurn = new Function(`return ${src.match(/const introTurn = (\(question\) => `[^`]*`);/)[1]}`)();
  assert.equal(introTurn("Where are you these days?"), 'Your introductions with them are under way: answer what they said first, then end your reply by asking them this, once and in your own words, keeping any reason it gives: "Where are you these days?"');
  assert.equal((src.match(/\(opts\.introducing \? "\\n\\n" \+ introTurn\(opts\.introducing\) : ""\)/g) || []).length, 2, "in a quick reply's instructions and a full one's");
  const probes = fs.readFileSync(path.join(__dirname, "prompt-probes.js"), "utf8");
  for (const name of ["intro_ends_asking_after_aside", "intro_ends_asking_first_request", "intro_ends_asking_after_why", "intro_ends_asking_after_refusal"]) assert.match(probes, new RegExp(`name: "${name}"`), "measured, and measurable again");
  assert.match(probes, /get context\(\) \{ return require\("\.\.\/lib\/engine"\)\.introTurn\(p\.question\); \}/, "with the words the chat gives");
  // Ended asking, nothing is added; the closing reply is told nothing.
  const flow = onboarding({ weaves: true });
  for (const m of [null, "Robin", "what's the time?", "Leeds, and what's the weather?"]) await flow.message(m);
  assert.equal(flow.sent[2].text, "Request answered. **Where are you these days?** A city's plenty, so I get your timezone right.");
  assert.equal(flow.sent.filter((m) => /where are you/i.test(m.text)).length, 2, "asked, then asked once more at the end of the answer");
  assert.equal(flow.calls.at(-1)[4].introducing, null, "introductions done: the welcome follows the answer, and the LLM asks nothing for it");
  // The question an answer ends on is the one set in bold, whatever it asked on the way.
  const code = fs.readFileSync(path.join(__dirname, "../lib/onboarding.js"), "utf8");
  const boldQuestion = new Function(code.match(/function bold\([\s\S]*?\n}\n/)[0] + code.match(/function boldQuestion[\s\S]*?\n}\n/)[0] + "return boldQuestion;")();
  assert.equal(boldQuestion('You asked "what can you do?", so: plenty. What would you like to call me?'), 'You asked "what can you do?", so: plenty. **What would you like to call me?**');
  assert.equal(boldQuestion("Fair enough. Where are you these days? A city's plenty."), "Fair enough. **Where are you these days?** A city's plenty.");
});

// A setup run (2026-12-08): "hey wad bro", then "what could be better than
// wad? well ok you can be wally", was met with "Nice to meet you, wad".
test("a name they greeted Closedhand by is never taken as their own", async () => {
  // Their first words, read too, give no name: one they greet Closedhand by is
  // neither theirs nor one they chose for it.
  const flow = onboarding({ readings: [{ user_name: "wad", bot_name: "wad", guess_confirmed: null, other: null }, { user_name: "wad", bot_name: "wally", guess_confirmed: null, other: null }] });
  await flow.message("hey wad bro");
  assert.equal(flow.saved().bot_name, undefined, "a greeting names nothing");
  assert.equal(flow.sent.at(-1).text, `Request answered.${NEXT}**What would you like to call me, Alex?**`);
  await flow.message("what could be better than wad? well ok you can be wally");
  assert.equal(flow.saved().bot_name, "wally");
  assert.equal(flow.saved().preferred_name, "Alex", "the name it greeted them by, never wad");
  assert.equal(flow.sent.at(-1).text, `wally it is. ${WHERE}`);
});

// The same run: asked where they are, they asked for an Instagram DM, which
// went to a background task, and the reply was the closing line alone. Then
// (2026-12-09) a weather question in its place ended introductions with the
// question dropped and the closing line glued to the forecast.
test("something else said in place of where they are is answered, the question asked once more on its own, then the welcome after the answer", async () => {
  const dm = "send a dm on instagram to closedhand.ai, anything witty";
  const weather = "while you do that, what's the weather like tomorrow in Fernmoor?";
  const flow = onboarding({ settings: { welcome_highlight: "your trip to Lisbon on 12 October" }, readings: [
    { user_name: null, bot_name: "Robin", guess_confirmed: null, other: null },
    { place: null, agrees: null, wants_guess: false, skip: false, other: dm },
    { place: null, agrees: null, wants_guess: false, skip: false, other: weather },
  ] });
  await flow.message(null);
  await flow.message("Robin");
  await flow.message(dm);
  assert.equal(flow.sent.at(-1).text, `On it, and I'll tell you when it's done.${NEXT}${WHERE_AGAIN}`, "handed on, the question after it on its own");
  assert.equal(flow.saved().onboarding_step, "place", "not dropped");
  await flow.message(weather);
  assert.equal(flow.saved().onboarding_step, "done", "asked twice, it goes on without");
  assert.equal(closing(flow), `Request answered.${NEXT}` + welcome("**You're all set, Alex.** Looks like your trip to Lisbon on 12 October is coming up, so I'll keep an eye on that."));
  // A no to the guess, with no place in its stead, asks where then.
  const no = onboarding({ settings: { calendar_timezone: "Asia/Bangkok" } });
  for (const reply of [null, "Robin", "no"]) await no.message(reply);
  assert.equal(no.sent.at(-1).text, "**Where are you, then?** A city's plenty, so I get your timezone right.");
  assert.equal(no.saved().onboarding_step, "place");
  await no.message("no, Leeds");
  assert.match(closing(no), /^Got it, Leeds\./, "read without a model, a no then a place is the place");
});

// 2026-12-09: setup's hello said "Hi" and "Say hello back" while the names
// question had gone to WhatsApp; the keyboard slip typed under it became
// Closedhand's name, "hdjfhbfwfrsr it is."
test("setup's hello asks the first question, the conversation keeps it, and what is typed under it answers it", async () => {
  const { helloLine } = onboarding().exports();
  assert.deepEqual(JSON.parse(JSON.stringify(helloLine("Alex"))), { line: "Hi Alex. Before we start, **what would you like to call me?**", asked: "**What would you like to call me?**", name: "Alex" });
  assert.equal(helloLine(null).line, "Hello. **What should I call you, and what would you like to call me?**");
  const flow = onboarding();
  await flow.message("Robin", { hello: { name: "Alex" } });
  assert.deepEqual(flow.conversation.slice(0, 2).map((m) => [m.role, m.content]), [["assistant", "Hi Alex. Before we start, **what would you like to call me?**"], ["user", "Robin"]], "the question, then the answer to it");
  assert.deepEqual(JSON.parse(JSON.stringify(flow.shown[0])), { userId: "fixture-user", via: "web", said: null, reply: "Hi Alex. Before we start, **what would you like to call me?**" }, "shown in the other places too");
  assert.equal(flow.saved().bot_name, "Robin");
  assert.equal(flow.saved().preferred_name, "Alex", "the name it greeted them by");
  assert.equal(flow.sent.at(-1).text, `Robin it is. ${WHERE}`);
  // A hello back is met with one, and the question again.
  const hi = onboarding();
  await hi.message("hi", { hello: { name: "Alex" } });
  assert.equal(hi.sent.at(-1).text, "Hi! **What would you like to call me?**");
  assert.equal(hi.saved().preferred_name, "Alex");
  // A keyboard slip is answered as itself, and the question asked again.
  const slip = onboarding();
  await slip.message("hdjfhbfwfrsr", { hello: { name: "Alex" } });
  assert.equal(slip.saved().bot_name, undefined, "no name");
  assert.deepEqual(slip.calls.map((c) => c[1]), ["hdjfhbfwfrsr"]);
  assert.equal(slip.sent.at(-1).text, `Request answered.${NEXT}**What would you like to call me?**`);
  // Not the name it greeted them by: asked theirs.
  const not = onboarding({ readings: [{ user_name: null, guess_confirmed: false, bot_name: "Max", declined: false, other: null }] });
  await not.message("Max, and that's not my name", { hello: { name: "Alex" } });
  assert.equal(not.saved().preferred_name, undefined);
  assert.equal(not.sent.at(-1).text, "Max it is. **And what should I call you?**");
  // Begun already, the hello is not asked over it.
  const begun = onboarding({ settings: { onboarding_step: "names", onboarding_asked: "**What would you like to call me?**", preferred_name: "Alex" } });
  await begun.message("Robin", { hello: { name: "Alex" } });
  assert.ok(begun.conversation.every((m) => !/^Hi Alex\./.test(m.content)));
  assert.equal(begun.saved().bot_name, "Robin");
});

test("a keyboard slip is no name, whatever reads it; names in any script are", () => {
  const { nameLike } = onboarding().exports();
  for (const slip of ["hdjfhbfwfrsr", "sdkfjhgsd", "qwrtzpl", "zxcvbnm"]) assert.equal(nameLike(slip), false, slip);
  for (const name of ["Robin", "Bryn", "Ng", "Zo\u00eb", "R2D2", "Mary Jane", "O'Neill", "Jean-Luc", "\u674e\u96f7", "Hirschfeld"]) assert.equal(nameLike(name), true, name);
  // The model's reading of a slip as a name is not taken either.
  const src = fs.readFileSync(path.join(__dirname, "../lib/onboarding.js"), "utf8");
  assert.match(src, /if \(!nameLike\(got\.user\)\) got\.user = null;\n\s+if \(!nameLike\(got\.bot\)\) got\.bot = null;/);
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
  const flow = onboarding({ displayName: null });
  await flow.message(null);
  await flow.message("Robin");
  assert.equal(flow.saved().preferred_name, "Robin");
  await flow.message("why do you care");
  assert.equal(flow.saved().bot_name, undefined, "no name from a question");
  assert.doesNotMatch(flow.sent.at(-1).text, /why do/i);
  assert.ok(flow.calls.some((c) => c[1] === "why do you care"), "the question is answered as itself");
  // A name stays a name, even one that is also a word.
  const will = onboarding({ displayName: null });
  await will.message(null);
  await will.message("Will");
  assert.equal(will.saved().preferred_name, "Will");
});

// 2026-12-09: greeted by name, then asked "Is it <that name>? And what would
// you like to call me?". A one-word reply could have been either name, and was
// taken for Closedhand's.
test("a name Closedhand greets them by is never asked about, and a name on its own answers the one question asked", async () => {
  const flow = onboarding();
  await flow.message(null);
  assert.equal(flow.sent[0].text, "Hey Alex! Before we start, **what would you like to call me?**");
  // Their own name said back is theirs, never Closedhand's.
  await flow.message("Alex");
  assert.equal(flow.saved().preferred_name, "Alex");
  assert.equal(flow.saved().bot_name, undefined);
  assert.equal(flow.sent.at(-1).text, "Nice to meet you, Alex. **And what would you like to call me?**");
  // So too when a model reads it as Closedhand's.
  const read = onboarding({ readings: [{ user_name: null, bot_name: "Alex", guess_confirmed: null, other: null }] });
  await read.message(null);
  await read.message("Alex");
  assert.equal(read.saved().bot_name, undefined);
  assert.equal(read.saved().preferred_name, "Alex");
  // Whatever came first, the name it greets them by is never put to them as a question.
  const first = onboarding();
  await first.message("What is on my calendar tomorrow?");
  for (const f of [flow, read, first]) for (const m of f.sent) assert.doesNotMatch(m.text, /is it Alex/i);
});

test("the names a reply gives are said back in the reply to it, together, in the order given", async () => {
  const reading = () => [{ user_name: "Sam", bot_name: "Max", guess_confirmed: false, other: null }];
  const botFirst = onboarding({ readings: reading() });
  await botFirst.message(null);
  await botFirst.message("Max, and I'm Sam actually");
  assert.equal(botFirst.sent.at(-1).text, `Max it is. Nice to meet you, Sam. ${WHERE}`);
  const userFirst = onboarding({ readings: reading() });
  await userFirst.message(null);
  await userFirst.message("I'm Sam, and you can be Max");
  assert.equal(userFirst.sent.at(-1).text, `Nice to meet you, Sam. Max it is. ${WHERE}`);
  // Given one at a time, each is said back at once, and never again later on its own.
  const one = onboarding({ displayName: null });
  await one.message(null);
  await one.message("Sam");
  assert.equal(one.sent.at(-1).text, "Nice to meet you, Sam. **And what would you like to call me?**");
  await one.message("Max");
  assert.equal(one.sent.at(-1).text, `Max it is. ${WHERE}`);
  await one.message("skip");
  assert.equal(one.sent.filter((m) => /Max it is/.test(m.text)).length, 1);
  assert.equal(one.sent.filter((m) => /Nice to meet you, Sam/.test(m.text)).length, 1);
  // With a question as well, the name is said back first, then the answer,
  // which ends on the next question, as a person would reply.
  const asked = onboarding({ weaves: true, readings: [{ user_name: null, bot_name: "Max", guess_confirmed: null, other: "what's the weather?" }] });
  await asked.message(null);
  await asked.message("Max, and what's the weather?");
  assert.equal(asked.sent.at(-1).text, "Max it is.\n\nRequest answered. **Where are you these days?** A city's plenty, so I get your timezone right.");
});

// 2026-12-09: a town typed with a slip of the keys was said back as typed in
// the welcome, while later answers knew the town by its right name.
const FERNMOOR = { display_name: "Fernmoor, Fixture County, England, United Kingdom", lat: "54.97", lon: "-2.10" };
const NAMED = { user_name: null, bot_name: "Robin", guess_confirmed: null, other: null };
const placeReading = (place, written, more = {}) => ({ place, written, agrees: null, wants_guess: false, skip: false, other: null, ...more });
test("a place typed one way and read as another is put to them, and kept by its right name once they agree", async () => {
  const flow = onboarding({ places: { Fernmoor: FERNMOOR }, readings: [NAMED, placeReading("Fernmoor", "Fernmor"), placeReading(null, null, { agrees: true })] });
  await flow.message(null);
  await flow.message("Robin");
  await flow.message("Fernmor");
  assert.equal(flow.sent.at(-1).text, "**Did you mean Fernmoor?**");
  assert.equal(flow.saved().onboarding_step, "place", "asked, not taken");
  assert.equal(flow.saved().location, undefined);
  await flow.message("yes");
  assert.match(closing(flow), /^Got it, Fernmoor\. I'll keep your reminders on Fernmoor time\.\n\n/);
  assert.equal(flow.saved().location.name, "Fernmoor");
  assert.equal(flow.saved().onboarding_place_meant, null, "nothing left waiting");
  assert.ok(flow.sent.every((m) => !/Fernmor\b/.test(m.text)), "never said back as typed");
  assert.deepEqual(flow.lookups, ["Fernmoor"], "looked up once, by its right name");
  // Typed as it is written, it is simply taken.
  const right = onboarding({ places: { Fernmoor: FERNMOOR }, readings: [NAMED, placeReading("Fernmoor", "fernmoor")] });
  for (const m of [null, "Robin", "fernmoor"]) await right.message(m);
  assert.match(closing(right), /^Got it, Fernmoor\./);
  // A no to it keeps what they typed, and nothing is asked a third time.
  const no = onboarding({ places: { Fernmoor: FERNMOOR }, readings: [NAMED, placeReading("Fernmoor", "Fernmor"), placeReading(null, null, { agrees: false })] });
  for (const m of [null, "Robin", "Fernmor", "no"]) await no.message(m);
  assert.equal(no.saved().onboarding_step, "done");
  assert.match(closing(no), /^Got it, Fernmor\./);
  // With no question left (the place already asked twice), it is taken as
  // read, and the welcome says the name it was taken as.
  const late = onboarding({ places: { Fernmoor: FERNMOOR }, readings: [NAMED, placeReading(null, null, { other: "what time is it?" }), placeReading("Fernmoor", "Fernmor")] });
  for (const m of [null, "Robin", "what time is it?", "Fernmor"]) await late.message(m);
  assert.equal(late.saved().onboarding_step, "done");
  assert.match(closing(late), /^Got it, Fernmoor\./);
  assert.equal(late.saved().location.name, "Fernmoor");
  // The model is asked for the place as it is usually written, and as typed.
  const src = fs.readFileSync(path.join(__dirname, "../lib/onboarding.js"), "utf8");
  assert.match(src, /- place: the town, city or country they say they are in now, as it is usually written in English, any misspelling put right, or null\.\n- written: that place exactly as they typed it, or null\./);
});

// Where someone is lives in one place, the saved location, and every prompt
// states it the same way. Setup used to pin it as a fact too, which never
// moved: after a trip, Pulse saw the old country in the Pinned Facts and only
// a time zone for now, and hedged ("if you're still in ...").
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { locationLine } = require("../lib/location");

test("the line names the saved place, or says none is saved", () => {
  assert.equal(locationLine(null), "No location saved.");
  const line = locationLine({ name: "Testville", latitude: 12.5, longitude: 99.25, timezone: "Asia/Bangkok", updated: new Date().toISOString() });
  assert.match(line, /^User's current location: Testville \(12\.5, 99\.25\)\. Use this for all location-aware requests\.$/);
  const landed = locationLine({ name: "Testport", latitude: 1, longitude: 2, source: "flight", landedAt: "2026-01-02T03:04:05Z" });
  assert.match(landed, /Set when their flight landed at 2026-01-02T03:04:05Z/);
});

// Told in the prompt to ask where they are before a search near them, the
// chat searched at once (0 of 5); told by the search, it went to search round
// a place it guessed instead. Asked for barbers "near me", it had answered from
// such a guess, its saved place being where a flight had landed weeks before.
test("asked for something near them, the chat asks where they are first, once, unless they shared a position within the hour", async () => {
  const ctx = require("../lib/context");
  const { askWhereFirst, whereNote } = require("../lib/location");
  const told = { name: "Testville", latitude: 51.5, longitude: -0.12, updated: "2026-11-01T10:00:00Z" };
  const run = (location, fn) => ctx.runWithInheritedContext(async () => { ctx.store = { location }; return fn(); });
  const near = "Any good barbers near me open now?";
  // Not searched: the chat is told why, and how to ask.
  const note = await run(told, () => askWhereFirst("maps_search_places", "u-a", 3, near));
  assert.equal(note, whereNote(told));
  assert.equal(note, "Not searched: their saved place, Testville, was saved from what they said on 2026-11-01 and may not be where they are now. Ask where they are now, naming Testville so a yes will do; in a chat app they can send their position (attach, then Location). Search once they say.");
  for (const tool of ["maps_directions", "web_search", "web_fetch"]) assert.equal(await run(told, () => askWhereFirst(tool, "u-a", 3, near)), note, `${tool}: every place search, route and web search of that turn waits`);
  assert.equal(await run(told, () => askWhereFirst("maps_geocode", "u-a", 3, near)), null, "finding where a named place is never waits");
  // They answer: searched from what they said.
  assert.equal(await run(told, () => askWhereFirst("maps_search_places", "u-a", 4, "[replying to an earlier message: \"near me\"]\nyes, still here")), null);
  // A place they name, a fresh position or another tool: at once.
  assert.equal(await run(told, () => askWhereFirst("maps_search_places", "u-b", 1, "Any good barbers in Kentish Town?")), null);
  assert.equal(await run({ ...told, source: "shared", updated: new Date(Date.now() - 10 * 60000).toISOString() }, () => askWhereFirst("maps_search_places", "u-c", 1, near)), null);
  assert.equal(await run(told, () => askWhereFirst("weather_lookup", "u-d", 1, "Will it rain near me later?")), null, "the weather comes from the saved place");
  for (const words of ["What's nearby for lunch?", "nearest pharmacy", "How do I get to Sample Station from here?", "anything good around here"]) {
    assert.ok(await run(told, () => askWhereFirst("maps_search_places", "u-e:" + words, 1, words)), words);
  }
  assert.match(await run({ ...told, source: "shared" }, () => askWhereFirst("maps_search_places", "u-f", 1, near)), /was saved from a position they shared on 2026-11-01/, "an old position is asked about");
  assert.match(await run({ ...told, source: "flight", landedAt: "2026-11-09T18:55:00Z" }, () => askWhereFirst("maps_search_places", "u-g", 1, near)), /was set where their flight landed on 2026-11-01/);
  assert.equal(await run(null, () => askWhereFirst("maps_search_places", "u-h", 1, near)), "Not searched: no place is saved for them. Ask where they are now; in a chat app they can send their position (attach, then Location). Search once they say.");
  // A shared position's own turn mentions "nearby places", and is fresh.
  const { positionShared } = require("../lib/location");
  const pinned = { name: "Testville", latitude: 51.5, longitude: -0.12, updated: new Date().toISOString(), source: "shared" };
  assert.equal(await run(pinned, () => askWhereFirst("maps_search_places", "u-i", 1, positionShared(pinned))), null);
  // Only the chat's own loop asks, before running or prefetching the search;
  // on Telegram with the share button, elsewhere in words.
  const engine = read("lib/engine.js");
  assert.match(engine, /const whereFirst = \(b\) => require\("\.\/location"\)\.askWhereFirst\(b\.name, userId, conversation\.filter\(\(m\) => m\.role === "user" && typeof m\.content === "string"\)\.length, userMessage\);/);
  assert.match(engine, /if \(whereFirst\(b\)\) continue; \/\/ asked about, not run/);
  assert.match(engine, /result = whereAsk \? \{ _needs_location: true, ask: whereAsk \} : await/);
  // Then the next step writes the question, with no tool: left a choice, it
  // tried one way round after another until its steps ran out.
  assert.match(engine, /const whereAsk = whereFirst\(block\);\n\s*if \(whereAsk\) heldForWhere = true;/);
  // A held search shows no progress line ("Searching places" near a guess was
  // seen live) and logs as held.
  assert.match(engine, /console\.log\(whereAsk \? `Held until they say where they are: \$\{block\.name\}` : `Calling internal tool: \$\{block\.name\}`\);\n\s*\/\/ Emit tool_start event\n\s*if \(opts\.onStatusEvent && !whereAsk\) \{/);
  assert.match(engine, /if \(\(heldForWhere \|\| stoppedByThem\) && apiParams\.tools\) apiParams\.tool_choice = \{ type: "none" \};/);
  // Told to answer with no tool, the uncensored LLM sent back nothing 3 times
  // in 5: the question then goes in Closedhand's own words, never retried
  // into "Hey, what's up?".
  assert.match(engine, /if \(!finalText && heldForWhere\) finalText = require\("\.\/location"\)\.whereQuestion\(ctx\.store\.location, deliverPlatform\);\n\s*\/\/ Retry up to 2 times if the LLM returned an empty response/);
  const { whereQuestion } = require("../lib/location");
  assert.equal(whereQuestion(told, "whatsapp_linked"), "Where are you right now? Still around Testville? Say yes or tell me the area, or send your location (attach, then Location).");
  assert.equal(whereQuestion(told, "web"), "Where are you right now? Still around Testville? Say yes or tell me the area.");
  assert.equal(whereQuestion({ ...told, name: "51.5000, -0.1200" }, "telegram"), "Where are you right now? Tell me the area, or send your location (attach, then Location).");
  assert.equal(whereQuestion(null, "web"), "Where are you right now? Tell me the area.");
  for (const f of ["lib/agents.js", "lib/automations.js", "lib/pulse.js"]) assert.doesNotMatch(read(f), /askWhereFirst/, `${f} has nobody to ask`);
});

// A position sent from the phone is saved as where they are now and handed
// to the chat as a turn, the same from Telegram and linked WhatsApp.
test("a position shared from the phone is saved and answered, from Telegram and WhatsApp alike", async () => {
  const ctx = require("../lib/context");
  const maps = require("../lib/maps-fallback"), tz = require("../lib/timezone"), storage = require("../lib/storage");
  const was = { geocode: maps.geocode, zone: tz.fetchTimezoneFor, save: storage.saveStore, key: process.env.GOOGLE_MAPS_API_KEY };
  let saves = 0;
  try {
    delete process.env.GOOGLE_MAPS_API_KEY;
    maps.geocode = async (where) => { assert.equal(where, "51.5465,-0.0553"); return { formatted_address: "1 Sample Street, London E8", town: "London" }; };
    tz.fetchTimezoneFor = async () => "Europe/London";
    storage.saveStore = () => { saves++; };
    const { savePosition, positionShared } = require("../lib/location");
    const [saved, kept] = await ctx.runWithInheritedContext(async () => { ctx.store = { location: null }; const s = await savePosition(51.5465, -0.0553); return [s, ctx.store.location]; });
    assert.equal(kept, saved);
    assert.deepEqual({ ...saved, updated: null }, { name: "1 Sample Street, London E8", town: "London", latitude: 51.5465, longitude: -0.0553, updated: null, source: "shared", timezone: "Europe/London" }, "the full address, with its town beside it");
    assert.equal(saves, 1);
    assert.match(positionShared(saved), /^\[User just shared their GPS location: 1 Sample Street, London E8 \(51\.5465, -0\.0553\)\. This has been saved\./);
    maps.geocode = async () => { throw new Error("offline"); };
    tz.fetchTimezoneFor = async () => null;
    const unnamed = await ctx.runWithInheritedContext(async () => { ctx.store = { location: null }; return savePosition(1.23456, 2.5); });
    assert.equal(unnamed.name, "1.2346, 2.5000", "a place no map can name goes by its position");
    assert.equal(unnamed.timezone, undefined);
    assert.equal(unnamed.town, undefined);
    // Google's answer names the village before the post town.
    const http = require("../lib/http"), get = http.httpGet;
    process.env.GOOGLE_MAPS_API_KEY = "test-key";
    http.httpGet = async () => ({ body: JSON.stringify({ results: [{ formatted_address: "2 Mill Lane, Little Sample, Sampleham SM1 2AB, UK", address_components: [{ long_name: "Sampleham", types: ["postal_town"] }, { long_name: "Little Sample", types: ["locality", "political"] }] }] }) });
    try {
      const pinned = await ctx.runWithInheritedContext(async () => { ctx.store = { location: null }; return savePosition(52.1, -1.2); });
      assert.deepEqual([pinned.name, pinned.town], ["2 Mill Lane, Little Sample, Sampleham SM1 2AB, UK", "Little Sample"]);
    } finally { http.httpGet = get; delete process.env.GOOGLE_MAPS_API_KEY; }
  } finally {
    Object.assign(maps, { geocode: was.geocode }); tz.fetchTimezoneFor = was.zone; storage.saveStore = was.save;
    if (was.key !== undefined) process.env.GOOGLE_MAPS_API_KEY = was.key;
  }
  const telegram = read("lib/platforms/telegram.js");
  // Looked up as it arrives, kept in its turn: or taken into the reply running when it came.
  assert.match(telegram, /const saved = keepPosition\(await \(pin \|\| placeOf\(msg\.location\.latitude, msg\.location\.longitude\)\)\);\n\s+\/\/[^\n]*\n\s+if \(ctx\.foldedIn\) return;/);
  assert.match(telegram, /await answer\(userId, positionShared\(saved\), null, chatId, msg, ask\)/);
  const wa = read("lib/platforms/whatsapp-linked.js");
  assert.match(wa, /const pin = !text && !media && \(m\.locationMessage \|\| m\.liveLocationMessage\);/);
  assert.match(wa, /const pin = pinned \? require\("\.\.\/location"\)\.placeOf\(pinned\.degreesLatitude, pinned\.degreesLongitude\) : null;/);
  assert.match(wa, /const place = keepPosition\(await pin\);\n[^\n]*\n\s+if \(ctx\.foldedIn\) return;\n\s+work = atWork\(key, sentAt\);\n\s+await work\.reply\(await queuedAsk\(userId, positionShared\(place\), null, _selfJid, work\.opts\)\);/);
  assert.match(wa, /"I can handle text, pictures, videos, voice messages, files, contacts and locations\."/);
});

test("Pulse and the chat are told where the person is by the same line", () => {
  assert.match(read("lib/pulse.js"), /require\("\.\/location"\)\.locationLine\(store\.location\) \+\n\s*"\\n\\n" \+ timeContext\.timeBlock\(store\)/, "and the chat's clock, flights included");
  assert.match(read("lib/engine.js"), /out \+= "\\n\\n" \+ require\("\.\/location"\)\.locationLine\(ctx\.store\.location\);/);
});

test("setup saves the place as the location only, never as a Pinned Fact", () => {
  const onboarding = read("lib/onboarding.js");
  assert.doesNotMatch(onboarding, /profile-location/);
  assert.match(onboarding, /ctx\.store\.location = loc;\n\s*await saveProfileSetting\("location", loc\);/);
  assert.match(read("lib/tools/definitions.js"), /Where they are now is their saved location \(save_location\)\./);
  assert.match(read("migrations/063_location_is_not_a_fact.sql"), /^DELETE FROM facts WHERE key = 'profile-location';$/m, "the place setup pinned before goes");
});

// Asking for a position: only Telegram has a share button. On the web chat
// there was no bot to send one with, and the whole reply to "is it supposed
// to rain later?" failed with "Something went wrong".
test("a tool that needs a position asks with Telegram's button there, and in words everywhere else", async () => {
  const ctx = require("../lib/context");
  const { requestLocation, NO_LOCATION } = require("../lib/location");
  const sent = [];
  const bot = ctx.bot;
  try {
    ctx.bot = null;
    assert.equal(await ctx.runWithInheritedContext(async () => { ctx.activePlatform = "web"; return requestLocation("c1", "u-web", "rain later?"); }), false);
    ctx.bot = { sendMessage: async (chatId, text) => { sent.push(chatId); } };
    assert.equal(await ctx.runWithInheritedContext(async () => { ctx.activePlatform = "whatsapp_linked"; return requestLocation("c2", "u-wa", "rain later?"); }), false, "never Telegram's bot for a WhatsApp chat");
    assert.equal(await ctx.runWithInheritedContext(async () => { ctx.activePlatform = "telegram"; return requestLocation("c3", "u-tg", "rain later?"); }), true);
    assert.deepEqual(sent, ["c3"]);
    assert.equal(ctx.pendingLocationRequests["u-tg"].originalMessage, "rain later?");
    assert.equal(ctx.pendingLocationRequests["u-web"], undefined);
  } finally { ctx.bot = bot; delete ctx.pendingLocationRequests["u-tg"]; }
  assert.match(NO_LOCATION, /Ask where they are/);
  const engine = read("lib/engine.js");
  assert.match(engine, /if \(await requestLocation\(chatId, userId, originalText\)\) return null;/);
  assert.match(engine, /result = \{ error: result\.ask \|\| require\("\.\/location"\)\.NO_LOCATION \};/);
});

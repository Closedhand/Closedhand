// lib/location.js — Location helpers

const ctx = require("./context");

// Asks for a position with the app's share button; lib/platforms/telegram.js
// and line.js save the position and replay the message. Only those two have one: on the
// web and WhatsApp there was no ctx.bot to send it with (or Telegram's, for a
// WhatsApp chat), and the whole reply failed with "Something went wrong".
// Returns whether it asked; when it did not, the tool is answered with
// NO_LOCATION and the reply asks in words.
const NO_LOCATION = "No location is saved. Ask where they are (a town is enough); when they say, use maps_geocode and save_location, then answer.";
async function requestLocation(chatId, userId, originalMessage) {
  if (ctx.activePlatform === "line") {
    ctx.pendingLocationRequests[userId] = { originalMessage, chatId, timestamp: Date.now() };
    await require("./platforms/line").askWhere(chatId);
    return true;
  }
  if (ctx.activePlatform !== "telegram" || !ctx.bot) return false;
  ctx.pendingLocationRequests[userId] = { originalMessage, chatId, timestamp: Date.now() };
  await ctx.bot.sendMessage(chatId, "📍 I need your location for this. Tap the button below:", {
    reply_markup: {
      keyboard: [[{ text: "📍 Share location", request_location: true }]],
      resize_keyboard: true,
      one_time_keyboard: true,
    },
  });
  return true;
}

// Where the person is, as every prompt states it. The saved location is the
// one place this lives: it moves when they share a position, land or their
// phone's clock changes zone, which a Pinned Fact never did.
function locationLine(location) {
  if (!location) return "No location saved.";
  // A position whose town couldn't be looked up has no name.
  const named = location.name ? `${location.name} ` : "";
  // A place taken from a landing is where the plane came down, not
  // necessarily where they went next.
  const landed = location.source === "flight" && location.landedAt
    ? ` Set when their flight landed at ${location.landedAt}, so they are most likely in that area; ask if a nearer place matters.` : "";
  // Their phone's clock moved to another zone after this was saved.
  const moved = require("./phone-zone").movedZone(location);
  const stale = moved
    ? ` This is probably out of date: their phone's clock changed to ${moved} after it was saved. Use that time zone, and ask where they are before relying on the place (weather, nearby, directions).` : "";
  return `User's current location: ${named}(${location.latitude}, ${location.longitude}). ${stale ? "" : "Use this for all location-aware requests."}${landed}${stale}`;
}

// Asked for something near them, the chat finds out where they are first,
// once, unless they shared their position in the last hour: a saved place may
// be where they were, or a whole town. Told in the prompt to ask (measured
// 4 Dec, 0 of 5 asked either way), the chat searched at once; asked for barbers
// "near me", it had searched round a place it guessed, its saved place being
// where a flight had landed weeks before. Told by the search to ask, it went to
// geocode a place it guessed (3 of 5), and with the map held, to search the web
// (3 of 4), so until they answer every place search, route and web search of
// that turn is held, whatever position it is given.
// It goes by their own words: "barbers in Kentish Town" names its place.
// Only the chat asks: a task or Pulse has nobody to ask.
const SHARED = new Set(["shared", "browser"]);
const FRESH_MS = 60 * 60 * 1000;
const NEAR_THEM = /\b(near (me|here|us|by)|nearby|nearest|closest|close by|around (me|here)|round here|from here|where i am)\b/i;
const _askedWhere = new Map(); // userId -> { count: how many messages of theirs there were, at }
function fresh(location) {
  const at = Date.parse(location?.updated || "");
  return SHARED.has(location?.source) && Number.isFinite(at) && Date.now() - at <= FRESH_MS;
}
const HELD = new Set(["maps_search_places", "maps_directions", "web_search", "web_fetch"]);
function askWhereFirst(toolName, userId, theirMessages, theirWords) {
  if (!HELD.has(toolName)) return null;
  const location = ctx.store?.location;
  if (fresh(location) || !NEAR_THEM.test(String(theirWords || ""))) return null;
  // Asked within the hour: once they have said anything since, it is searched
  // from what they said.
  const asked = _askedWhere.get(userId);
  const recent = asked && Date.now() - asked.at <= FRESH_MS;
  if (recent && theirMessages > asked.count) return null;
  if (!recent) _askedWhere.set(userId, { count: theirMessages, at: Date.now() });
  return whereNote(location);
}
// What the chat is told in place of the search.
function whereNote(location) {
  const share = "in a chat app they can send their position (attach, then Location). Search once they say.";
  if (!location) return `Not searched: no place is saved for them. Ask where they are now; ${share}`;
  const named = location.name || "the place saved for them";
  const how = location.source === "flight" ? "set where their flight landed" : SHARED.has(location.source) ? "saved from a position they shared" : "saved from what they said";
  const when = Number.isFinite(Date.parse(location.updated || "")) ? ` on ${new Date(location.updated).toISOString().slice(0, 10)}` : "";
  return `Not searched: their saved place, ${named}, was ${how}${when} and may not be where they are now. Ask where they are now, naming ${named} so a yes will do; ${share}`;
}

// The question in Closedhand's own words, when the step after a held search
// writes nothing: told to answer with no tool, the uncensored LLM sent back
// nothing at all 3 times in 5 (measured 4 Dec). A place named only by its
// position is not read out.
function whereQuestion(location, platform) {
  const named = location?.name && !/^-?\d/.test(location.name) ? location.name : null;
  const pin = ["whatsapp_linked", "telegram", "line"].includes(platform);
  return `Where are you right now?${named ? ` Still around ${named}?` : ""} ${named ? "Say yes or tell" : "Tell"} me the area${pin ? ", or send your location (attach, then Location)" : ""}.`;
}

// A position shared from their phone (a location pin in a chat app):
// saved as where they are now, named by its address where a map can say, and
// handed to the chat as a turn, so what waited on it (what is near them) is
// answered.
// Where a shared pin is, named, with its timezone. Looked up as the pin
// arrives, so a reply already running can take it in (lib/fold-in.js), and
// kept as where they are (keepPosition) in the turn that takes it.
// Kept with its town or village beside the address, which the web chat's
// weather line names (webapp/server.js townOf).
async function placeOf(latitude, longitude) {
  let name = null, town = null;
  try {
    const key = process.env.GOOGLE_MAPS_API_KEY;
    if (key) {
      const top = JSON.parse((await require("./http").httpGet(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${latitude},${longitude}&key=${key}`)).body).results?.[0];
      const part = (type) => (top?.address_components || []).find((c) => (c.types || []).includes(type))?.long_name;
      name = top?.formatted_address;
      town = part("locality") || part("postal_town") || null;
    } else {
      ({ formatted_address: name, town = null } = await require("./maps-fallback").geocode(`${latitude},${longitude}`));
    }
  } catch (_) { /* named by its position */ }
  const location = { name: name || `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`, ...(town ? { town } : {}), latitude, longitude, updated: new Date().toISOString(), source: "shared" };
  const timezone = await require("./timezone").fetchTimezoneFor(latitude, longitude);
  if (timezone) location.timezone = timezone;
  return location;
}
function keepPosition(location) {
  ctx.store.location = location;
  require("./storage").saveStore();
  return location;
}
async function savePosition(latitude, longitude) { return keepPosition(await placeOf(latitude, longitude)); }
const positionShared = (location) => `[User just shared their GPS location: ${location.name} (${location.latitude}, ${location.longitude}). This has been saved. If the user was previously asking about nearby places, weather, directions, or anything location-dependent, complete that request now using the saved location.]`;

// Remove the keyboard (call after receiving location)
async function removeKeyboard(chatId, text) {
  await ctx.bot.sendMessage(chatId, text, { reply_markup: { remove_keyboard: true } });
}

module.exports = { locationLine, askWhereFirst, whereNote, whereQuestion, placeOf, keepPosition, savePosition, positionShared, requestLocation, removeKeyboard, NO_LOCATION };

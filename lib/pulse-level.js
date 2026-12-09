// How much Pulse speaks up for someone: what they chose, or Normal ("medium")
// when they never chose. Pulse is part of what Closedhand is, so someone new
// has it from the start and can turn it down or off in Settings
// (2026-12-07). Every reader of the level goes through here; the webapp, which
// can't import the bot's code, keeps the same default in webapp/server.js.
const DEFAULT_LEVEL = "medium";

function pulseLevel(settings) {
  const s = settings || {};
  return s.pulse_settings?.proactiveLevel || s.pulse_level || s.proactiveLevel || DEFAULT_LEVEL;
}

module.exports = { pulseLevel, DEFAULT_LEVEL };

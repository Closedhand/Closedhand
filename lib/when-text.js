// lib/when-text.js: when something is, as a card asking for a yes says it. On
// its own, so a card made outside a chat turn (lib/send-gate.js) can say it
// without the whole engine.
const ctx = require("./context");

// Confirmation cards showed raw ISO ("2026-07-31T13:00:00-03:00"), which asks
// the user to verify a machine format: the T is noise, -03:00 doesn't say
// "Sao Paulo", and a numeric month is read differently in different countries.
// These render the instant in ITS OWN offset, with the month spelled out and
// the zone named where we can identify it.
function _isoOffsetMinutes(iso) {
  const s = String(iso);
  if (/Z$/i.test(s)) return 0;
  const m = s.match(/([+-])(\d{2}):?(\d{2})$/);
  if (!m) return null;
  return (m[1] === "-" ? -1 : 1) * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
}

function _zoneNameForOffset(iso, offsetMin) {
  if (offsetMin === null) return "";
  // Only zones we have reason to believe the user is in: their saved location
  // and any tracked flight endpoints. Naming a random matching zone would be
  // worse than showing the raw offset.
  const cands = new Set();
  try {
    const loc = ctx.activeUserStore?.location || ctx.activeUserStore?.profile?.settings?.location;
    if (loc?.timezone) cands.add(loc.timezone);
    if (ctx.activeUserStore?.profile?.timezone) cands.add(ctx.activeUserStore.profile.timezone);
    for (const [k, raw] of Object.entries(ctx.store?.facts || {})) {
      if (!k.startsWith("flight-")) continue;
      try {
        const v = (raw && typeof raw === "object" && raw.value !== undefined) ? raw.value : raw;
        const f = typeof v === "string" ? JSON.parse(v) : v;
        if (f?.supersededBy) continue;
        if (f?.arrival?.tz) cands.add(f.arrival.tz);
        if (f?.departure?.tz) cands.add(f.departure.tz);
      } catch (_) {}
    }
  } catch (_) {}
  const at = new Date(iso);
  for (const z of cands) {
    try {
      const part = new Intl.DateTimeFormat("en-GB", { timeZone: z, timeZoneName: "longOffset" })
        .formatToParts(at).find(p => p.type === "timeZoneName")?.value || "";
      const mm = part.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
      const zoneMin = mm ? (mm[1] === "-" ? -1 : 1) * (parseInt(mm[2], 10) * 60 + parseInt(mm[3] || "0", 10)) : 0;
      if (zoneMin === offsetMin) return `${z.split("/").pop().replace(/_/g, " ")} time`;
    } catch (_) {}
  }
  const h = offsetMin / 60;
  return `UTC${h >= 0 ? "+" : ""}${Number.isInteger(h) ? h : h.toFixed(1)}`;
}

// When an event is, on one line: "Sunday, 14 March 2027, all day",
// "Friday, 13 November 2026, 10:00 to 11:00 (Sao Paulo time)". An all-day event's
// end is its last day. A time with no offset is the person's own, as the
// calendar tools write it, and one in UTC is shown where they are.
function whenText(start, end) {
  if (!start) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(start)) {
    const day = (d) => formatConfirmDateTime(d).replace(/, all day$/, "");
    return end && end > start ? `${day(start)} to ${day(end)}, all day` : formatConfirmDateTime(start);
  }
  const zone = require("./timezone");
  const tz = zone.getUserTimezone(ctx.store);
  const here = (t) => (zone.hasOffset(t) && !/Z$/i.test(t) ? t : zone.inZone(zone.eventInstant(t, tz), tz));
  const s = formatConfirmDateTime(here(start));
  const e = end ? formatConfirmDateTime(here(end)) : null;
  if (typeof s === "string") return s;
  const where = s.zone ? ` (${s.zone})` : "";
  if (e && typeof e !== "string") return e.date === s.date ? `${s.date}, ${s.time} to ${e.time}${where}` : `${s.date} at ${s.time} to ${e.date} at ${e.time}${where}`;
  return `${s.date} at ${s.time}${where}`;
}

function formatConfirmDateTime(iso) {
  // A date alone is an all-day event: no time and no zone to verify.
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(iso).trim())) {
    return new Date(String(iso).trim() + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) + ", all day";
  }
  const at = new Date(iso);
  if (isNaN(at.getTime())) return String(iso);
  const offsetMin = _isoOffsetMinutes(iso);
  let shifted;
  if (offsetMin === null) {
    // No offset: it's a naive wall-clock. Show exactly the time written,
    // not that string reinterpreted through the server's timezone.
    const p = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
    shifted = p
      ? new Date(Date.UTC(+p[1], +p[2] - 1, +p[3], +p[4], +p[5]))
      : new Date(at.getTime() + at.getTimezoneOffset() * 60000);
  } else {
    // Shift so the wall-clock we print is the one in the event's own offset
    shifted = new Date(at.getTime() + offsetMin * 60000);
  }
  const date = shifted.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const time = shifted.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  const zone = offsetMin === null ? "timezone not specified" : _zoneNameForOffset(iso, offsetMin);
  return { date, time, zone };
}

module.exports = { whenText, formatConfirmDateTime };

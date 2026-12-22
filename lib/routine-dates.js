// lib/routine-dates.js: a timetabled routine that begins on a later day, or
// stops after one.
//
// "Check the price every morning from the 4th until Christmas" had nowhere to
// be kept: a job made the routine at once, paused it, and set a reminder to
// turn it on. The first day is kept as the moment it begins where the person
// is (starts_at), the last as the moment it ends (expires_at, the same end a
// watch has).

const { zonedToUtc } = require("./timezone");
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// "2027-03-04" is a real day, or null.
function day(value) {
  const s = String(value || "").trim().slice(0, 10);
  if (!DAY.test(s)) return null;
  const at = new Date(`${s}T00:00:00Z`);
  return !isNaN(at) && at.toISOString().slice(0, 10) === s ? s : null;
}

// What was asked, as the two moments kept. { error } when it makes no sense.
function datesOf({ starts_on, ends_on }, timezone, now = Date.now()) {
  const start = starts_on && String(starts_on).toLowerCase() !== "now" ? day(starts_on) : null;
  const end = ends_on && String(ends_on).toLowerCase() !== "never" ? day(ends_on) : null;
  if (starts_on && !start && String(starts_on).toLowerCase() !== "now") return { error: `starts_on is a day as 2027-03-04, not "${starts_on}".` };
  if (ends_on && !end && String(ends_on).toLowerCase() !== "never") return { error: `ends_on is a day as 2027-03-18, not "${ends_on}".` };
  const starts = start ? zonedToUtc(`${start}T00:00:00`, timezone) : null;
  const ends = end ? zonedToUtc(`${end}T23:59:59`, timezone) : null;
  if (ends && ends.getTime() <= now) return { error: `${end} has already passed, so the routine would never run.` };
  if (starts && ends && starts >= ends) return { error: "The last day comes before the first." };
  return { starts_at: starts && starts.getTime() > now ? starts.toISOString() : null, expires_at: ends ? ends.toISOString() : null };
}

const notYet = (a, now = Date.now()) => !!a.starts_at && Date.parse(a.starts_at) > now;
const over = (a, now = Date.now()) => a.trigger_type === "scheduled" && !!a.expires_at && Date.parse(a.expires_at) <= now;

// When it runs next, or null when nothing is left between its days.
function nextRun(a, now = Date.now()) {
  // A second before it begins, so a run on the first day's very first moment counts.
  const from = notYet(a, now) ? Date.parse(a.starts_at) - 1000 : now;
  const next = require("cron-parser").parseExpression(a.trigger_cron, { tz: a.trigger_timezone || "UTC", currentDate: new Date(from) }).next().toDate();
  return a.expires_at && next.getTime() > Date.parse(a.expires_at) ? null : next;
}

module.exports = { datesOf, notYet, over, nextRun, day };

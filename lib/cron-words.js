// cron-words.js: a timetable said as a person would say it. A schedule is
// kept as a cron line ("*/30 8-22 * * *"), which once reached someone word
// for word on the card asking them to approve it. Whatever shows a timetable
// says it with this ("every 30 minutes, from 08:00 to 22:30").

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const list = (a) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);
const nth = (d) => d + ([, "st", "nd", "rd"][d % 100 > 10 && d % 100 < 14 ? 0 : d % 10] || "th");
const two = (n) => String(n).padStart(2, "0");

// One field as the numbers it stands for, or null when it can't be read.
function numbers(field, lo, hi, names = []) {
  const out = new Set();
  for (const part of String(field).toLowerCase().split(",")) {
    const m = /^(\*|[a-z0-9]+)(?:-([a-z0-9]+))?(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const num = (v) => { const at = names.findIndex((n) => n.toLowerCase().slice(0, 3) === v); return at >= 0 ? at + lo : /^\d+$/.test(v) ? Number(v) : NaN; };
    const step = Number(m[3] || 1);
    const from = m[1] === "*" ? lo : num(m[1]);
    const to = m[1] === "*" ? hi : m[2] ? num(m[2]) : m[3] ? hi : from;
    if (!(from >= lo && to <= hi && from <= to && step > 0)) return null;
    for (let i = from; i <= to; i += step) out.add(i);
  }
  return [...out].sort((a, b) => a - b);
}
// The even gap between numbers, or 0.
const gap = (a) => (a.length > 1 && a.every((v, i) => !i || v - a[i - 1] === a[1] - a[0]) ? a[1] - a[0] : 0);
// "Monday to Friday" for a run of three or more, else a list.
const run = (a, name) => (a.length > 2 && gap(a) === 1 ? `${name(a[0])} to ${name(a[a.length - 1])}` : list(a.map(name)));

function times(min, hour) {
  if (min.length === 1 && hour.length <= 4 && hour.length < 24) return { at: `at ${list(hour.map((h) => `${two(h)}:${two(min[0])}`))}` };
  const step = gap(min), hours = gap(hour);
  // Evenly round the hour, or only at some minutes of it.
  const even = min.length > 1 && step && min[0] === 0 && min[min.length - 1] + step === 60;
  const often = min.length === 60 ? "every minute" : even ? `every ${step} minutes`
    : min.length === 1 && hours === 1 ? "every hour"
    : min.length === 1 && hours > 1 ? `every ${hours} hours`
    : null;
  const window = hour.length === 24 || (min.length === 1 && hours > 1 && hour[0] === 0 && hour[hour.length - 1] + hours === 24) ? ""
    : hours === 1 || (min.length === 1 && hours) ? `, from ${two(hour[0])}:${two(min[0])} to ${two(hour[hour.length - 1])}:${two(min[min.length - 1])}` : null;
  if (often && window !== null) return { every: often + window };
  if (hour.length === 24) return { every: `every hour, at ${list(min.map((m) => `${m} minutes past`))}` };
  if (min.length * hour.length <= 8) return { at: `at ${list(hour.flatMap((h) => min.map((m) => `${two(h)}:${two(m)}`)))}` };
  return null;
}

// "every day at 08:00", "Monday to Friday at 07:30", "every 30 minutes, from
// 08:00 to 22:30"; "" when the line can't be read, never the line itself.
function cronWords(line) {
  const f = String(line || "").trim().split(/\s+/);
  if (f.length === 6) f.shift();
  if (f.length !== 5) return "";
  const min = numbers(f[0], 0, 59), hour = numbers(f[1], 0, 23), dom = numbers(f[2], 1, 31), mon = numbers(f[3], 1, 12, MONTHS);
  let dow = numbers(f[4], 0, 7, DAYS);
  if (!min || !hour || !dom || !mon || !dow) return "";
  dow = [...new Set(dow.map((d) => d % 7))].sort((a, b) => a - b);
  const time = times(min, hour);
  if (!time) return "";
  const anyDate = dom.length === 31, anyDay = dow.length === 7, anyMonth = mon.length === 12;
  // Weeks run Monday to Sunday here.
  const week = dow.map((d) => (d === 0 ? 7 : d)).sort((a, b) => a - b);
  const weekdays = week.join() === "6,7" ? "Saturday and Sunday" : run(week, (d) => DAYS[d % 7]);
  const months = anyMonth ? "" : run(mon, (m) => MONTHS[m - 1]);
  let days;
  if (anyDate && anyDay) days = anyMonth ? "every day" : `every day in ${months}`;
  // Cron runs on either when both are set.
  else if (anyDate) days = (week.length === 1 ? `every ${weekdays}` : weekdays) + (anyMonth ? "" : ` in ${months}`);
  else {
    const dates = run(dom, nth);
    days = anyMonth ? `on the ${dates} of every month` : dom.length === 1 && mon.length === 1 ? `every year on ${dom[0]} ${months}` : `on the ${dates} of ${months}`;
    if (!anyDay) days += ` and ${week.length === 1 ? `every ${weekdays}` : weekdays}`;
  }
  if (time.at) return `${days} ${time.at}`;
  return days === "every day" ? time.every : `${time.every}, ${days.replace(/^every day in/, "in")}`;
}

module.exports = { cronWords };

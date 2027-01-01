// lib/native-cards.js: what a chat app has a message of its own for.
//
// An event Closedhand put in the calendar goes to WhatsApp as an event, with
// its time and place; a person's number the answer gives goes to WhatsApp and
// Telegram as a contact, to call or save with a tap. After the answer, which
// says it all in words too, and only from what the turn really did or knows:
// the event as it was created, the number as their own contacts have it.
const MAKES_EVENT = new Set(["gcal_create_event", "outlook_cal_create_event", "caldav_create_event"]);

// An event a tool just made, or null: one at a time of day, once, still to
// come. A birthday or a day off says all it has to in words.
function eventFrom(tool, input = {}, result = null, { zone = "UTC", now = Date.now() } = {}) {
  if (!MAKES_EVENT.has(tool) || !result || result.success !== true || input.repeats) return null;
  const { hasOffset, zonedToUtc } = require("./timezone");
  const at = (raw) => {
    const s = String(raw || "").trim();
    if (!/T\d{2}:\d{2}/.test(s)) return null;
    const d = new Date(hasOffset(s) ? s : zonedToUtc(s, zone));
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const start = at(input.start), end = at(input.end);
  const title = String(input.summary || "").replace(/\s+/g, " ").trim();
  if (!start || !title || start.getTime() < now) return null;
  return { type: "event", title: title.slice(0, 100), start, end: end && end > start ? end : null, place: String(input.location || "").trim().slice(0, 200) || null };
}

// The one person whose number the answer gives: named in it, and the number
// theirs in the person's own contacts. Two numbers is a list, not a contact.
const NUMBER = /(?<![\w/=.-])\+?\d[\d ()-]{7,18}\d(?![\w/=-])/g;
const digits = (s) => String(s).replace(/\D/g, "");
function contactIn(answer, known) {
  const text = String(answer || "");
  const said = [...new Set((text.match(NUMBER) || []).map(digits).filter((d) => d.length >= 9 && d.length <= 15))];
  if (said.length !== 1 || !known) return null;
  // As it is written at home (07…) or abroad (+44 7…): the last nine tell.
  const tail = said[0].slice(-9);
  const lower = text.toLowerCase();
  const found = known.persons.map((p) => {
    const tel = p.handles.map((h) => (/^tel:\+(\d+)$/.exec(h) || /^wa:(\d{7,15})@s\.whatsapp\.net$/.exec(h) || [])[1]).find((d) => d && d.slice(-9) === tail);
    const name = tel && [p.name, ...p.names.map((n) => n.name)].filter(Boolean).find((n) => lower.includes(String(n).toLowerCase()) || lower.includes(String(n).toLowerCase().split(/\s+/)[0]));
    return tel && name ? { type: "contact", name: p.name || name, tel: `+${tel}` } : null;
  }).filter(Boolean);
  return found.length === 1 ? found[0] : null;
}

const vText = (s) => String(s || "").replace(/[\r\n]+/g, " ").replace(/([\\;,])/g, "\\$1");
const vcard = (c) => `BEGIN:VCARD\nVERSION:3.0\nN:;${vText(c.name)};;;\nFN:${vText(c.name)}\nTEL;type=CELL;type=VOICE;waid=${digits(c.tel)}:${c.tel}\nEND:VCARD`;

// A contact someone sends Closedhand, in words: its name, numbers and
// addresses, from the card the chat app gives.
function contactWords(cards) {
  const said = (cards || []).map(({ name, vcard: raw }) => {
    const lines = String(raw || "").replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
    const all = (key) => [...new Set(lines.filter((l) => new RegExp(`^(?:item\\d+\\.)?${key}[;:]`, "i").test(l)).map((l) => l.slice(l.indexOf(":") + 1).replace(/\\([\\;,])/g, "$1").trim()).filter(Boolean))];
    const who = all("FN")[0] || String(name || "").trim();
    const bits = [...all("TEL"), ...all("EMAIL"), ...all("ORG").map((o) => o.replace(/;+/g, " ").trim()), ...all("ADR").map((a) => a.split(";").map((p) => p.trim()).filter(Boolean).join(", "))].filter(Boolean);
    return who || bits.length ? `${who || "No name"}${bits.length ? `: ${bits.join(", ")}` : ""}` : null;
  }).filter(Boolean).slice(0, 30);
  if (!said.length) return null;
  return said.length === 1 ? `(shared a contact) ${said[0]}` : `(shared ${said.length} contacts)\n${said.map((s) => `- ${s}`).join("\n")}`;
}

module.exports = { MAKES_EVENT, eventFrom, contactIn, vcard, contactWords };

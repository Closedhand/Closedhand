// What Closedhand says itself in a chat app (a card that asks first, a status
// line, a notice), in the language the person writes in. The code writes and
// matches its messages in English, and the web chat puts them into the
// browser's language as it draws them; chat apps have no page to do
// that, so it is done here, as a message goes out (lib/platforms/whatsapp-linked.js,
// lib/telegram-in-app.js, lib/platforms/line.js). Someone writing Japanese once got answers in
// Japanese and the question to approve a send in English.
//
// The words are the web chat's own list (webapp/public/words-app-ja.js, read by
// webapp/public/translate.js, which says how a list works). Only what the list
// has is changed: the LLM's words, a quote, and a card's values (a recipient, a
// subject) go as they are.
const { speaker } = require("../webapp/public/translate");

const KEY = "WRITES_IN";
const LISTS = { Japanese: "../webapp/public/words-app-ja" };
// Where a line may break is a mark for pages.
const plain = (say) => (text) => { const said = say(text); return said === null ? null : said.replace(/\u200b/g, ""); };
// The dashboard's list has pieces that are mostly a name ("Added {service}",
// "{when}, from {day}"), and a sentence the LLM wrote can fall into one: a
// line is read without them, but for the chat's own below. A label, a card's
// title or a step is known by its place and is read with them, as is a name's
// value ("every {a} at {time}", which never starts a line).
const OF_THE_CHAT = new Set(["Open the page: {url}", "Earlier, in {app}:", "{name} it is.", "Did you mean {place}?", "Got it, {place}.", "You're all set, {name}.", "{why} Shall I {what}?", "Still around {place}?", "{flight} - {from} to {to}", "Departs {time}", "Arrives {time}", "Terminal {t}", "Gate {g}", "Booking ref: {ref}", "Status: {status}", "{llm} is paid until {date}.", "Your {days} end on {date}."]);
const MOSTLY_A_NAME = (key) => /^Waiting for \{/.test(key) || /\{[a-z]+\}/i.test(key) && !/^(?:[a-z]|\{(?:n|total)\} )/.test(key) && !OF_THE_CHAT.has(key) && !key.includes('"{') && key.replace(/\{[a-z]+\}/gi, "").replace(/[^A-Za-z]/g, "").length < 12;
const _say = {};
function sayer(language) {
  if (!Object.hasOwn(LISTS, language)) return null;
  if (!_say[language]) {
    const list = require(LISTS[language]);
    _say[language] = plain(speaker(Object.fromEntries(Object.entries(list).filter(([key]) => !MOSTLY_A_NAME(key)))));
    _say[language].placed = plain(speaker(list));
  }
  return _say[language];
}
// Words of theirs left standing in a line are a name, never a sentence.
const SENTENCE = /[A-Za-z][A-Za-z0-9 ,;:'’()/-]{60,}/;
// "Terminal 5, Gate B32" and "BA117 - London to New York", never "Terminal is
// off" or "Breakfast - 7 to 10".
const NOT_A_FLIGHT = /^(?:Terminal|Gate) (?!\w{1,3}(?:,|$))(?!changed to )|^(?!\W*[A-Z0-9]{2,3} ?\d{1,4}\b)[^\n]{1,60}? - .+ to /;
const holdsSentence = (said) => SENTENCE.test(said.replace(/「[^」]*」|https?:\/\/\S+|：[^\n。]*$/g, ""));

// The language they write in, kept in the settings: the one they did setup in
// ("Japanese?", webapp/server.js) until they write a message in a clear one.
// After that it takes two messages running to change it, as a text pasted to be
// translated is not their own. With nothing kept, messages go in English.
async function language() {
  return String((await require("./config").getConf(KEY).catch(() => null)) || "English").replace(/\?$/, "");
}
// The same for a reply's own language (lib/message-language.js) to a message
// too short to say: the one they last wrote a clear message in, when this one
// could be in it ("はい" after a Japanese message), otherwise the one kept;
// null until a message of theirs has said it.
let _usual = null, _latest = null, _other = null;
const LATIN = ["English", "Vietnamese"];
function usual(text = "") {
  const letters = String(text).match(/\p{L}/gu);
  const fits = _latest && (!letters || letters.every((l) => /\p{Script=Latin}/u.test(l)) === LATIN.includes(_latest));
  return fits ? _latest : _usual || _latest;
}
async function heard(text) {
  try {
    const said = String(text || "").replace(/^\[replying to [\s\S]*?"\]\n/, "").trim();
    const { getConf, setConf } = require("./config");
    const kept = String((await getConf(KEY)) || "");
    const settled = kept && !kept.endsWith("?") ? kept : null;
    _usual = settled;
    if (!said || /^[[/]/.test(said)) return;
    const { turnedTo, pasted } = require("./message-language");
    const now = turnedTo(said, kept.replace(/\?$/, "") || "English");
    if (!now) return;
    if (now === settled || !pasted(said)) _latest = now;
    if (settled === now) { _other = null; return; }
    // Nothing kept: English is at its word, another language is heard twice.
    if (!(kept.endsWith("?") || (!kept && now === "English")) && _other !== now) { _other = now; return; }
    _other = null;
    _usual = now;
    await setConf({ [KEY]: now });
  } catch (e) { console.warn(`[language] not kept: ${e.message}`); }
}

// A card's values are theirs, all but the ones Closedhand words itself.
const OUR_VALUES = /^(?:Card|Paying by|Total|Subtotal|When|Starts|Ends|Repeats|Runs):$/;
const ASKS = /(?:Reply|React 👍 or reply) (?:"(?:yes|no)" to|1, 2 or both|with its number)/;
const TAGGED = /\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^()\s]+)\)/g;

// One line's words, with what is bold or a link numbered as the list has it.
function words(say, line) {
  const inside = [];
  const key = line.replace(TAGGED, (whole, bold, label, url) => {
    inside.push(bold !== undefined ? (t) => `**${t}**` : (t) => `[${t}](${url})`);
    return `<${inside.length}>${bold ?? label}</${inside.length}>`;
  });
  const back = (t) => t.replace(/<(\d+)>(.*?)<\/\1>/g, (_, n, t2) => (inside[n - 1] ? inside[n - 1](t2) : t2));
  // An address after the last sentence is nobody's words.
  const [, said, address = ""] = /^(.*[.!?:])( (?:https?:\/\/|[\w-]+\.)\S+)$/.exec(key) || [null, key];
  const known = (t) => { const s = /^[a-z][^.\s]*(?:\s|$)/.test(t) && line.startsWith(t) || NOT_A_FLIGHT.test(t) ? null : say(t); return s !== null && holdsSentence(s) ? null : s; };
  const whole = known(key) ?? (address && known(said) !== null ? known(said) + address : null);
  if (whole !== null || !inside.length) return whole === null ? null : back(whole);
  // Piece by piece: the bold start, and the sentence after it.
  let all = true;
  const pieces = key.split(/(<\d+>.*?<\/\d+>)/).map((piece) => {
    const tag = /^<(\d+)>(.*)<\/\1>$/.exec(piece), t = tag ? tag[2] : piece;
    if (!/[A-Za-z]/.test(t)) return back(piece);
    const said = known(t);
    if (said === null) { all = false; return back(piece); }
    return (/^\s/.test(t) ? " " : "") + (tag ? back(`<${tag[1]}>${said}</${tag[1]}>`) : said) + (/\s$/.test(t) ? " " : "");
  });
  return all ? pieces.join("") : null;
}

// A step while Closedhand works ("_Searching your email…_", "✅ Reading a page (1.2s)").
function step(say, line) {
  const m = /^(_|(?:✅|❌|🔵) )([\s\S]*?)(…_|_|\.\.\.|…)?( \(\d+(?:\.\d+)?s\))?$/u.exec(line);
  if (!m || (m[1] === "_" && !/_$/.test(m[3] || ""))) return null;
  const said = say(m[2]) ?? say(`${m[2]}…`)?.replace(/…$/, "") ?? null;
  return said === null ? null : m[1] + said + (m[3] || "") + (m[4] || "");
}

function ask(say, line) {
  return line.replace(/(React 👍 or reply|Reply) ("(?:yes|no)" to [^\n]*? or "(?:yes|no)" [^\n.]*\.)/, (whole, how, rest) => {
    const said = say(`Reply ${rest}`) ?? say(`Reply ${rest.replace(/, or "/, ' or "')}`);
    return said === null ? whole : said + (how === "Reply" ? "" : say("#thumb") ?? "");
  });
}

function turned(text, lang) {
  const say = sayer(lang);
  if (!say || typeof text !== "string" || !/[A-Za-z]/.test(text)) return text;
  const card = ASKS.test(text);
  let sure = true; // every line is Closedhand's own
  const parts = text.split(/(```[\s\S]*?```)/).map((part, i) => {
    if (i % 2) return [part];
    return part.split("\n").map((line) => {
      if (/^\s*>/.test(line)) return line;
      if (!/[A-Za-z]/.test(line)) { if (/\p{L}/u.test(line)) sure = false; return line; }
      const [, mark, body] = /^(\s*(?:[-•] |\d+[.)] )?)([\s\S]*)$/.exec(line);
      const doing = step(say.placed, body);
      if (doing !== null) return mark + doing;
      const field = /^\*\*([^*\n]+:)\*\*(?: (.*))?$/.exec(body);
      if (field) {
        const label = say.placed(field[1]);
        if (label !== null) return `${mark}**${label}**${field[2] === undefined ? "" : ` ${(OUR_VALUES.test(field[1]) && say.placed(field[2])) || field[2]}`}`;
      }
      const said = (card && /^\*\*[^*]+\*\*$/.test(body) ? words(say.placed, body) : null) ?? words(say, body) ?? (ASKS.test(body) ? words(say, ask(say, body)) ?? sentences(say, ask(say, body)) : null);
      if (said === null) { sure = false; return line; }
      return { line, said: mark + said, long: body.length > 24 || /^\[[^\]\n]+\]$/.test(body) || body.startsWith("**") };
    });
  });
  return parts.map((lines) => lines.map((l) => (typeof l === "string" ? l : card || sure || l.long ? l.said : l.line)).join("\n")).join("");
}
// The question's line is said already, beside sentences still to say.
function sentences(say, line) {
  return line.split(/(?<=[。.!?]) ?(?=[A-Z])/).map((s) => (/^[\x00-\x7f]*$/.test(s) ? say(s) ?? s : s)).join("");
}

// text as the person reads it. Never fails a send: what can't be put into
// their language goes in English.
async function inTheirLanguage(text) {
  try { return turned(text, await language()); }
  catch (e) { console.warn(`[language] sent as written: ${e.message}`); return text; }
}

module.exports = { inTheirLanguage, turned, heard, usual, language, KEY };

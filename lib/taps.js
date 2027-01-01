// lib/taps.js: answering with a tap instead of typing.
//
// A message that ends on one clear offer ("Want me to add it to your
// calendar?") takes a tap as its yes: a 👍 in WhatsApp, a Yes button in
// Telegram. So does a card waiting for a yes, and options to pick from
// (lib/choices.js) are a poll in WhatsApp and buttons in Telegram. A tap says
// what typing it as a reply to that message would, so everything that reads
// an answer reads it the same way. Paying and trusting a site from now on
// take the word itself, never a tap.
//
// What each message offered is kept across restarts: a poll sent before an
// update once could not be answered after it.
const fs = require("fs");
const path = require("path");

const FILE = () => path.join(process.env.STORAGE_DIR || path.resolve(__dirname, "../storage"), "chat-taps.json");
const MOST = 300;
// An offer is for now: a 👍 a week later is as likely a thank you.
const OFFER_MS = 2 * 24 * 60 * 60 * 1000;

let _kept = null;
function kept() {
  if (_kept) return _kept;
  try { _kept = new Map(Object.entries(JSON.parse(fs.readFileSync(FILE(), "utf8")))); } catch (_) { _kept = new Map(); }
  return _kept;
}
function save() {
  while (kept().size > MOST) kept().delete(kept().keys().next().value);
  // Readable by its owner alone: a poll's secret is in it.
  try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(Object.fromEntries(kept())), { mode: 0o600 }); }
  catch (e) { console.error("[taps] not kept:", e.message); }
}
function keep(id, tap) { if (!id) return; kept().delete(String(id)); kept().set(String(id), { at: Date.now(), ...tap }); save(); }
const get = (id) => kept().get(String(id)) || null;
function drop(id) { if (kept().delete(String(id))) save(); }

// The one thing a message offers to do, as it asks it, or null. Only a last
// sentence that asks the go-ahead for something Closedhand would do: not a
// choice between two ("or"), and not a card's own reply line.
const OFFER = /^(?:(?:so|and|also|then),?\s+)?(?:(?:do you )?want me to|would you like me to|should i|shall i|(?:do you )?want me on)\b/i;
const EITHER = /\bor\b/i;
function offerIn(text) {
  // Its emphasis aside: a whole line in bold is an offer like any other.
  const last = (require("./follow-on").parts(text).at(-1) || "").replace(/[*_`]/g, "");
  if (/\breply "?yes"?/i.test(last) || /\[\[choices:/i.test(last)) return null;
  const { question } = require("./choices").lastQuestion(last.trim());
  const whole = question || (/^[^\n.!?]+\?$/.test(last.trim()) ? last.trim() : null);
  const plain = String(whole || "").trim();
  if (!plain || plain.length > 220 || !OFFER.test(plain) || EITHER.test(plain)) return null;
  return plain;
}
const live = (tap, now = Date.now()) => !!tap && now - tap.at < OFFER_MS;

// A yes as a reply to the message that offered it.
const quoted = (s) => String(s || "").substring(0, 300).replace(/[\uD800-\uDBFF]$/, "").replace(/"\]/g, "\" ]");
const asReply = (said, answer = "yes") => `[replying to Closedhand's message: "${quoted(said)}"]\n${answer}`;
// The buttons a Telegram message takes: yes and no for a card waiting for
// one, the options to pick from, or a yes to its offer. Each says its answer
// when tapped (lib/platforms/telegram.js); none for anything else.
function buttons(text, { choices = null, waiting = null } = {}) {
  const offer = waiting || choices ? null : offerIn(text);
  const options = waiting ? ["Yes", "No"].map((label) => ({ label, mine: true, says: asReply(waiting.card || waiting.asked?.text, label.toLowerCase()) }))
    : choices ? choices.map((label) => ({ label, says: label }))
    : offer ? [{ label: "Yes", mine: true, says: asReply(offer) }] : [];
  if (!options.length) return [];
  const id = require("crypto").randomBytes(9).toString("base64url");
  keep(id, { options, ...(waiting ? { card: waiting.id } : offer ? { offer } : {}) });
  const row = options.map((o, i) => ({ text: o.label, callback_data: `tap:${id}:${i}` }));
  return choices ? row.map((b) => [b]) : [row];
}
// What a button says, once: { says, label }, or null when it is over.
function tapped(id, n, { isOpen = () => true } = {}) {
  const tap = get(id), option = tap?.options?.[n];
  if (!option) return null;
  drop(id);
  if (tap.card ? !isOpen(tap.card) : tap.offer && !live(tap)) return null;
  return option;
}

const TOO_LATE = "That one isn't waiting for a yes any more, so nothing was done just now. Ask again if you still want it.";

module.exports = { buttons, tapped, keep, get, drop, offerIn, live, asReply, TOO_LATE, OFFER_MS };

// What a chat message is about, as Pulse is shown it (lib/chat-thread.js): a
// dad's answer to a sister's question was told as an answer to the person's
// own photo from days before.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { followNotes, withRelation, WHAT_IT_ANSWERS } = require("../lib/chat-thread");
const people = require("../lib/people");

const msg = (sender, iso, text, chat = "family@g.us") => ({ source: "whatsapp", type: "message", external_id: `${chat}-${iso}`, received_at: iso, data: { chat, sender, date: iso, text } });
const photo = msg("me", "2026-12-08T18:20:00Z", "[file: photo.jpg] Lamp kit came with a yellow end and a stick missing");
const jar = msg("Mia", "2026-12-11T08:12:00Z", "There's a piece missing from the kefir jar");
const bowl = msg("Rowan", "2026-12-11T08:41:00Z", "I think it was the plastic bowl");
const thumb = msg("Ana", "2026-12-11T08:30:00Z", '[reacted 👍 to a message from Mia: "There\'s a piece missing"]');
const read = (rows) => async (chat, until) => rows.filter((r) => r.data.chat === chat && Date.parse(r.received_at) <= until).reverse();

test("a message carries the one it follows, never an older one like it", async () => {
  const note = (await followNotes([bowl], read([photo, jar, thumb, bowl]))).get(bowl);
  assert.match(note, /Mia's message just before it/);
  assert.match(note, /kefir jar/);
  assert.doesNotMatch(note, /Lamp|reacted/);
});

test("two in a row from one person both follow what the other said", async () => {
  const more = msg("Rowan", "2026-12-11T08:42:00Z", "Will look in the shed");
  const notes = await followNotes([more, bowl], read([jar, bowl, more]));
  assert.match(notes.get(more), /kefir jar/);
  assert.match(notes.get(bowl), /kefir jar/);
});

test("days later it opens something new, a quoted reply says so itself, and their own message is theirs", async () => {
  const late = msg("Rowan", "2026-12-14T09:00:00Z", "Found it");
  assert.match((await followNotes([late], read([jar, late]))).get(late), /nothing was said in that chat in the 12 hours before/);
  const quoted = msg("Rowan", "2026-12-11T08:41:00Z", '[replying to a message from me: "Lamp kit"]\nI have the stick');
  assert.equal((await followNotes([quoted], read([jar, quoted]))).size, 0);
  const answer = msg("Rowan", "2026-12-08T18:30:00Z", "Try the box");
  assert.match((await followNotes([answer], read([photo, answer]))).get(answer), /their own message just before it/);
});

test("a read that fails leaves the note off, never the message", async () => {
  assert.equal((await followNotes([bowl], async () => { throw new Error("down"); })).size, 0);
  assert.equal((await followNotes([{ type: "event", data: {} }, null], read([]))).size, 0);
});

test("in a group, a talk they took no part in says who it is between and who else you could be", async () => {
  const m = (n, sender, min, text) => ({ type: "message", external_id: n, data: { chat: "9@g.us", sender, text, date: new Date(Date.UTC(2026, 0, 9, 12, min)).toISOString() } });
  const talk = [m("old", "Connie", -900, "nice one"), m("me1", "me", -600, "great night"), m("a", "Rory", 0, "We on for Saturday?"), m("b", "Callum", 1, "Yeah"), m("c", "Callum", 5, "Would an early one work for you both?")];
  const noted = async (rows, all) => { const n = await followNotes(rows, async () => [...all].reverse()); return rows.map((r) => n.get(r)); };
  const [first, last] = await noted([talk[2], talk[4]], talk);
  for (const x of [first, last]) assert.match(x, /^a talk between (Rory and Callum|Callum and Rory) that they have taken no part in; "you" in it is one of those talking or the others in the group \(Connie\), and is them only where their name is used/);
  const joined = [...talk, m("me2", "me", 6, "early is good"), m("d", "Callum", 7, "Great, 3 then?")];
  assert.doesNotMatch((await noted([joined.at(-1)], joined))[0], /a talk between/, "theirs once they wrote in it");
  const quoted = m("q", "Rory", 400, '[replying to a message from me: "great night"]\nCan you send the photos?');
  assert.equal((await noted([quoted], [...talk, quoted]))[0], undefined, "nor when it answers what they wrote");
});

test("someone who is their dad is shown as that, and only when one person fits", () => {
  const known = people.build({ facts: { "family-father": { value: "Sam's father is Rowan.", category: "person", subject: "Rowan" } }, userName: "Sam" });
  assert.equal(withRelation(bowl, known).data.sender, "Rowan, your dad");
  assert.equal(bowl.data.sender, "Rowan", "the row itself is left alone");
  assert.equal(withRelation(jar, known), jar);
  assert.equal(withRelation(photo, known), photo);
});

test("noticing, the writer and the check all read the rule", () => {
  assert.match(WHAT_IT_ANSWERS, /never an earlier message it only resembles/);
  assert.match(WHAT_IT_ANSWERS, /on the phone and in person/);
  for (const f of ["pulse-triage.js", "pulse.js", "nudge-gate.js"]) {
    assert.match(fs.readFileSync(path.join(__dirname, "../lib", f), "utf8"), /require\("\.\/chat-thread"\)\.WHAT_IT_ANSWERS/, f);
  }
});

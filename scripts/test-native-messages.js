// Messages of a chat app's own kind: several pictures as one album
// (lib/albums.js), an event Closedhand made and a contact it gave
// (lib/native-cards.js), and what the person may send: videos, contacts and
// stickers as well as words and pictures. Invented people and numbers.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const cards = require("../lib/native-cards");
const albums = require("../lib/albums");

test("pictures sent together go as one album, in order; one alone goes as it always did", async () => {
  const sent = [];
  const album = async (items) => { sent.push(items.map((i) => i.filename)); };
  const item = (filename) => ({ filename, alone: async () => { sent.push(filename); } });
  await Promise.all(["a.png", "b.png", "c.png"].map((f) => albums.add("telegram", "1", item(f), album)));
  await albums.add("telegram", "1", item("d.png"), album);
  assert.deepEqual(sent, [["a.png", "b.png", "c.png"], "d.png"]);
});

test("what is waiting goes before the reply, and an album turned down goes one by one", async () => {
  const sent = [];
  const item = (filename) => ({ filename, alone: async () => { sent.push(filename); } });
  const no = async () => { throw new Error("not here"); };
  albums.add("telegram", "2", item("a.png"), no);
  albums.add("telegram", "2", item("b.png"), no);
  await albums.flush("telegram", "2");
  sent.push("the reply");
  assert.deepEqual(sent, ["a.png", "b.png", "the reply"]);
  await assert.rejects(albums.add("telegram", "2", { alone: async () => { throw new Error("offline"); } }, no), /offline/);
});

test("an event it made at a time still to come is an event card; a whole day, a repeat or a failure is not", () => {
  const now = Date.parse("2027-03-01T09:00:00Z");
  const input = { summary: "Dinner with Robin", start: "2027-03-05T19:30:00", end: "2027-03-05T21:30:00", location: "Corran Bakehouse" };
  const at = (over, result = { success: true }, tool = "gcal_create_event") => cards.eventFrom(tool, { ...input, ...over }, result, { zone: "Europe/Lisbon", now });
  const e = at({});
  assert.deepEqual([e.title, e.start.toISOString(), e.end.toISOString(), e.place], ["Dinner with Robin", "2027-03-05T19:30:00.000Z", "2027-03-05T21:30:00.000Z", "Corran Bakehouse"]);
  assert.equal(at({ start: "2027-03-05T19:30:00+09:00" }).start.toISOString(), "2027-03-05T10:30:00.000Z");
  assert.equal(at({ start: "2027-03-05", end: "2027-03-06" }), null);
  assert.equal(at({ repeats: "weekly" }), null);
  assert.equal(at({ start: "2027-02-05T19:30:00" }), null);
  assert.equal(at({}, { error: "no" }), null);
  assert.equal(at({}, { success: true }, "gcal_delete_event"), null);
});

test("a contact is the one known person whose own number the answer gives", () => {
  const people = require("../lib/people");
  const known = people.build({ names: [["tel:+447700900123", "Robin Vale", "saved"], ["tel:+447700900456", "Dana Holt", "saved"]].map(([handle, name, kind]) => ({ handle, name, kind })) });
  if (!known.persons.length) known.persons.push({ name: "Robin Vale", names: [], handles: ["tel:+447700900123"] }, { name: "Dana Holt", names: [], handles: ["tel:+447700900456"] });
  assert.deepEqual(cards.contactIn("Robin’s number is 07700 900123.", known), { type: "contact", name: "Robin Vale", tel: "+447700900123" });
  assert.equal(cards.contactIn("Dana is on 07700 900123.", known), null, "not that person's number");
  assert.equal(cards.contactIn("Robin 07700 900123, Dana 07700 900456", known), null, "a list");
  assert.equal(cards.contactIn("The bakery is on 020 7946 0958.", known), null, "nobody they know");
  assert.equal(cards.contactIn("Order 447700900123456789 has shipped to Robin.", known), null);
  assert.match(cards.vcard({ name: "Vale; Robin", tel: "+447700900123" }), /FN:Vale\\; Robin\nTEL;[^\n]*waid=447700900123:\+447700900123\nEND:VCARD$/);
});

test("a contact they share is read in words", () => {
  const vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Vale;Robin;;;\r\nFN:Robin Vale\r\nitem1.TEL;waid=447700900123:+44 7700 900123\r\nEMAIL;type=HOME:robin@vale.example\r\nORG:Larkford Rowing;\r\nEND:VCARD";
  assert.equal(cards.contactWords([{ vcard }]), "(shared a contact) Robin Vale: +44 7700 900123, robin@vale.example, Larkford Rowing");
  assert.match(cards.contactWords([{ vcard }, { name: "Dana", vcard: "TEL:+447700900456" }]), /^\(shared 2 contacts\)\n- Robin Vale[^\n]*\n- Dana: \+447700900456$/);
  assert.equal(cards.contactWords([]), null);
});

test("WhatsApp's own library builds each of them", async () => {
  let b;
  try { b = await import("@whiskeysockets/baileys"); } catch (_) { return; } // CI's unit job has no packages
  const make = (content) => b.generateWAMessageContent(content, { upload: async () => ({}) });
  const start = new Date("2027-03-05T19:30:00Z");
  const event = (await make({ event: { name: "Dinner", startDate: start, location: { name: "Corran Bakehouse" } } })).eventMessage;
  assert.deepEqual([event.name, Number(event.startTime), event.location.name], ["Dinner", start / 1000, "Corran Bakehouse"]);
  const one = { name: "Robin Vale", tel: "+447700900123" };
  const contact = (await make({ contacts: { displayName: one.name, contacts: [{ displayName: one.name, vcard: cards.vcard(one) }] } })).contactMessage;
  assert.equal(contact.displayName, "Robin Vale");
  const album = (await make({ album: { expectedImageCount: 2, expectedVideoCount: 1 } })).albumMessage;
  assert.deepEqual([album.expectedImageCount, album.expectedVideoCount], [2, 1]);
});

test("videos, contacts and stickers are taken in both apps, and nothing sent is captioned with its file name", () => {
  const wa = read("lib/platforms/whatsapp-linked.js"), tg = read("lib/platforms/telegram.js");
  assert.match(wa, /m\.stickerMessage \? "image" : m\.videoMessage \|\| m\.ptvMessage \? "document" : null;/);
  assert.match(wa, /extractText\(msg\) \|\| \(isSelfJid\(jid\) \? sharedContacts\(m\) : ""\)/);
  assert.match(tg, /const moving = msg\.video \|\| msg\.video_note \|\| msg\.animation;/);
  assert.match(tg, /if \(msg\.contact\) msg = /);
  assert.doesNotMatch(wa, /caption: filename/);
  for (const app of [wa, tg]) assert.match(app, /I can handle text, pictures, videos, voice messages, files, contacts and locations\./);
});

// The Mac's Messages, Contacts, Reminders and Notes are kept like every
// connection (lib/services/mac-sources.js, AGENTS.md): each item whole on a
// cached row of its own source and kind, indexed by the one entry, a
// message's files listed on its row and fetched by data-access.js, and what
// the Mac no longer has taken out. Invented people, numbers and notes only;
// the Mac and the database are stand-ins.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const stub = (file, exports) => {
  const p = require.resolve(path.join(ROOT, file));
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

// The database, in memory: the few calls mac-sources and the digest make.
const db = { data_cache: [], facts: [], data_vectors: [], user_bridges: [{ user_id: "u1", status: "connected" }], profiles: [{ id: "u1", timezone: "UTC" }] };
function from(table) {
  const filters = [];
  let op = "select", range = null;
  const rows = () => (db[table] || []).filter((r) => filters.every(([k, v, inList]) => {
    const value = k.startsWith("data->>") ? r.data?.[k.slice(7)] : r[k];
    return inList ? v.includes(value) : value === v;
  }));
  const chain = {
    select: () => chain, order: () => chain, limit: () => chain, gte: () => chain,
    eq: (k, v) => { filters.push([k, v]); return chain; },
    in: (k, v) => { filters.push([k, v, true]); return chain; },
    range: (a, b) => { range = [a, b]; return chain; },
    delete: () => { op = "delete"; return chain; },
    maybeSingle: async () => ({ data: rows()[0] || null, error: null }),
    single: async () => ({ data: rows()[0] || null, error: null }),
    upsert: async (row) => {
      const at = db[table].findIndex((r) => r.user_id === row.user_id && r.key === row.key);
      if (at >= 0) db[table][at] = row; else db[table].push(row);
      return { error: null };
    },
    then: (res, rej) => {
      if (op === "delete") {
        const gone = new Set(rows());
        deleted.push(...[...gone].map((r) => `${table}:${r.external_id}`));
        db[table] = db[table].filter((r) => !gone.has(r));
        return Promise.resolve({ error: null }).then(res, rej);
      }
      const out = range ? rows().slice(range[0], range[1] + 1) : rows();
      return Promise.resolve({ data: out, error: null }).then(res, rej);
    },
  };
  return chain;
}
const deleted = [];
stub("user-store.js", { supabase: { from } });

// What was saved and indexed.
const saved = [];
stub("lib/services/data-sync.js", {
  upsertCacheItems: async (userId, source, type, items) => {
    for (const item of items || []) {
      saved.push(`${source}/${type}:${item.external_id}`);
      const row = { user_id: userId, source, type, external_id: item.external_id, data: item };
      const at = db.data_cache.findIndex((r) => r.source === source && r.external_id === item.external_id);
      if (at >= 0) db.data_cache[at] = row; else db.data_cache.push(row);
    }
  },
});
const indexed = [];
stub("lib/services/usi.js", { indexItems: async (userId, service, kind, items) => { indexed.push(...items.map((i) => ({ service, kind, ...i }))); return { indexed: items.length } } });

// The Mac, answering each action as the Mac app would.
const mac = { asked: [], answers: {} };
stub("lib/services/bridge-relay.js", {
  bridgeRequest: async (userId, action, params) => {
    mac.asked.push({ action, params });
    const answer = mac.answers[action];
    return typeof answer === "function" ? answer(params) : answer;
  },
});

const mac_sources = require("../lib/services/mac-sources");
const { addressKey } = mac_sources._test;

const fresh = () => { saved.length = 0; indexed.length = 0; deleted.length = 0; mac.asked = []; };
const rowsOf = (source) => db.data_cache.filter((r) => r.source === source).map((r) => r.data);

const CONTACTS = [
  { id: "C1:ABPerson", name: "Priya Lane", given: "Priya", family: "Lane", nickname: "", company: "Northwind Dental", department: "", title: "Hygienist",
    emails: [{ label: "work", value: "priya@northwind.example" }], phones: [{ label: "mobile", value: "07700 900123" }],
    addresses: [{ label: "home", value: "4 Elm Row\nBath" }], birthday: "--03-14", urls: [] },
  { id: "C2:ABPerson", name: "Tom Okafor", given: "Tom", family: "Okafor", nickname: "", company: "", department: "", title: "",
    emails: [], phones: [{ label: "mobile", value: "+44 7700 900456" }], addresses: [], birthday: "", urls: [] },
];

test("contacts are kept whole, saved again only when changed, and one deleted on the Mac leaves the cache and the index", async () => {
  fresh();
  mac.answers["contacts.list"] = CONTACTS;
  for (const k of ["messages.list", "reminders.list", "notes.list"]) mac.answers[k] = { error: `${k.split(".")[0]} is switched off in the Closedhand menu in the menu bar.` };
  await mac_sources.syncMacSources("u1");
  assert.deepEqual(saved, ["mac_contacts/contact:mc-C1:ABPerson", "mac_contacts/contact:mc-C2:ABPerson"]);
  const priya = rowsOf("mac_contacts").find((c) => c.title === "Priya Lane");
  assert.equal(priya.text, "Priya Lane\nHygienist, Northwind Dental\nmobile: 07700 900123\nwork: priya@northwind.example\nhome: 4 Elm Row, Bath\nBirthday: 03-14");
  assert.deepEqual(indexed.map((i) => [i.service, i.kind, i.external_id, i.metadata.source_name, i.metadata.title]),
    [["mac_contacts", "contact", "mc-C1:ABPerson", "Contacts", "Priya Lane"], ["mac_contacts", "contact", "mc-C2:ABPerson", "Contacts", "Tom Okafor"]]);

  fresh();
  await mac_sources.syncMacSources("u1");
  assert.deepEqual(saved, [], "nothing changed, nothing saved again");

  fresh();
  mac.answers["contacts.list"] = [CONTACTS[0]];
  await mac_sources.syncMacSources("u1");
  assert.deepEqual(deleted, ["data_cache:mc-C2:ABPerson"], "the contact deleted on the Mac");
  mac.answers["contacts.list"] = CONTACTS;
  await mac_sources.syncMacSources("u1");
});

test("a number is matched however it is written, an address by its letters", () => {
  assert.equal(addressKey("+44 7700 900123"), addressKey("07700 900123"));
  assert.equal(addressKey("Priya@Northwind.example"), "priya@northwind.example");
});

test("messages are kept as every chat's are, named from Contacts, with their files, read on from where the last pass got to", async () => {
  fresh();
  db.facts = [];
  mac.answers["messages.list"] = ({ after }) => after > 0 ? { messages: [], chats: {}, last: after, top: 12, more: false } : {
    messages: [
      { rowid: 10, guid: "G-10", text: "Your cleaning is moved to Thursday 3pm at the Bath practice. Reply YES to confirm, or call us to choose another time.", date: Date.parse("2026-12-08T10:00:00Z"), from_me: false, handle: "+447700900123", service: "iMessage", chat: "iMessage;-;+447700900123" },
      { rowid: 11, guid: "G-11", text: "Thanks, see you then", date: Date.parse("2026-12-08T10:05:00Z"), from_me: true, handle: "", service: "SMS", chat: "SMS;-;+447700900123" },
      { rowid: 12, guid: "G-12", text: "look", date: Date.parse("2026-12-08T11:00:00Z"), from_me: false, handle: "+447700900456", service: "iMessage", chat: "chat555",
        files: [{ key: "77", name: "IMG_0042.heic", mime: "image/heic", size: 2048000 }] },
    ],
    chats: {
      "iMessage;-;+447700900123": { name: "", identifier: "+447700900123", group: false, people: ["+447700900123"] },
      "SMS;-;+447700900123": { name: "", identifier: "+447700900123", group: false, people: ["+447700900123"] },
      chat555: { name: "", identifier: "chat555", group: true, people: ["+447700900123", "+447700900456"] },
    },
    last: 12, top: 12, more: false,
  };
  await mac_sources.syncMacSources("u1", { only: ["Messages"] });
  const rows = rowsOf("imessage");
  assert.deepEqual(rows.map((m) => [m.external_id, m.chat, m.chat_name, m.sender, m.text, m.via]), [
    ["im-G-10", "+447700900123", "Priya Lane", "Priya Lane", "Your cleaning is moved to Thursday 3pm at the Bath practice. Reply YES to confirm, or call us to choose another time.", "iMessage"],
    ["im-G-11", "+447700900123", "Priya Lane", "me", "Thanks, see you then", "text"],
    ["im-G-12", "chat555", "Priya Lane, Tom Okafor", "Tom Okafor", "[file: IMG_0042.heic] look", "iMessage"],
  ], "a person's iMessages and texts are one chat; a group is its own");
  assert.deepEqual(rows[2].files, [{ key: "77", name: "IMG_0042.heic", mime: "image/heic", size: 2048000 }]);
  assert.equal(require("../lib/item-files").filesOf({ source: "imessage", external_id: "im-G-12", data: rows[2] }).length, 1, "listed where the one file step reads");
  assert.deepEqual(db.facts.map((f) => [f.key, f.value]), [["_mac_messages_rowid", "12"]]);

  fresh();
  await mac_sources.syncMacSources("u1", { only: ["Messages"] });
  assert.deepEqual(mac.asked.map((a) => [a.action, a.params.after]), [["messages.list", 12]], "on from where it got to");

  // Messages set up afresh: the Mac's newest is behind where reading got to.
  fresh();
  db.facts = [{ user_id: "u1", key: "_mac_messages_rowid", value: "900" }];
  await mac_sources.syncMacSources("u1", { only: ["Messages"] });
  assert.deepEqual(mac.asked.map((a) => a.params.after), [900, 0], "from the start again");
});

test("a switch that is off is passed over quietly, said once in the log", async () => {
  fresh();
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    mac.answers["reminders.list"] = { error: "Reminders is switched off in the Closedhand menu in the menu bar." };
    await mac_sources.syncMacSources("u2-off", { only: ["Reminders"] });
    await mac_sources.syncMacSources("u2-off", { only: ["Reminders"] });
  } finally { console.log = log; }
  assert.deepEqual(saved, []);
  assert.equal(lines.filter((l) => /Reminders: not read: Reminders is switched off/.test(l)).length, 0, "u2-off has no Mac connected, so nothing is asked");
  db.user_bridges.push({ user_id: "u2-off", status: "connected" });
  console.log = (...a) => lines.push(a.join(" "));
  try {
    await mac_sources.syncMacSources("u2-off", { only: ["Reminders"] });
    await mac_sources.syncMacSources("u2-off", { only: ["Reminders"] });
  } finally { console.log = log; }
  assert.equal(lines.filter((l) => /\[mac-sources\] Reminders: not read: Reminders is switched off/.test(l)).length, 1);
});

test("reminders are kept with their list, when they are due and whether they are done", async () => {
  fresh();
  mac.answers["reminders.list"] = [
    { id: "R1", title: "Book the boiler service", notes: "Ask for a morning slot", list: "Home", due: "2026-12-12", done: false, done_at: "", priority: 1, url: "", created: "2026-12-01T09:00:00Z", modified: "2026-12-02T09:00:00Z" },
    { id: "R2", title: "Return library books", notes: "", list: "Errands", due: "", done: true, done_at: "2026-12-05T17:00:00Z", priority: 0, url: "", created: "2026-11-30T09:00:00Z", modified: "2026-12-05T17:00:00Z" },
  ];
  await mac_sources.syncMacSources("u1", { only: ["Reminders"] });
  const rows = rowsOf("mac_reminders");
  assert.equal(rows[0].text, "Book the boiler service\nAsk for a morning slot\nList: Home\nDue 2026-12-12");
  assert.equal(rows[1].text, "Return library books\nList: Errands\nDone 2026-12-05T17:00:00Z");
  assert.deepEqual(saved, ["mac_reminders/reminder:mr-R1", "mac_reminders/reminder:mr-R2"]);
});

test("notes are read whole only when new or changed, by the one reader of HTML, and a locked note is kept by its title", async () => {
  fresh();
  const list = [
    { id: "x-coredata://AB12/ICNote/p1", name: "Packing list", folder: "Notes", modified: "2026-12-01T08:00:00" },
    { id: "x-coredata://AB12/ICNote/p2", name: "Bank details", folder: "Private", modified: "2026-12-02T08:00:00" },
  ];
  mac.answers["notes.list"] = () => list;
  mac.answers["notes.read"] = ({ ids }) => ids.filter((id) => id.endsWith("p1")).map((id) => ({ id, body: '<div><h1>Packing list</h1></div><div>Passport, charger and <a href="https://example.com/ferry">the ferry booking</a></div>' }));
  await mac_sources.syncMacSources("u1", { only: ["Notes"] });
  const rows = rowsOf("mac_notes");
  assert.match(rows[0].text, /Passport, charger and the ferry booking \(https:\/\/example\.com\/ferry\)/, "a link keeps its address");
  assert.deepEqual([rows[1].title, rows[1].text, rows[1].locked], ["Bank details", "", true]);
  assert.equal(rows[0].date, new Date("2026-12-01T08:00:00").toISOString(), "the Mac's own time");

  fresh();
  list[0] = { ...list[0], modified: "2026-12-09T08:00:00" };
  await mac_sources.syncMacSources("u1", { only: ["Notes"] });
  assert.deepEqual(mac.asked.filter((a) => a.action === "notes.read").map((a) => a.params.ids), [["x-coredata://AB12/ICNote/p1"]], "only the changed note is read again");

  fresh();
  list.pop();
  await mac_sources.syncMacSources("u1", { only: ["Notes"] });
  assert.deepEqual(deleted, ["data_cache:mn-x-coredata://AB12/ICNote/p2"]);
  assert.ok(indexed.every((i) => i.service === "mac_notes" && i.kind === "note"));
  assert.deepEqual(mac.asked.filter((a) => a.action === "notes.list").map((a) => a.params), [{ only_if_open: true }], "asking opens Notes, so while it is closed only every few hours");

  // Closed: nothing read, nothing taken out.
  fresh();
  mac.answers["notes.list"] = ({ only_if_open }) => (only_if_open ? { closed: true } : list);
  await mac_sources.syncMacSources("u1", { only: ["Notes"] });
  assert.deepEqual([saved, deleted, mac.asked.map((a) => a.action)], [[], [], ["notes.list"]]);
  const notes = read("bridge-app/Sources/Bridges/NotesBridge.swift");
  assert.match(notes, /if params\["only_if_open"\] as\? Bool == true && notes == nil \{ return \["closed": true\] \}/);
  assert.match(notes, /guard !Task\.isCancelled, openedByClosedhand else \{ return \}\n\s*openedByClosedhand = false\n\s*if let app = notes, !app\.isActive \{ app\.terminate\(\) \}/, "quit again only if Closedhand opened it and it isn't in use");
});

test("a message's file comes from the Mac, a large one in pieces to a file on disk", async () => {
  mac.answers["messages.file"] = ({ id, offset }) => {
    assert.equal(id, "77");
    if (offset === undefined) return { name: "Holiday.mov", mime: "video/quicktime", size: 30, pieces: true };
    return { name: "Holiday.mov", size: 30, offset, base64: Buffer.from("x".repeat(Math.min(20, 30 - offset))).toString("base64") };
  };
  const dest = path.join(os.tmpdir(), `mac-sources-test-${process.pid}.mov`);
  const got = await mac_sources.messageFile("u1", "77", () => dest);
  assert.deepEqual([got.path, got.size, fs.readFileSync(dest, "utf8")], [dest, 30, "x".repeat(30)]);
  fs.unlinkSync(dest);
  mac.answers["messages.file"] = { error: "That file is no longer in Messages." };
  await assert.rejects(mac_sources.messageFile("u1", "78", () => dest), (e) => e.lasting === true);
});

test("a day of Messages is indexed as a day of WhatsApp is, under its own app and ids", async () => {
  fresh();
  const digest = require("../lib/services/wa-digest")._test.digestForUser;
  const msgs = rowsOf("imessage");
  await digest({ from }, "u1", msgs, { source: "imessage", prefix: "im-day-", app: "Messages" });
  assert.deepEqual(indexed.map((d) => [d.service, d.kind, d.external_id]), [
    ["imessage", "chat_day", "im-day-+447700900123-2026-12-08"],
  ], "the group's one-line day is left to the word search, as WhatsApp's is");
  assert.match(indexed[0].text, /^\[Messages Priya Lane, 2026-12-08\] Priya Lane: Your cleaning is moved to Thursday 3pm at the Bath practice\. Reply YES to confirm, or call us to choose another time\.\nme: Thanks, see you then$/);
});

test("every kind has its own source, its files a way to be fetched, and its items a name people know", () => {
  const access = read("lib/services/data-access.js");
  for (const source of ["imessage", "mac_contacts", "mac_reminders", "mac_notes"]) {
    assert.match(access, new RegExp(`case "${source}":`));
    assert.ok(require("../lib/source-names").APP_NAMES[source]);
  }
  const sources = read("lib/services/mac-sources.js");
  for (const call of ['upsertCacheItems(userId, "mac_contacts", "contact"', 'upsertCacheItems(userId, "imessage", "message"', 'upsertCacheItems(userId, "mac_reminders", "reminder"', 'upsertCacheItems(userId, "mac_notes", "note"']) assert.ok(sources.includes(call), call);
  assert.match(read("lib/brain.js"), /r\.service === "whatsapp" \|\| r\.service === "imessage"/);
  const sync = read("lib/services/data-sync.js");
  assert.match(sync, /syncMacSources\(userId, \{ only: \["Messages"\] \}\)/, "Messages with every cloud pass");
  assert.match(sync, /await withTimeout\(require\("\.\/mac-sources"\)\.syncMacSources\(userId\), 600000, "Mac sources"\)/, "the rest with the Mac's calendar");
});

test("the Mac app reads each whole, read-only, behind its switch and macOS's yes", () => {
  const manager = read("bridge-app/Sources/BridgeManager.swift");
  for (const [action, flag] of [["contacts.list", "shareContacts"], ["notes.list", "shareNotes"], ["notes.read", "shareNotes"], ["messages.list", "shareMessages"], ["messages.file", "shareMessages"], ["reminders.list", "shareReminders"]]) {
    assert.match(manager, new RegExp(`case "${action.replace(".", "\\.")}":\\n\\s*guard ${flag} else \\{ return \\["error": "\\w+ is switched off in the Closedhand menu in the menu bar\\."\\] \\}`), action);
  }
  assert.doesNotMatch(manager, /sharing disabled/, "every switch says it the same way");
  assert.match(manager, /case "contacts\.search", "contacts\.list": return shareContacts \? \.contacts : nil/);
  assert.match(manager, /case "messages\.codes", "messages\.list", "messages\.file": return shareMessages \? \.messages : nil/);
  const messages = read("bridge-app/Sources/Bridges/MessagesBridge.swift");
  assert.match(messages, /WHERE m\.ROWID > \? AND COALESCE\(m\.associated_message_type, 0\) = 0 AND COALESCE\(m\.item_type, 0\) = 0/, "reactions and a chat's own notices left out");
  assert.match(messages, /guard path\.hasPrefix\(own\) else \{ return \["error": "That file isn't in Messages' own folder\."\] \}/, "files only from Messages' own folder");
  assert.equal((messages.match(/sqlite3_open_v2\(/g) || []).length, 1, "one way in, read-only");
  assert.doesNotMatch(read("bridge-app/Sources/Bridges/RemindersBridge.swift"), /prefix\(50\)|predicateForIncompleteReminders/, "every reminder, done or not");
  assert.doesNotMatch(read("bridge-app/Sources/Bridges/NotesBridge.swift"), /\|id\|:|cappedLimit/, "every note, as lists the reader reads");
  assert.match(read("bridge-app/Sources/Bridges/NotesBridge.swift"), /\^x-coredata:\/\/\[A-Za-z0-9\/\._-\]\+\$/, "only Notes' own ids go into the script");
  const permission = read("bridge-app/Sources/Bridges/MacPermissions.swift");
  assert.match(permission, /"To read your iMessages, turn on \\\(app\) under \\\(page\) in System Settings, which opened when you switched this on\."/);
  const menu = read("bridge-app/Sources/MenuBarView.swift");
  assert.match(menu, /macApp\("Messages", icon: "message\.fill", \$bridge\.shareMessages, \.messages, info: textsTip\)\n\s*messagesNote/);
  assert.match(menu, /"Messages isn't set up on this Mac yet\. Sign in to Messages to bring your iMessages here\."/);
  assert.match(menu, /textsTip = setUp && !MessagesBridge\.getsTexts \? "For non-iMessage text sync, turn on Text Message Forwarding on your iPhone settings\." : nil/, "a tip behind an i, not a line under the switch");
  assert.match(menu, /if isOn, let info \{ InfoTip\(text: info\) \}/);
  assert.match(menu, /struct InfoTip: View \{[\s\S]*?\.onHover \{ hovering = \$0 \}\n\s*\.popover\(isPresented: \$shown/, "opens on a click and brightens under the pointer");
});

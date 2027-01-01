// What waits on the person, in one look (lib/waiting-on.js): the
// conversations someone else wrote last in, their unsent drafts and the next
// two days of calendar, by the rules Pulse uses.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const w = require("../lib/waiting-on");

// A database that filters as the query says: eq, neq, gt, in and not on
// columns or data fields, a select of data fields read as text (->>) or
// JSON (->), newest-first order and a limit.
function fakeDb(tables) {
  const value = (row, col) => {
    const m = col.match(/^data->>?(\w+)$/);
    if (!m) return row[col];
    const v = (row.data || {})[m[1]];
    return col.includes("->>") && v !== undefined && v !== null && typeof v !== "string" ? String(v) : v;
  };
  return {
    from(name) {
      const tests = [];
      let fields = null, order = null, cap = Infinity;
      const q = {
        select(f) { fields = f.split(",").map((s) => s.trim()); return q; },
        eq(c, v) { tests.push((r) => value(r, c) === v); return q; },
        neq(c, v) { tests.push((r) => value(r, c) !== v); return q; },
        gt(c, v) { tests.push((r) => String(value(r, c) || "") > v); return q; },
        in(c, vs) { tests.push((r) => vs.includes(value(r, c))); return q; },
        not(c, op, v) { tests.push((r) => !(op === "is" && v === null ? value(r, c) == null : value(r, c) === v)); return q; },
        order(c, { ascending }) { order = { c, ascending }; return q; },
        limit(n) { cap = n; return q; },
        then(resolve, reject) {
          let rows = (tables[name] || []).filter((r) => tests.every((t) => t(r)));
          if (order) rows = rows.slice().sort((a, b) => (String(value(a, order.c)) < String(value(b, order.c)) ? -1 : 1) * (order.ascending ? 1 : -1));
          rows = rows.slice(0, cap).map((r) => Object.fromEntries(fields.map((f) => [f.replace(/^data->>?/, ""), value(r, f)])));
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        },
      };
      return q;
    },
  };
}

const NOW = Date.parse("2026-03-12T12:00:00Z");
const ago = (h) => new Date(NOW - h * 3600000).toISOString();
const email = (id, from, h, extra = {}) => ({ user_id: "u1", type: "email", source: "gmail", external_id: id, received_at: ago(h),
  data: { from, to: "sam@example.test", subject: `About ${id}`, snippet: `Text of ${id}`, threadId: `t-${id}`, labels: ["INBOX"], is_draft: false, bulk: false, date: ago(h), account: "sam@example.test", ...extra } });
const msg = (id, chat, sender, h, text = "hello") => ({ user_id: "u1", type: "message", source: "whatsapp", external_id: id, received_at: ago(h),
  data: { chat, chat_name: chat.replace(/@.*/, ""), sender, text, date: ago(h) } });

function world() {
  return {
    data_cache: [
      email("ines", "Ines Duarte <ines@duarte.test>", 30),
      email("kofi", "Kofi Mensah <kofi@mensah.test>", 50),
      { ...email("kofi-reply", "Sam <sam@example.test>", 40, { labels: ["SENT"] }), data: { ...email("x", "Sam", 40).data, labels: ["SENT"], threadId: "t-kofi" } },
      email("meetup", "Hiking Club <events@club.test>", 5, { bulk: true }),
      email("promo", "Shop <deals@shop.test>", 6, { labels: ["INBOX", "CATEGORY_PROMOTIONS"] }),
      email("robot", "Alerts <noreply@service.test>", 7),
      email("draft1", "Sam <sam@example.test>", 3, { is_draft: true, draft_id: "d-1", subject: "Re: About ines", threadId: "t-ines", to: "ines@duarte.test" }),
      email("old", "Pia Lund <pia@lund.test>", 24 * 20),
      msg("m1", "4470001@s.whatsapp.net", "Tomas", 10, "Are we still on for Friday?"),
      msg("m2", "4470002@s.whatsapp.net", "Rhea", 12),
      msg("m3", "4470002@s.whatsapp.net", "me", 11),
      msg("m4", "club@g.us", "Lee", 2, "Ride at 8"),
      { ...msg("conv", "self", "Closedhand", 1), source: "conversation" },
    ],
    bookings: [],
  };
}

test("mail waits on them only when a person wrote it and they have not replied", () => {
  const person = email("a", "Ines <ines@duarte.test>", 1);
  assert.equal(w.awaitsReply(person), true);
  assert.equal(w.awaitsReply({ ...person, data: { ...person.data, is_draft: "false", bulk: "false" } }), true, "read as text, false is false");
  assert.equal(w.awaitsReply({ ...person, data: { ...person.data, bulk: "true", subject: "Re: Your order has been delivered" } }), true, "someone replying, though filed with what it answers");
  for (const [why, data] of [["sent", { labels: ["SENT"] }], ["a draft", { is_draft: "true" }], ["a draft", { is_draft: true }],
    ["a reply in a Gmail tab", { labels: ["CATEGORY_PROMOTIONS"], subject: "Re: Our offer" }],
    ["bulk as the provider set it apart", { bulk: "true" }], ["a Gmail tab", { labels: ["CATEGORY_SOCIAL"] }], ["a no-reply address", { from: "no-reply@shop.test" }]]) {
    assert.equal(w.awaitsReply({ ...person, data: { ...person.data, ...data } }), false, why);
  }
});

test("a draft read as text is a draft only when it says true, so mail waiting on them reaches Pulse", () => {
  const watches = require("../lib/watches");
  const row = (is_draft) => ({ type: "email", data: { from: "Ines <ines@duarte.test>", subject: "Plans", is_draft } });
  assert.equal(watches.ignored(row("false")), false);
  assert.equal(watches.ignored(row(false)), false);
  assert.equal(watches.ignored(row("true")), true);
  assert.equal(watches.ignored(row(true)), true);
  const pulse = read("lib/pulse.js");
  assert.match(pulse, /data->>is_draft, data->>bulk"\)/, "Pulse reads the bulk mark");
  assert.match(pulse, /const inboundMail = mailRows\.filter\(\(e\) => require\("\.\/waiting-on"\)\.awaitsReply\(e, bookingMail\)\);/, "and the same rule");
  assert.match(pulse, /const bookingMail = await require\("\.\/waiting-on"\)\.bookingMail\(supabase, userId, since3d\)/);
  assert.match(pulse, /facts\.quietGroups\(\[\.\.\.otherItems, \.\.\.waitingAll\], require\("\.\/waiting-on"\)\.wroteIn\(supabase, userId\)\)/);
  assert.equal((read("lib/pulse-triage.js").match(/const JUNK_SENDER = /g) || []).length, 1);
  assert.doesNotMatch(pulse, /const JUNK_SENDER = /, "one list of no-reply senders");
});

test("one look: who waits on them, newest first, their drafts and the calendar", async () => {
  let asked = null;
  const got = await w.waitingOn("u1", { now: NOW, db: fakeDb(world()), calendar: async (id) => { asked = id; return { events: [{ title: "Dentist" }] }; } });
  assert.deepEqual(got.waiting_on_you.map((x) => x.id), ["m1", "ines"], "a person's mail and chat, not the replied, bulk, listed, no-reply, quiet-group or old");
  assert.equal(got.waiting_on_you[0].chat, "4470001");
  assert.equal(got.waiting_on_you[0].from, "Tomas");
  assert.equal(got.waiting_on_you[0].said, "Are we still on for Friday?");
  assert.equal(got.waiting_on_you[0].waiting, "nothing from you in this chat since, 10 h");
  assert.equal(got.waiting_on_you[1].waiting, "no reply from you in this thread, 30 h");
  assert.equal(got.waiting_on_you[1].subject, "About ines");
  assert.deepEqual(got.unsent_drafts.map((d) => [d.id, d.draft_id, d.subject]), [["draft1", "d-1", "Re: About ines"]]);
  assert.equal(asked, "u1");
  assert.deepEqual(got.calendar_today_and_tomorrow, { events: [{ title: "Dentist" }] });
  assert.equal(got.range_used, "conversations and drafts from the last 14 days");
  const wide = await w.waitingOn("u1", { now: NOW, days: 90, db: fakeDb(world()), calendar: async () => ({}) });
  assert.ok(wide.waiting_on_you.some((x) => x.id === "old"), "further back when asked");
  assert.equal(wide.range_used, "conversations and drafts from the last 30 days", "at most a month");
});

test("a group's last word is shown apart, never as waiting on them", async () => {
  const db = world();
  db.data_cache.push(msg("g0", "four@g.us", "me", 90, "great night"), msg("g1", "four@g.us", "Callum", 3, "Would an early one work for you both?"));
  const log = console.log; console.log = () => {};
  const got = await w.waitingOn("u1", { now: NOW, db: fakeDb(db), calendar: async () => ({}) }).finally(() => { console.log = log; });
  assert.deepEqual(got.waiting_on_you.map((x) => x.id), ["m1", "ines"]);
  assert.deepEqual(got.last_said_in_groups.groups.map((x) => x.id), ["g1"]);
  assert.match(got.last_said_in_groups.read_as, /waits on the person only when it names them or answers something they wrote/);
  const facts = require("../lib/pulse-facts");
  assert.equal(facts.replyNote(db.data_cache.at(-1), facts.lastWritten({ mine: [db.data_cache.at(-2)], sentMail: [] }), NOW), "", "silence in a group is not said to be a wait");
});

test("the log says how many wait and from where, never who", async () => {
  const lines = [], log = console.log;
  console.log = (line) => lines.push(String(line));
  try { await w.waitingOn("u1", { now: NOW, db: fakeDb(world()), calendar: async () => ({}) }); } finally { console.log = log; }
  assert.deepEqual(lines, ["[waiting] 2 waiting (whatsapp 1, gmail 1), 0 groups apart, 1 left out as groups they never write in, 1 unsent drafts"]);
});

test("a calendar that can't be read leaves the rest of the look", async () => {
  const got = await w.waitingOn("u1", { now: NOW, db: fakeDb(world()), calendar: async () => { throw new Error("offline"); } });
  assert.equal(got.waiting_on_you.length, 2);
  assert.deepEqual(got.calendar_today_and_tomorrow, { error: "Calendar not read: offline" });
});

test("the chat has it from the first call, as a look-up that runs beside others", () => {
  const def = require("../lib/tools/definitions").INTERNAL_TOOLS.find((t) => t.name === "waiting_on_you");
  assert.ok(def && def.core, "sent with every full reply");
  assert.deepEqual(def.groups, ["data"]);
  assert.equal(def.activityDescription({}), "Checking what's waiting on you");
  assert.ok(require("../lib/read-only-tools").READ_ONLY_TOOLS.has("waiting_on_you"));
  assert.match(read("lib/task-tools.js"), /"search_calendar", "waiting_on_you", /);
  assert.match(read("lib/tools/handlers.js"), /case "waiting_on_you": \{\n\s*try \{\n\s*return await require\("\.\.\/waiting-on"\)\.waitingOn\(toolInput\._userId, \{ days: toolInput\.days \}\);/);
});

// New mail is read for flights and bookings by the LLM, which can take a
// while. A first reply waited 166s behind that read, which held the person's
// turn (2026-12-08). The read now runs without the turn; only writing a found
// flight takes it, briefly, on the store as it is by then.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const lib = (f) => path.join(__dirname, "..", f);

function fake(file, exports) { require.cache[require.resolve(lib(file))] = { id: lib(file), filename: lib(file), loaded: true, exports }; }

test("a reply never waits behind the LLM reading new mail; writing what it found takes the turn", async () => {
  const USER = "00000000-0000-0000-0000-00000000f11e";
  const events = [];
  let release;
  const reading = new Promise((r) => { release = r; });
  const rows = [{ source: "gmail", data: { id: "m1", subject: "Your booking is confirmed", body: "Flight XY123" } }];
  const query = { select: () => query, eq: () => query, gte: () => query, order: () => query, limit: async () => ({ data: rows, error: null }) };
  fake("lib/db.js", { supabase: { from: () => query } });
  fake("user-store.js", { UserStore: { load: async () => ({ facts: {} }) }, supabase: { from: () => query } });
  fake("lib/storage.js", { swapToCloudStore() {}, saveStore() { events.push("saved"); }, cleanupUserContext() {} });
  fake("lib/flights-scheduler.js", { announceNewFlights: async () => { events.push("announced"); } });
  fake("lib/bookings.js", { scanBookings: async () => ({ new: 0 }) });
  fake("lib/flights.js", {
    scanEmailsForFlights: async (userId, opts) => {
      events.push("reading");
      await reading;
      return (opts.write || ((fn) => fn()))(async () => { events.push("writing"); return [{ key: "flight-XY123-2027-01-02" }]; });
    },
  });
  const { acquireUserMutex } = require(lib("lib/user-mutex.js"));
  const { noticeNewMail } = require(lib("lib/mail-noticing.js"));

  const noticing = noticeNewMail(USER, Date.now() - 60000);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(events, ["reading"]);
  // A reply comes in while the LLM still reads: it runs at once.
  const waited = await Promise.race([acquireUserMutex(USER, async () => { events.push("reply"); }).then(() => false), new Promise((r) => setTimeout(() => r(true), 500))]);
  if (waited) release();
  assert.equal(waited, false, "the reply waited behind the mail read");
  assert.deepEqual(events, ["reading", "reply"]);
  release();
  assert.deepEqual(await noticing, { flights: 1, bookings: 0 });
  assert.deepEqual(events, ["reading", "reply", "writing", "saved", "announced"]);
});

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// The feed with its timed look every `ms`, read when the file loads.
function feed(ms) {
  process.env.REALTIME_POLL_MS = String(ms);
  delete require.cache[require.resolve("../lib/realtime-driver-poll")];
  return require("../lib/realtime-driver-poll");
}

// A stand-in for the pg client's query builder: every query is recorded with
// what it asked, and `rows` answers it.
function db(rows = () => []) {
  const asked = [];
  const from = (table) => {
    const q = { table, eq: {}, gt: null };
    const chain = {
      select: () => chain, order: () => chain,
      eq: (col, val) => { q.eq[col] = val; return chain; },
      gt: (col) => { q.gt = col; return chain; },
      limit: async () => { asked.push(q); return { data: rows(q), error: null }; },
    };
    return chain;
  };
  return { from, asked };
}

test("a request answered is heard the moment the database says so, fetched by its id, with no timed look for a column the table lacks", async () => {
  const { createPollRealtime } = feed(100000);
  let hear;
  const pg = db((q) => (q.eq.id === "r1" ? [{ id: "r1", status: "completed", result: { ok: true } }] : []));
  const rt = createPollRealtime(pg, { listen: (h) => { hear = h; } });
  const got = [];
  const ch = rt.channel("bridge-req-r1").on("postgres_changes", { event: "UPDATE", table: "bridge_requests", filter: "id=eq.r1" }, (p) => got.push(p)).subscribe();
  assert.equal(typeof hear, "function", "subscribing starts the listening");
  hear({ table: "bridge_requests", op: "UPDATE", id: "r2" });
  hear({ table: "web_messages", op: "UPDATE", id: "r1" });
  hear({ table: "bridge_requests", op: "INSERT", id: "r1" });
  await wait(10);
  assert.equal(pg.asked.length, 0, "another request, another table or a new row: nothing is asked");
  hear({ table: "bridge_requests", op: "UPDATE", id: "r1" });
  await wait(10);
  assert.deepEqual(got.map((p) => [p.eventType, p.new.status]), [["UPDATE", "completed"]]);
  assert.deepEqual(pg.asked.map((q) => [q.table, q.eq.id, q.gt]), [["bridge_requests", "r1", null]]);
  rt.removeChannel(ch);
  hear({ table: "bridge_requests", op: "UPDATE", id: "r1" });
  await wait(10);
  assert.equal(got.length, 1, "a channel taken away hears nothing more");
});

test("a new request is looked for the moment the database says so, and on a timer for any notice missed, once each", async () => {
  const { createPollRealtime } = feed(100000);
  let hear, rows = [];
  const pg = db(() => rows);
  const rt = createPollRealtime(pg, { nowIso: () => "2026-01-01T00:00:00.000Z", listen: (h) => { hear = h; } });
  const got = [];
  const ch = rt.channel("listener").on("postgres_changes", { event: "INSERT", table: "bridge_requests", filter: "status=eq.pending" }, (p) => got.push(p.new.id)).subscribe();
  rows = [{ id: "a", created_at: "2026-01-01T00:00:01.000Z" }];
  hear({ table: "bridge_requests", op: "INSERT", id: "a" });
  hear({ table: "bridge_requests", op: "INSERT", id: "a" });
  await wait(10);
  assert.deepEqual(got, ["a"], "heard at once, long before the timed look, and fired once");
  assert.equal(pg.asked[0].eq.status, "pending");
  rt.removeChannel(ch);

  // The timed look still finds a row whose notice never came.
  const timed = feed(5).createPollRealtime(db(() => [{ id: "b", created_at: "2026-01-01T00:00:01.000Z" }]), { nowIso: () => "2026-01-01T00:00:00.000Z", listen: () => {} });
  const seen = [];
  const t = timed.channel("t").on("postgres_changes", { event: "INSERT", table: "bridge_requests" }, (p) => seen.push(p.new.id)).subscribe();
  await wait(60);
  timed.removeChannel(t);
  assert.deepEqual(seen, ["b"]);
});

test("nothing listens until something subscribes, so a script using the database can end", () => {
  const { createPollRealtime } = feed(100000);
  let started = 0;
  const rt = createPollRealtime(db(), { listen: () => { started++; } });
  rt.channel("a");
  assert.equal(started, 0);
  const a = rt.channel("a").on("postgres_changes", { event: "UPDATE", table: "bridge_requests" }, () => {}).subscribe();
  const b = rt.channel("b").on("postgres_changes", { event: "UPDATE", table: "bridge_requests" }, () => {}).subscribe();
  assert.equal(started, 1, "one listening connection for the process");
  rt.removeAllChannels(); void a; void b;
});

test("the listening connection is made again when it drops, and an old one's late end never touches its replacement", async () => {
  const { listenOn, CHANNEL } = feed(100000)._internals;
  const made = [], heard = [];
  let refuse = 0;
  const pool = {
    connect: async () => {
      if (refuse) { refuse--; throw new Error("the database is starting"); }
      const c = new EventEmitter();
      c.listening = []; c.released = 0;
      c.query = async (sql) => { c.listening.push(sql); };
      c.release = () => { c.released++; };
      made.push(c);
      return c;
    },
  };
  listenOn(pool, (n) => heard.push(n));
  await wait(5);
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].listening, [`LISTEN ${CHANNEL}`]);
  made[0].emit("notification", { channel: CHANNEL, payload: '{"table":"bridge_requests","op":"UPDATE","id":"r1"}' });
  made[0].emit("notification", { channel: "something_else", payload: "{}" });
  made[0].emit("notification", { channel: CHANNEL, payload: "not json" });
  assert.deepEqual(heard, [{ table: "bridge_requests", op: "UPDATE", id: "r1" }]);
  made[0].emit("error", new Error("terminating connection"));
  made[0].emit("end");
  assert.equal(made[0].released, 1, "let go once, though it said so twice");
  await wait(1100);
  assert.equal(made.length, 2, "made again after a second");
  made[0].emit("end");
  assert.equal(made[1].released, 0, "the old connection's late end leaves the new one be");
  made[1].emit("notification", { channel: CHANNEL, payload: '{"table":"bridge_requests","op":"INSERT","id":"r2"}' });
  assert.equal(heard.length, 2);
});

test("closed, the listening connection goes back and is never made again", async () => {
  const { createPollRealtime } = feed(100000);
  const made = [];
  const pool = { connect: async () => { const c = new EventEmitter(); c.query = async () => {}; c.released = 0; c.release = () => { c.released++; }; made.push(c); return c; } };
  const rt = createPollRealtime({ ...db(), _pool: pool });
  rt.channel("a").on("postgres_changes", { event: "UPDATE", table: "bridge_requests" }, () => {}).subscribe();
  await wait(5);
  rt.close();
  assert.equal(made[0].released, 1);
  made[0].emit("end");
  await wait(1100);
  assert.equal(made.length, 1);
});

test("the bot listens for the answer before it writes the request", () => {
  const fs = require("node:fs"), path = require("node:path");
  const relay = fs.readFileSync(path.join(__dirname, "../lib/services/bridge-relay.js"), "utf8");
  assert.ok(relay.indexOf(".subscribe();") > 0 && relay.indexOf(".subscribe();") < relay.indexOf('.insert({ id, user_id: userId'), "subscribe, then insert");
});

test("the webapp's copy is the same file", () => {
  const fs = require("node:fs"), path = require("node:path");
  assert.equal(fs.readFileSync(path.join(__dirname, "../webapp/realtime-driver-poll.js"), "utf8"), fs.readFileSync(path.join(__dirname, "../lib/realtime-driver-poll.js"), "utf8"));
});

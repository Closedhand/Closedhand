// lib/realtime-driver-poll.js — realtime for the pg path.
//
// Emulates the subset of supabase Realtime the app uses:
//   db.channel(name).on("postgres_changes", {event, schema, table, filter}, cb)
//     .subscribe(statusCb?)
//   db.removeChannel(ch)
//
// Its one use is requests to the Mac (bridge_requests): the dashboard hears a
// new one (INSERT) and the bot hears it answered (UPDATE). The database says
// as each row is written which table, whether the row is new or changed, and
// its id (migration 105, closedhand_changes), and one LISTEN connection per
// process hears it: an INSERT subscription looks at once, and an UPDATE one
// fetches that row. Before, both sides found the other's write only on a
// timer, so every request to the Mac took at least 3 s.
//
// INSERT subscriptions also look every 1.5 s, for anything missed while the
// listening connection was down: a `created_at` high-watermark, so only rows
// newer than the subscription fire. UPDATE is seen only by the database's
// notice (no table here keeps an updated_at for a timer to find); the bot's
// own 3 s look in bridge-relay.js covers a missed one. DELETE is not emulated.
//
// Vendored duplicate: webapp/realtime-driver-poll.js must be kept in sync.

const POLL_MS = Number(process.env.REALTIME_POLL_MS) || 1500;
const CHANNEL = "closedhand_changes";

// "user_id=eq.abc" -> { col: "user_id", val: "abc" }. Only the eq operator is used
// by the call-sites; anything else is treated as no filter.
function parseFilter(filter) {
  if (!filter || typeof filter !== "string") return null;
  const m = filter.match(/^([\w.]+)=eq\.(.*)$/);
  return m ? { col: m[1], val: m[2] } : null;
}

class PollChannel {
  constructor(name, db, registry, nowIso) {
    this.name = name;
    this._db = db;
    this._registry = registry;
    this._nowIso = nowIso;
    this._subs = [];
    this._timers = [];
    this._live = [];
    this._stopped = false;
  }

  on(type, config, cb) {
    if (type === "postgres_changes" && typeof cb === "function") this._subs.push({ config, cb });
    return this;
  }

  subscribe(statusCb) {
    for (const { config, cb } of this._subs) this._startPoll(config, cb);
    this._registry.add(this);
    if (typeof statusCb === "function") { try { statusCb("SUBSCRIBED"); } catch (_) {} }
    return this;
  }

  _startPoll(config, cb) {
    const event = (config && config.event) || "*";
    const table = config && config.table;
    if (!table) return;
    const f = parseFilter(config && config.filter);

    // A changed row, fetched by the id the database named.
    const changed = async (id) => {
      if (this._stopped) return;
      if (f && f.col === "id" && String(f.val) !== String(id)) return;
      try {
        let q = this._db.from(table).select("*").eq("id", id);
        if (f && f.col !== "id") q = q.eq(f.col, f.val);
        const { data, error } = await q.limit(1);
        if (error || !data || !data.length || this._stopped) return;
        try { cb({ eventType: "UPDATE", new: data[0], old: {} }); } catch (_) {}
      } catch (_) { /* transient DB error: the caller's own look covers it */ }
    };

    if (event === "UPDATE") { this._live.push({ table, op: "UPDATE", run: changed }); return; }

    // Start from "now" so we emit only rows that arrive after subscribe (no replay).
    let watermark = this._nowIso();
    const seen = new Set();
    const poll = async () => {
      if (this._stopped) return;
      try {
        let q = this._db.from(table).select("*");
        if (f) q = q.eq(f.col, f.val);
        q = q.gt("created_at", watermark).order("created_at", { ascending: true }).limit(200);
        const { data, error } = await q;
        if (error || !data || !data.length) return;
        for (const row of data) {
          // De-dupe by primary key: node-pg parses timestamptz to a ms-precision
          // Date, so advancing the watermark to it leaves the µs-precision boundary
          // row still matching `.gt` next tick. `seen` guarantees one fire per row,
          // also when the timer and a notice look at once.
          const key = row.id != null ? String(row.id) : JSON.stringify(row);
          if (seen.has(key)) continue;
          seen.add(key);
          if (row.created_at) watermark = row.created_at;
          try { cb({ eventType: "INSERT", new: row, old: {} }); } catch (_) {}
        }
        if (seen.size > 5000) seen.clear(); // bound memory; the watermark keeps us positioned
      } catch (_) { /* transient DB error — try again next tick */ }
    };

    this._live.push({ table, op: "INSERT", run: poll });
    if (event === "*") this._live.push({ table, op: "UPDATE", run: changed });
    this._timers.push(setInterval(poll, POLL_MS));
  }

  // The database's notice of a write: { table, op, id }.
  _heard(notice) {
    if (this._stopped) return;
    for (const l of this._live) if (l.table === notice.table && l.op === notice.op) l.run(notice.id);
  }

  _stop() {
    this._stopped = true;
    for (const t of this._timers) clearInterval(t);
    this._timers = [];
  }

  unsubscribe() { this._stop(); this._registry.delete(this); return this; }
}

// One connection kept for LISTEN, made when the first channel subscribes and
// made again after it drops (a database restart, say), waiting longer each
// time up to 30 s. `pool` is a pg.Pool.
function listenOn(pool, onNotice) {
  let client = null, wait = 1000, stopped = false, timer = null;
  const later = () => {
    if (stopped) return;
    timer = setTimeout(start, wait);
    if (timer.unref) timer.unref();
    wait = Math.min(wait * 2, 30000);
  };
  async function start() {
    let c;
    try { c = await pool.connect(); } catch (_) { return later(); }
    if (stopped) { c.release(); return; }
    client = c;
    // Only the connection in use is let go and made again: an old one's
    // late "end" never touches its replacement.
    const lost = () => {
      if (client !== c) return;
      client = null;
      try { c.release(true); } catch (_) {}
      later();
    };
    c.on("notification", (m) => {
      if (m.channel !== CHANNEL) return;
      let notice;
      try { notice = JSON.parse(m.payload); } catch (_) { return; }
      onNotice(notice);
    });
    c.on("error", lost);
    c.on("end", lost);
    try { await c.query(`LISTEN ${CHANNEL}`); wait = 1000; } catch (_) { lost(); }
  }
  start();
  // Stopped, as a test ends its pool: the connection goes back closed.
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
      const c = client;
      client = null;
      if (c) { try { c.release(true); } catch (_) {} }
    },
  };
}

// `db` is the pg client (must expose .from().select().eq().gt().order().limit(),
// and `_pool` for listening). `nowIso` lets tests inject a clock; `listen`
// replaces the database listener in tests.
function createPollRealtime(db, { nowIso, listen } = {}) {
  const registry = new Set();
  const clock = nowIso || (() => new Date().toISOString());
  const hear = (notice) => { for (const ch of registry) ch._heard(notice); };
  let listening = null;
  const startListening = () => {
    if (listening) return;
    listening = (listen ? listen(hear) : db && db._pool ? listenOn(db._pool, hear) : null) || { stop() {} };
  };
  return {
    channel(name) {
      const ch = new PollChannel(name, db, registry, clock);
      const subscribe = ch.subscribe.bind(ch);
      ch.subscribe = (statusCb) => { startListening(); return subscribe(statusCb); };
      return ch;
    },
    removeChannel(ch) { if (ch && ch._stop) ch._stop(); registry.delete(ch); },
    removeAllChannels() { for (const ch of registry) ch._stop(); registry.clear(); },
    // Everything stopped, the listening connection included.
    close() {
      for (const ch of registry) ch._stop();
      registry.clear();
      if (listening) listening.stop();
      listening = null;
    },
  };
}

module.exports = { createPollRealtime, _internals: { parseFilter, listenOn, CHANNEL } };

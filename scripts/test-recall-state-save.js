// A connection's first read keeps what it learned (recall_state on the row,
// last_sync in index_progress) on a real Postgres. Postgres keeps a row's
// updated_at to the microsecond and the driver gives it back to the
// millisecond, so a save checked on that text never matched a row stamped by
// SQL now() (any row from before migration 039, or put in by hand), and every
// read ended "The connection changed while its recipe was being saved".
// Run: DATABASE_URL=postgres://... node --test scripts/test-recall-state-save.js
// It makes a database of its own, so it runs beside the other database tests.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const { createPgClient } = require("../lib/db-driver-pg");
const { createConnector } = require("../lib/services/usi-connector");
const { configure } = require("../lib/services/recall-settings");

const ADMIN = process.env.DATABASE_URL;
const DB = "recall_state_save_test";
const ME = "11111111-1111-1111-1111-111111111111";
let pool, db;

before(async () => {
  const admin = new Pool({ connectionString: ADMIN });
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
  await admin.query(`CREATE DATABASE ${DB}`);
  await admin.end();
  const u = new URL(ADMIN); u.pathname = "/" + DB;
  pool = new Pool({ connectionString: u.href });
  db = createPgClient({ pool });
  await pool.query(`CREATE TABLE user_mcps (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, name text, server_url text,
    status text, transport text, command text, args jsonb, env jsonb, headers jsonb, caps jsonb, updated_at timestamptz DEFAULT now())`);
  await pool.query(`CREATE TABLE connections (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, service text,
    config jsonb, sync_should_cache boolean, updated_at timestamptz DEFAULT now())`);
  await pool.query(`CREATE TABLE index_progress (id serial PRIMARY KEY, user_id uuid NOT NULL, service text NOT NULL, status text,
    last_sync timestamptz, phase1_total int, phase1_done int, updated_at timestamptz DEFAULT now(), UNIQUE (user_id, service))`);
  await pool.query(`CREATE TABLE data_cache (id serial PRIMARY KEY, user_id uuid NOT NULL, source text, type text, external_id text,
    data jsonb, synced_at timestamptz, UNIQUE (user_id, source, external_id))`);
  await pool.query(`CREATE TABLE data_vectors (id serial PRIMARY KEY, user_id uuid NOT NULL, service text, external_id text)`);
});

after(async () => {
  await pool.end();
  const admin = new Pool({ connectionString: ADMIN });
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
  await admin.end();
});

// An invented notes server, stamped by the database itself.
async function addServer() {
  const { rows } = await pool.query(`INSERT INTO user_mcps (user_id, name, server_url, transport, command, args, env, status, caps, updated_at)
    VALUES ($1, 'Harbor Notes', 'stdio:harbor-notes', 'stdio', 'harbor-notes', '[]', '{}', 'connected', '{}', now()) RETURNING id`, [ME]);
  return rows[0].id;
}
const client = {
  getServerCapabilities: () => ({ resources: {} }),
  listResources: async () => ({ resources: [{ uri: "notes://ferry", name: "Ferry" }] }),
  readResource: async () => ({ contents: [{ text: "The ferry to Harbor Island leaves at 7:40 on Saturdays." }] }),
  callTool() { throw new Error("A background reader must never call a tool"); },
};
const connector = () => createConnector({ db, decryptTokens: x => x, encryptTokens: x => x, indexItems: async () => {},
  mcp: { openClient: async () => ({ client }), closeQuietly: async () => {}, openRow: row => row, sealRow: row => row } });

test("a first read keeps its state on a row stamped to the microsecond", async () => {
  const id = await addServer();
  const stamped = (await pool.query("SELECT updated_at::text AS t FROM user_mcps WHERE id = $1", [id])).rows[0].t;
  const errors = [], log = console.error;
  console.error = (...a) => { errors.push(a.join(" ")); };
  try { await connector().syncConnectedServices(ME); } finally { console.error = log; }
  assert.deepEqual(errors, []);
  const progress = (await pool.query("SELECT status, last_sync FROM index_progress WHERE service = $1", [`recall:mcp:${id}`])).rows[0];
  assert.equal(progress.status, "synced", `stamped ${stamped}`);
  assert.ok(progress.last_sync, "the next read waits its interval, not the error interval");
  const { caps } = (await pool.query("SELECT caps FROM user_mcps WHERE id = $1", [id])).rows[0];
  assert.equal(caps.recall_state.status, "synced");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM data_cache")).rows[0].n, 1);
});

test("the person's own recall setting saves on such a row too", async () => {
  const id = await addServer();
  const saved = await configure(db, ME, "mcp", id, { enabled: false });
  assert.equal(saved.saved, true);
  assert.equal((await pool.query("SELECT caps FROM user_mcps WHERE id = $1", [id])).rows[0].caps.recall.enabled, false);
});

test("a row changed since it was read is still refused", async () => {
  const id = await addServer();
  const { unchanged } = require("../lib/services/recall-settings");
  await pool.query("UPDATE user_mcps SET updated_at = '2026-12-01 10:00:00.123456+00' WHERE id = $1", [id]);
  const read = (await db.from("user_mcps").select("*").eq("id", id)).data[0];
  await pool.query("UPDATE user_mcps SET caps = '{\"voice\":{\"on\":true}}', updated_at = updated_at + interval '3 microseconds' WHERE id = $1", [id]);
  const later = (await db.from("user_mcps").select("*").eq("id", id)).data[0];
  assert.equal(later.updated_at, read.updated_at, "the same to the millisecond");
  const query = db.from("user_mcps").update({ caps: {} }).eq("id", id);
  const { data, error } = await unchanged(query, "caps", read.caps, read.updated_at).select("id");
  assert.equal(error, null);
  assert.equal(data.length, 0, "a change within the same millisecond is still a change");
});

// schema-ready.js: the webapp's work at start waits until the database is up
// to date. The bot brings it up to date as it starts (lib/migrations.js); on
// a new computer that is every update since the baseline, and the webapp
// starting alongside read tables and functions not there yet ("column "env"
// does not exist", so stored secrets went unsealed). The webapp is built
// without the migrations folder, so the newest update's name is kept here,
// and scripts/test-schema-ready.js fails when it is not the folder's newest.
// The bot's run took about 10 seconds on a new Mac; past LIMIT_MS the webapp
// goes on regardless, as it did before, and says so.
const NEWEST = "106_rows_need_their_account.sql";
const LIMIT_MS = 2 * 60 * 1000;

let waiting = null;

// pool: the local database's (supabase._pool). None on a hosted database,
// which applies its own updates: nothing to wait for.
function schemaReady(pool, { every = 1000, limit = LIMIT_MS } = {}) {
  if (!pool) return Promise.resolve(true);
  if (waiting) return waiting;
  waiting = (async () => {
    const start = Date.now();
    let told = false;
    for (;;) {
      try {
        // No table yet means the bot has not started: asked only once it
        // exists, so the database's log shows no error while it waits.
        const made = (await pool.query("SELECT to_regclass('schema_migrations') IS NOT NULL AS made")).rows[0].made;
        const { rows } = made ? await pool.query("SELECT max(filename) AS latest FROM schema_migrations") : { rows: [{}] };
        if (String(rows[0].latest || "") >= NEWEST) return true;
      } catch (_) { /* the database is not answering yet */ }
      if (Date.now() - start >= limit) {
        console.error(`[schema] the database is still not up to date after ${Math.round(limit / 1000)}s; starting anyway (the bot's log says why)`);
        return false;
      }
      if (!told) { console.log("[schema] waiting for the bot to bring the database up to date"); told = true; }
      await new Promise((resolve) => setTimeout(resolve, every));
    }
  })();
  return waiting;
}

module.exports = { schemaReady, NEWEST };

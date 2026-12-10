// first-reading.js (vendored: lib/ for the bot, webapp/ for the dashboard):
// whether Closedhand is still first getting to know someone, and how far along.
//
// The first reading is each connection's first pass into the index and the
// walk back through each mailbox (lib/services/mail-history.js). The
// dashboard's corner shows it (/api/index/reading), and Pulse says nothing of
// the person's life until it is over (lib/pulse.js): from part of the
// picture, it told someone a buyer still waited on an invoice that had been
// sent and paid (2026-12-09).

// How far back mail is read, as lib/services/sync-depth.js decides
// (scripts/test-mail-history.js keeps the two the same).
const MAIL_YEARS = 1, PERSONAL_MAIL_YEARS = 5;
// A connection's first pass counts as first for two days at most, and so does
// a walk back that has stopped moving: a mailbox removed part way keeps its
// walk unfinished for good.
const FIRST_READ_MS = 48 * 3600 * 1000;
const YEAR = 365 * 86400000;

async function rows(db, userId) {
  const [progress, coverage] = await Promise.all([
    db.from("index_progress").select("service, status, phase1_done, phase1_total, last_sync, created_at").eq("user_id", userId),
    db.from("mail_coverage").select("source, complete_since, done, updated_at").eq("user_id", userId),
  ]);
  if (progress.error || coverage.error) throw new Error((progress.error || coverage.error).message);
  return { progress: progress.data || [], coverage: coverage.data || [] };
}

// { first: { progress, backTo } while the first reading goes on, else null;
//   fresh: what is new while a sync runs, after it }
function reading({ progress = [], coverage = [] } = {}, now = Date.now()) {
  // Every part of the first reading, finished ones counted whole, so the
  // bar never goes back when one of them ends.
  const parts = [], fresh = [];
  let busyFirst = false, backTo = null;
  for (const r of progress) {
    const busy = r.status === "indexing" || (r.phase1_total > 0 && r.phase1_done < r.phase1_total);
    const first = !r.last_sync && r.created_at && now - Date.parse(r.created_at) < FIRST_READ_MS;
    if (first) { parts.push(busy ? (r.phase1_total ? Math.min(1, r.phase1_done / r.phase1_total) : 0) : 1); busyFirst = busyFirst || busy; }
    else if (busy) fresh.push({ service: r.service, n: r.phase1_total || 0 });
  }
  for (const r of coverage) {
    const stopped = r.updated_at && now - Date.parse(r.updated_at) > FIRST_READ_MS;
    if (r.done || !r.complete_since || stopped) { parts.push(1); continue; }
    const goal = (String(r.source).endsWith("#personal") ? PERSONAL_MAIL_YEARS : MAIL_YEARS) * YEAR;
    parts.push(Math.max(0, Math.min(1, (now - Date.parse(r.complete_since)) / goal)));
    busyFirst = true;
    if (!backTo || r.complete_since > backTo) backTo = r.complete_since;
  }
  const progressMade = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0;
  return { first: busyFirst ? { progress: progressMade, backTo } : null, fresh: busyFirst ? [] : fresh };
}

async function stillReading(db, userId, now = Date.now()) {
  return !!reading(await rows(db, userId), now).first;
}

module.exports = { MAIL_YEARS, PERSONAL_MAIL_YEARS, FIRST_READ_MS, rows, reading, stillReading };

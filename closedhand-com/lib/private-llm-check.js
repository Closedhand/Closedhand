// closedhand.com's own check on the uncensored LLM it provides, every 15
// minutes: one tiny request, sent the way every Closedhand sends one
// (near-private.js: the enclave proven, the request sealed to it, the reply's
// signature checked), with closedhand.com's own key. A check that fails is
// tried again two minutes on; failing at every check for about half an hour,
// the maintainer is told once, with the check that failed, so a change at
// NEAR AI is fixed before people find their chats failing, and told once more
// when it works again. A blip shorter than that is never told. People's own
// Closedhands send nothing for it. The failing state is a row in
// operator_alerts, so a restart neither repeats the notice nor loses the
// "works again" one.
const near = require('./near-private');

const EVERY = 15 * 60000;
const AGAIN = 2 * 60000;
// Told only once it has failed for about half an hour: the third failing
// check in a row, with room for the timer's drift.
const TELL_AFTER = 25 * 60000;

// When, as the maintainer reads it hours later: "03:04 UTC".
const at = d => `${new Date(d).toISOString().slice(11, 16)} UTC`;

// No key to check with: closedhand.com's sign-in at NEAR AI isn't working,
// which says nothing of the LLM, and that sign-in tells of itself
// (near-session.js).
const NO_KEY = Symbol('no key');

function create({ db, notices, includedAi, wait = ms => new Promise(r => setTimeout(r, ms)), now = () => Date.now() }) {
  // The check that failed, or null when the reply came back proven.
  async function once() {
    let llm;
    try { llm = await includedAi.forOperator(); } catch (_) { return NO_KEY; }
    try {
      const res = await near.complete({ provider: 'near', backend: 'custom', baseUrl: llm.base, apiKey: llm.key },
        { model: llm.model, messages: [{ role: 'user', content: 'Say OK' }], max_tokens: 16 });
      if (!res.ok) { await res.json().catch(() => null); return `NEAR AI answered HTTP ${res.status}`; }
      await res.json();
      return null;
    } catch (e) {
      return e.reason || e.message;
    }
  }

  // Returns 'ok', 'failing', or null when there is nothing to check (no
  // provider set, one that runs outside sealed hardware, or no key to check
  // with).
  async function check() {
    if (!includedAi?.enabled() || includedAi.label !== 'NEAR AI') return null;
    let failed = await once();
    if (failed) { await wait(AGAIN); failed = await once(); }
    if (failed === NO_KEY) return null;
    // Failing is recorded as it starts (level 0) and told once it has lasted
    // (level 1): a blip of a few minutes at NEAR AI, at 3am, is not news.
    if (failed) {
      console.warn('[private llm] failing:', failed);
      await db.query("INSERT INTO operator_alerts (kind, period, level) VALUES ('private-llm', 'failing', 0) ON CONFLICT DO NOTHING");
      const since = (await db.query("SELECT created_at FROM operator_alerts WHERE kind = 'private-llm' AND period = 'failing' AND level = 0")).rows[0]?.created_at;
      const lasted = since ? now() - new Date(since).getTime() : 0;
      if (lasted >= TELL_AFTER) {
        const fresh = await db.query("INSERT INTO operator_alerts (kind, period, level) VALUES ('private-llm', 'failing', 1) ON CONFLICT DO NOTHING RETURNING level");
        if (fresh.rowCount) await notices.queue(`Closedhand: the uncensored LLM closedhand.com provides has failed its privacy check at every check since ${at(since)}, ${Math.round(lasted / 60000)} minutes now, so the chats of anyone using it are probably failing too; nothing is sent to it unproven. The check that failed: ${failed}.`);
      }
      return 'failing';
    }
    const back = (await db.query("DELETE FROM operator_alerts WHERE kind = 'private-llm' AND period = 'failing' RETURNING level, created_at")).rows || [];
    const began = back.find(r => Number(r.level) === 0);
    if (began && back.some(r => Number(r.level) === 1)) await notices.queue(`Closedhand: the uncensored LLM closedhand.com provides passes its privacy check again at ${at(now())}, the first check to pass since it began failing at ${at(began.created_at)} (one runs every 15 minutes), so chats on it work.`);
    return 'ok';
  }

  // The first result after a start is logged, so a deploy shows it running.
  function start() {
    let first = true;
    const run = () => check().then(state => { if (first && state) console.log(`[private llm] first check since starting: ${state}`); first = false; })
      .catch(e => console.error('[private llm] check:', e.message));
    setTimeout(run, 90000).unref();
    setInterval(run, EVERY).unref();
  }

  return { check, start };
}

module.exports = { create };

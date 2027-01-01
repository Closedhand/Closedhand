// lib/sleep-watch.js -- noticing that the machine was asleep.
//
// Closedhand runs on a laptop. When the lid closes mid-answer the process is
// frozen, not stopped: timers, open requests and the stall watchdog all wake
// together and see a jump in the clock. A tick every few seconds tells the
// difference between a slow step and a sleep, so the watchdog can forgive the
// gap and what came due meanwhile can be put right (lib/scheduling.js).
const TICK_MS = 5000;
const SLEEP_GAP_MS = 30000;
let lastTick = Date.now();
const listeners = [];
function tick(now = Date.now()) {
  const gap = now - lastTick;
  lastTick = now;
  if (gap > SLEEP_GAP_MS) {
    console.log(`[sleep-watch] the machine was asleep for about ${Math.round(gap / 1000)}s; carrying on`);
    for (const fn of listeners) { try { fn(gap); } catch (_) {} }
    return gap;
  }
  return 0;
}
// Asked for between ticks: a timer that ran out during a sleep can fire before
// the tick that would have noticed it.
let started = false;
function check() { if (started) tick(); }
function start() { started = true; lastTick = Date.now(); const t = setInterval(() => tick(), TICK_MS); if (t.unref) t.unref(); return t; }
function onWake(fn) { listeners.push(fn); }
function isNetworkError(error) {
  // A gateway that gave up waiting on the model (502, 504) is a blip on the
  // way, as a dropped connection is, never a refusal: a task that had just
  // posted on a support thread stopped on one 504, before it could say so.
  // So is a service unavailable for now (503): a task stopped on one, NEAR AI
  // not proving its enclave just then, with "try again in a minute".
  if (error?.status === 502 || error?.status === 503 || error?.status === 504) return true;
  return /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EPIPE|fetch failed|socket hang up|network|aborted|AbortError|timed out|terminated/i.test(String(error?.message || error?.code || error?.name || ""));
}
// A call that failed on the network gets more tries after short pauses,
// whether or not the machine just woke: a dropped connection or a blip in
// reaching the provider is common, and a background job lost to one is
// minutes of work thrown away. A refusal from the provider (any other HTTP
// error, a bad request) is never retried here.
async function retryNetwork(error, fn, { pauses = [3000] } = {}) {
  if (!isNetworkError(error)) throw error;
  let last = error;
  for (const pause of pauses) {
    console.log(`[network] retrying in ${pause / 1000}s after: ${String(last.message).slice(0, 80)}`);
    await new Promise((r) => setTimeout(r, pause));
    try { return await fn(); } catch (e) { last = e; if (!isNetworkError(e)) throw e; }
  }
  throw last;
}
module.exports = { start, tick, check, onWake, isNetworkError, retryNetwork, SLEEP_GAP_MS };

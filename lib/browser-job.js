// lib/browser-job.js: whose browser step this is.
//
// Several jobs use the sandbox computer's browsers at once: the chat, tasks
// it handed over, routines. They shared one tab and one memory of the page it
// was on, so a purchase came back from its sign-in to a restaurant's booking
// page, opened there by a routine that ran every half hour, and never got to
// the shop again (2026-12-22). Each job now has a tab of its own
// (browser_helper.py _page) and its own memory of the page: where it is and in
// which browser (lib/browse-engine.js), what its numbers and its checkout say
// (lib/spend-guard.js), and the card typed there (lib/wallet.js).
//
// A tab goes on with the work. Chat handing its work to a task hands its tab
// over; a finished task hands it back, so "pay for it" said next is about the
// page the task ended on; a routine's closes, unless the person is needed on
// it. One that a question of a routine's waits on is the chat's once they
// answer. Tabs nobody claims are closed after a quiet spell (server.js
// parkIdleTab).
//
// A routine running by itself also steps aside, for a while, while something
// the person asked for is using the browser (stepAside).

const { AsyncLocalStorage } = require("node:async_hooks");

const CHAT = "chat";
const ENGINES = ["visible", "headless"];
const said = new AsyncLocalStorage(); // { job, under }
const running = () => require("./task-model").currentTask() || null;

// The job this runs for: the task or run it is part of, or the chat.
function now() {
  const task = running()?.taskId || null, s = said.getStore();
  // Said by `as`, unless a run of its own has begun since.
  return s && s.under === task ? s.job : task || CHAT;
}
// Something done for a job outside its own run: the step it held for a yes,
// the watch on its sign-in.
const as = (job, fn) => said.run({ job: job || CHAT, under: running()?.taskId || null }, fn);

const keyOf = (userId, job = now()) => `${userId} ${job}`;
// Its name in the browser, where a page can read it: a piece of an id at most.
const short = (job) => (job === CHAT ? "" : String(job).replace(/[^\w-]/g, "").slice(0, 12));

const _jobs = new Map(); // key -> { was: { visible, headless }, forPerson }
const _done = new Map(); // userId -> { visible: Set, headless: Set } of tabs to close
function rec(userId, job) {
  const k = keyOf(userId, job);
  if (!_jobs.has(k)) _jobs.set(k, { was: {}, forPerson: 0 });
  return _jobs.get(k);
}
function toClose(userId, engine, job) {
  if (job === CHAT) return; // the chat's own tab is never closed for it
  if (!_done.has(userId)) _done.set(userId, { visible: new Set(), headless: new Set() });
  _done.get(userId)[engine].add(short(job));
}

const memories = () => [require("./browse-engine"), require("./spend-guard"), require("./wallet")];

// One job's tab and what is known of its page, given to another.
function handOver(userId, from, to) {
  if (from === to || !require("./browse-engine").browsed(userId, from)) return false;
  const mine = _jobs.get(keyOf(userId, from)), theirs = rec(userId, to);
  for (const engine of ENGINES) {
    const waiting = theirs.was[engine];
    if (waiting !== undefined && waiting !== from) toClose(userId, engine, waiting);
    // Handed on before it was ever used: still under the name before.
    theirs.was[engine] = mine?.was[engine] !== undefined ? mine.was[engine] : from;
  }
  if (mine) theirs.forPerson = mine.forPerson;
  for (const m of memories()) m.moveJob(keyOf(userId, from), keyOf(userId, to));
  _jobs.delete(keyOf(userId, from));
  return true;
}

function forget(userId, job) {
  for (const m of memories()) m.moveJob(keyOf(userId, job), null);
  _jobs.delete(keyOf(userId, job));
}

// A question that waits on this job's page.
function questionOn(userId, job) {
  const ctx = require("./context"), open = require("./open-questions");
  return open.has(ctx, userId) && open.of(ctx, userId).some((q) => q.browserJob === job || q.taskId === job);
}

// A job is over. `asked`: a task of the person's, not a routine.
function ended(userId, job, { asked = false } = {}) {
  if (_asked.get(userId)?.job === job) _asked.delete(userId);
  const engines = require("./browse-engine");
  if (!engines.browsed(userId, job) || questionOn(userId, job)) return;
  // Not over a page the chat has opened since.
  if (asked && engines.browsed(userId, CHAT) < engines.browsed(userId, job)) { handOver(userId, job, CHAT); return; }
  if (!asked && !_jobs.get(keyOf(userId, job))?.forPerson) for (const engine of ENGINES) toClose(userId, engine, job);
  forget(userId, job);
}

// Its page was put in front of the person (lib/sign-in-wall.js openForPerson),
// until the job goes on there.
const leftForPerson = (userId) => { rec(userId, now()).forPerson = Date.now(); };
const THEIRS_MS = 30 * 60 * 1000; // as long as a sign-in is watched for

// The other job on whose tab the person is signing in, if any: this one works
// without coming to the front of the screen they are typing on.
function personIsOn(userId) {
  let last = null;
  for (const [key, r] of _jobs) {
    if (key === keyOf(userId) || !key.startsWith(`${userId} `) || Date.now() - r.forPerson > THEIRS_MS) continue;
    if (!last || r.forPerson > last.at) last = { job: key.slice(String(userId).length + 1), at: r.forPerson };
  }
  return last && last.job;
}

const opens = (body) => (body.op === "batch" ? body.url || (body.steps || []).some((s) => s && s.url) : body.step && body.step.url);

// What goes with every request to the sandbox computer's browsers
// (lib/sandbox.js sandboxBrowse): whose it is, the tab it takes over, the tabs
// that are finished with, and the page it is on, opened again if its tab has gone.
function withStep(userId, body) {
  const engine = body.engine || "visible", out = { job: short(now()) };
  const was = _jobs.get(keyOf(userId))?.was[engine];
  if (was !== undefined) out.was = short(was);
  const done = _done.get(userId)?.[engine];
  if (done?.size) out.done = [...done];
  if ((body.op === "step" || body.op === "batch") && !opens(body)) {
    const at = require("./browse-engine").pageOf(userId, engine);
    if (at) out.at = at;
  }
  const theirs = personIsOn(userId);
  if (theirs) out.behind = short(theirs);
  return out;
}
// The browser has it: said once.
function stepSent(userId, body, sent) {
  if (!["step", "batch"].includes(body.op)) return;
  const engine = body.engine || "visible";
  if (sent.was !== undefined) delete _jobs.get(keyOf(userId))?.was[engine];
  for (const d of sent.done || []) _done.get(userId)?.[engine].delete(d);
}

// --- Routines step aside ---
const BUSY_MS = 60 * 1000;      // an LLM thinks this long between two steps at most
const ASIDE_MS = 10 * 60 * 1000; // then the routine goes on beside it
const _asked = new Map(); // userId -> { job, at } of the last step the person's own work took
const byItself = () => ["automation", "reminder"].includes(running()?.kind);

function noteUse(userId, body) {
  if (!["step", "batch", "read_pages"].includes(body.op) || body.step?.action === "sign_in_code") return;
  const mine = _jobs.get(keyOf(userId));
  if (mine) mine.forPerson = 0;
  if (byItself()) return;
  _asked.set(userId, { job: now(), at: Date.now() });
}

// Waits while the person's own work is in the browser, `already` counting
// towards the longest. Returns how long it waited, given back to the run's
// time allowance. Two jobs' steps at once on a Mac short of memory each ran
// out their 60 seconds.
async function stepAside(userId, already = 0, { every = 1000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const began = Date.now(), signal = running()?.signal;
  const busy = () => { const a = _asked.get(userId); return !!a && Date.now() - a.at < BUSY_MS; };
  let looked = 0;
  while (busy() && already + (Date.now() - began) < ASIDE_MS && !signal?.aborted) { looked++; await sleep(every); }
  if (!looked) return 0;
  const waited = Date.now() - began;
  console.log(`[browse] a routine waited ${Math.round(waited / 1000)}s for the person's own work in the browser`);
  const budget = running()?.budget;
  if (budget) budget.startedAt += waited;
  return waited;
}

module.exports = { CHAT, now, as, keyOf, short, handOver, ended, leftForPerson, withStep, stepSent, noteUse, stepAside, _reset: () => { _jobs.clear(); _done.clear(); _asked.clear(); } };

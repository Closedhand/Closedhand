// The sandbox computer's screen and its browser take most of a gigabyte, used
// or not. Where Docker has little memory (entrypoint.sh decides) they rest:
// they start when something needs them, and stop after 15 minutes with nothing
// using them, as the Mac's sandbox computer does (desktop/workspace/host.js),
// and in its words, so the bot and the dashboard know what asleep and starting
// mean. Files and commands need no screen and are answered all the time.
// entrypoint.sh starts each part, and holds each while the folder it shares
// with this has a file named asleep.
const fs = require("fs");
const path = require("path");

const REST_AFTER_MS = 15 * 60 * 1000; // the Mac's
const START_CAP_MS = 90 * 1000;
const HOLD_MS = 12 * 1000; // a request waits this long for the start, as on the Mac
const PARTS = ["display", "windows", "browser", "stream"];

// dir: the folder shared with entrypoint.sh. ready: whether the screen and
// its browser answer. stop: ends them. busy: whether anything is at work.
function createRest({ dir, ready, stop, busy, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const flag = path.join(dir, "asleep");
  let state = fs.existsSync(flag) ? "sleeping" : "running";
  let error = "", lastUse = now(), using = 0, pending = null;

  // Each part waits on a pipe of its own, which costs nothing. One not
  // waiting yet has no reader, and is told again.
  function tell() {
    for (const part of PARTS) {
      try {
        const fd = fs.openSync(path.join(dir, part), fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
        try { fs.writeSync(fd, "\n"); } finally { fs.closeSync(fd); }
      } catch { /* nobody waiting */ }
    }
  }
  function wake() {
    lastUse = now();
    if (state === "running") return Promise.resolve();
    if (state === "stopping") return pending.then(wake);
    if (pending) return pending;
    state = "starting"; error = "";
    pending = (async () => {
      const began = now();
      try {
        fs.rmSync(flag, { force: true });
        for (;;) {
          tell();
          if (await ready()) break;
          if (now() - began > START_CAP_MS) throw new Error("The sandbox computer's browser did not start. Try again.");
          await wait(250);
        }
        state = "running"; lastUse = now();
        console.log(`[screen] awake in ${((now() - began) / 1000).toFixed(1)} s`);
      } catch (e) { state = "error"; error = e.message; console.error(`[screen] ${error}`); }
    })().finally(() => { pending = null; });
    return pending;
  }
  async function rest() {
    if (state !== "running" || using || now() - lastUse < REST_AFTER_MS) return;
    if (await busy() || using || state !== "running" || now() - lastUse < REST_AFTER_MS) return;
    state = "stopping";
    pending = (async () => {
      fs.writeFileSync(flag, "");
      await stop();
      state = "sleeping";
      console.log("[screen] asleep after 15 quiet minutes");
    })().catch((e) => { console.error(`[screen] could not rest: ${e.message}`); state = "sleeping"; }).finally(() => { pending = null; });
    await pending;
  }
  function status() {
    return { status: state, error: error || undefined, message: error || (state === "starting" ? "Starting the sandbox computer…" : state === "running" ? "Ready" : "The sandbox computer starts when you need it.") };
  }
  // In use until the answer has gone.
  function hold(closes) {
    using++; lastUse = now();
    closes.once("close", () => { using--; lastUse = now(); });
  }
  // Before a request that needs the screen: true once it is up, else it has
  // been answered with how the start is going, which the bot waits on.
  async function needed(res) {
    hold(res);
    if (state === "running") return true;
    await Promise.race([wake(), wait(HOLD_MS)]);
    if (state === "running") return true;
    res.status(503).json(status());
    return false;
  }
  return { wake, rest, status, hold, needed, get state() { return state; } };
}

module.exports = { createRest };

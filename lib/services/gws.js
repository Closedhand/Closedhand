// lib/services/gws.js -- Google Workspace CLI wrapper
// Uses the user's existing OAuth token from getGoogleToken().
// Falls back gracefully if gws binary is not available.

const path = require("path");
const { execFile, execFileSync } = require("child_process");
const { getGoogleToken } = require("./google");

// Find gws binary: check node_modules/.bin first, then global
const localBin = path.resolve(__dirname, "../../node_modules/.bin/gws");
let gwsBin = null;
let gwsAvailable = false;

try {
  execFileSync(localBin, ["--version"], { encoding: "utf-8", timeout: 5000, stdio: "pipe" });
  gwsBin = localBin;
  gwsAvailable = true;
  console.log("[gws] Google Workspace CLI available (local)");
} catch {
  try {
    execFileSync("gws", ["--version"], { encoding: "utf-8", timeout: 5000, stdio: "pipe" });
    gwsBin = "gws";
    gwsAvailable = true;
    console.log("[gws] Google Workspace CLI available (global)");
  } catch {
    console.log("[gws] Not available, using raw HTTP fallback");
  }
}

function isGwsAvailable() {
  return gwsAvailable;
}

// Run a gws command with the user's OAuth token injected via env var.
// Returns parsed JSON. Throws on failure. The arguments are a list and no
// shell runs them: a search can hold quotes written by the model or taken
// from mail, and a shell would treat them as commands.
//
// It runs beside everything else, never in its way: run synchronously, one
// slow attachment held the whole of Closedhand (every chat, the web chat's
// live reply) until it was stopped 15 s later (2026-12-10). Each run starts
// its own Node process, so a few go at once and the rest wait their turn:
// a mail search asks for ten messages together.
const AT_ONCE = 3;
const waiting = [];
let running = 0;
function turn() {
  if (running < AT_ONCE) { running++; return Promise.resolve(); }
  return new Promise((resolve) => waiting.push(resolve));
}
function done() {
  const next = waiting.shift();
  if (next) next(); else running--;
}
const MAX_OUTPUT = 10 * 1024 * 1024;
async function gwsCommand(args, timeoutMs = 15000) {
  if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) throw new Error("gws arguments must be a list of strings");
  if (!gwsBin) throw new Error("gws not available");
  const token = await getGoogleToken();
  if (!token) throw new Error("Google not connected");

  await turn();
  let result;
  try {
    result = await new Promise((resolve, reject) => {
      execFile(gwsBin, args, {
        env: { ...process.env, GOOGLE_WORKSPACE_CLI_TOKEN: token },
        encoding: "utf-8",
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT,
      }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    });
  } catch (e) {
    // Node's message repeats every argument, the search included, and
    // callers log it. Say how it ended, never what was asked.
    const how = e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? `more than ${MAX_OUTPUT / 1024 / 1024} MB back`
      : e.killed && e.signal ? `no answer in ${Math.round(timeoutMs / 1000)} s`
      : e.signal || `exit ${typeof e.code === "number" ? e.code : "?"}`;
    throw new Error(`gws ${args.slice(0, 3).join(" ")} failed (${how})`);
  } finally {
    done();
  }

  return JSON.parse(result);
}

module.exports = { isGwsAvailable, gwsCommand };

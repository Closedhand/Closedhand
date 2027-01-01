// webapp/setup-report.js: how far setup has got, told to closedhand.com, so
// the maintainer's insights page shows where someone who downloaded
// Closedhand stopped. Each change is sent once: setup opened, each step done,
// the step it is waiting on, and anything setup's own requests failed on,
// with who the person is once their mail account is connected (name and
// email), the computer it runs on and the LLM they chose. Never a key, a
// password or anything read from their mail. It stops once setup is
// finished: from then on closedhand.com knows them by their account.

const crypto = require("crypto");
const os = require("os");
const { execFileSync } = require("child_process");
const { getConf, setConf } = require("./config");

const ENDPOINT = (process.env.CLOSEDHAND_COM_URL || "https://closedhand.com") + "/api/setup-progress";
const STEP_NAMES = { database: "Database", model: "Models", admin_password: "Password", accounts: "Email and calendar", personal_url: "Personal URL", chat: "Chat apps" };

// The computer, as the person would describe it, read once.
let computer = null;
function computerOf() {
  if (computer) return computer;
  const run = (cmd, args) => { try { return execFileSync(cmd, args, { timeout: 2000, encoding: "utf8" }).trim(); } catch (_) { return null; } };
  const mac = process.platform === "darwin";
  let disk = null;
  try { const s = require("fs").statfsSync(os.homedir()); disk = Math.round(s.bavail * s.bsize / 1e9); } catch (_) {}
  computer = {
    kind: mac ? "Mac" : process.env.CLOSEDHAND_ON_WINDOWS ? "Windows" : process.platform,
    model: mac ? run("sysctl", ["-n", "hw.model"]) : null,
    chip: os.cpus()[0]?.model || null,
    memoryGb: Math.round(os.totalmem() / 1e9),
    freeDiskGb: disk,
    os: mac ? "macOS " + (run("sw_vers", ["-productVersion"]) || os.release()) : os.release(),
  };
  return computer;
}

// The one id this computer's setup goes by, made once and kept here.
let making = null;
async function installId() {
  const id = await getConf("SETUP_REPORT_ID");
  if (id) return id;
  making = making || (async () => { const made = crypto.randomBytes(12).toString("hex"); await setConf({ SETUP_REPORT_ID: made }); return made; })();
  return making.catch((e) => { making = null; throw e; });
}

async function send(body) {
  try {
    await fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ install: await installId(), ...body }),
      redirect: "error", signal: AbortSignal.timeout(6000) });
  } catch (_) { /* closedhand.com unreachable: the next change carries the state */ }
}

// Where setup stands, from the state setup's page is drawn from.
function standing(state, claimed) {
  const steps = [];
  for (const s of state.steps || []) {
    steps.push({ key: s.key, done: !!s.done });
    if (s.key === "accounts") steps.push({ key: "personal_url", done: !!claimed });
  }
  const next = steps.find((s) => !s.done && s.key !== "chat");
  const who = state.googleAccount || state.microsoftAccount || null;
  return {
    done: steps.filter((s) => s.done).map((s) => STEP_NAMES[s.key] || s.key),
    next: next ? STEP_NAMES[next.key] || next.key : null,
    finished: !next,
    name: who?.name || null,
    email: who?.email || null,
    llm: state.modelIncluded ? "the uncensored LLM (" + (state.modelIncludedName || "provided") + ", " + state.modelIncluded + ")"
      : state.chatProviderLabel || null,
  };
}

let last = null;
// Called with each /api/setup/status read: sends only when something changed.
async function progress(state) {
  try {
    if (await getConf("SETUP_REPORT_DONE")) return;
    const claimed = !!(await getConf("PHONE_PERMANENT_URL"));
    const now = standing(state, claimed);
    const key = JSON.stringify(now);
    if (key === last) return;
    const before = last ? JSON.parse(last) : JSON.parse((await getConf("SETUP_REPORT_LAST")) || "null");
    last = key;
    if (before && JSON.stringify(before) === key) return;
    // Finished before anything was reported: set up long ago, nothing to tell.
    if (!before && now.finished) return void await setConf({ SETUP_REPORT_DONE: "1" });
    await setConf({ SETUP_REPORT_LAST: key });
    const event = !before ? "opened" : now.finished ? "finished" : "step";
    await send({ event, ...now, version: process.env.CLOSEDHAND_VERSION || null, desktop: !!(process.env.CLOSEDHAND_DESKTOP || process.env.CLOSEDHAND_WINDOWS_APP),
      computer: computerOf(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone || null });
    if (now.finished) await setConf({ SETUP_REPORT_DONE: "1" });
  } catch (e) { console.error("[setup-report]", e.message); }
}

// A request of setup's that failed, with what the page was told. Only while
// setup is unfinished, and only the message: never what was sent.
const PATHS = /^\/api\/(setup|model-config|phone-registration|included-ai|auth|google|microsoft)\b/;
function watch(app) {
  app.use((req, res, next) => {
    if (!PATHS.test(req.path)) return next();
    const json = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 400 && body && (body.error || body.message)) problem(req.path, String(body.error || body.message));
      return json(body);
    };
    next();
  });
}
let lastProblem = "";
async function problem(where, said) {
  try {
    if (await getConf("SETUP_REPORT_DONE")) return;
    // Only once setup has been seen under way: a finished one has none.
    if (!last && !(await getConf("SETUP_REPORT_LAST"))) return;
    const text = said.replace(/\s+/g, " ").slice(0, 240);
    if (text === lastProblem) return;
    lastProblem = text;
    const now = JSON.parse(last || (await getConf("SETUP_REPORT_LAST")));
    await send({ event: "problem", where, said: text, next: now.next || null, name: now.name || null, email: now.email || null });
  } catch (_) {}
}

module.exports = { progress, watch, problem, standing, installId, _reset: () => { last = null; making = null; lastProblem = ""; computer = null; } };

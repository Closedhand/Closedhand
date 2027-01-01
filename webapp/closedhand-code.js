// closedhand-code.js: Closedhand Code, the coding app that comes with the
// subscription. It is OpenCode (MIT), in its own screens, set up already: the
// person chooses a project's folder and it opens there, in the web chat's Code
// tab (public/code-tab.js) or in Terminal, using Closedhand Abliterated through coding-apps.js. Only in the
// Mac app, and only for a page open on that Mac, or a phone connected from
// one (code-phone.js): it works on their files.
//
// OpenCode is downloaded once, when they ask for it, at the version and
// checksum written here, so what runs is what was tried. It keeps its own
// files in Closedhand's folder, apart from any OpenCode of the person's own.
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn, execFile } = require("child_process");
const { MODEL, LIMITS } = require("./coding-apps");
const TOOLS_AT = require("./code-search").WHERE;
const { createCodeWatch } = require("./code-watch");
const github = require("./code-github");

const OPENCODE = {
  version: "2.6.7",
  url: "https://github.com/anomalyco/opencode/releases/download/v2.6.7/opencode-darwin-arm64.zip",
  sha256: "d9e33dc8611784f98bfdf290a43fa3cd08c6c3da81e241bea583fe09c728ce51",
  bytes: 113797936, needs: 500e6,
};
const HOST = "127.0.0.1", PORT = 3344; // the same port each time, so the browser keeps how they set its screens
const KEPT_FOLDERS = 30; // they take one off the list themselves
// Nobody has it open and it has asked the LLM nothing for this long: it stops.
const IDLE_MS = 30 * 60 * 1000, LOOK_MS = 5 * 60 * 1000;
const WORKING_MS = 3 * 60 * 1000;

const said = (message, status = 409) => Object.assign(new Error(message), { status, said: true });
const quoted = (text) => "'" + String(text).replace(/'/g, `'\\''`) + "'";
const within = (inner, outer) => { const way = path.relative(outer, inner); return way === "" || (!way.startsWith(".." + path.sep) && way !== ".." && !path.isAbsolute(way)); };

// What OpenCode is told. Choosing the folder is the yes for working in it:
// edits and commands go ahead there, and only these ask first: what can't be
// taken back, what leaves this Mac, and what changes the Mac itself. When every
// command asked, so did `cat` and `echo`. OpenCode reads a line command by
// command, whatever is piped or nested, and the last rule that fits wins; a
// line it can't read always asks. It is care, not a wall: a project's own
// scripts can do anything the person can.
const ASKS = [
  // Gone for good.
  "rm -*", "rm * -*", "\\rm -*", ...["/", " ", "'", '"'].map((before) => `*${before}rm -*`), "find * -delete*", "find * rm *", "xargs *rm *", "git clean *", "git reset *--hard*", "git checkout -- *", "git checkout * -- *", "git checkout .",
  "git restore *", "git stash drop *", "git stash clear", "git branch *-D *", "git push *", "* git push *", "git -C * push *", "dropdb *",
  // Leaves this Mac: sent, published or put online.
  "gh *", "github-api *", "npm publish *", "pnpm publish *", "yarn publish *", "yarn npm publish *", "cargo publish *", "gem push *", "twine *", "docker push *",
  "ssh *", "scp *", "sftp *", "rsync *:*", ...["-d", "-F", "-T", "-X", "--data", "--form", "--json", "--request", "--upload-file"].flatMap((f) => [`curl ${f}*`, `curl * ${f}*`]),
  ...["vercel", "netlify", "railway", "fly", "flyctl", "heroku", "wrangler", "firebase", "eas", "supabase", "serverless", "sls", "sst", "cdk", "pulumi", "terraform", "kubectl", "helm", "aws", "az", "gcloud", "doctl"].flatMap((c) => [`${c} *`, `npx ${c}*`]),
  // The Mac itself, and what is installed for all of it.
  "sudo *", "su *", "osascript *", "defaults *", "launchctl *", "security *", "diskutil *", "dd *", "crontab *", "killall *", "shutdown *", "reboot *", "installer *", "networksetup *", "systemsetup *", "tccutil *", "chsh *",
  "brew install *", "brew uninstall *", "brew upgrade *", "npm * -g *", "npm * --global *", "git config *--global *",
  // Whatever is handed to it, unseen: a script straight from the internet.
  ...["sh", "bash", "zsh", "python", "python3", "node"].flatMap((c) => [c, `${c} -`, `${c} <(*`]), "sh -s *", "bash -s *", "zsh -s *", "eval *",
  // The rest of their home folder, and where keys and passwords are kept.
  "* ~", "*~/*", "*$HOME*", "*${HOME}*", ...[".ssh", ".aws", ".gnupg", ".netrc", "Library/Keychains", "Library/Application Support"].map((f) => `*/${f}*`),
];
// Of those, everyday work: what a project builds again, and its own server.
const FINE = ["git restore --staged *", ...["node_modules", "dist", "build", "out", "coverage", ".next", ".cache"].flatMap((f) => [`rm -rf ${f}`, `rm -rf ./${f}`, `rm -r ${f}`]),
  "github-api GET *", "curl *http://localhost:*", "curl *http://127.0.0.1:*", "curl * localhost:*"];
// Outside the project: temporary files, and the programs every Mac has.
const AROUND = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders", "/usr", "/opt/homebrew", "/dev"];
const rule = (action, resource, effect) => ({ action, resource, effect });

// Plan, beside Build where they type. OpenCode's own told the person to change
// over to Build themselves once they liked the plan, and its commands could
// still change things. This one only reads, asks whether to go ahead, and goes
// on as Build when they say so (start_work in code-search.js, leavePlan below).
const PLAN = "Plan";
const READS = [...["ls", "pwd", "cat", "head", "tail", "wc", "file", "stat", "du", "df", "tree", "grep", "rg", "find", "sort", "uniq", "cut", "diff", "cmp", "jq", "nl", "column", "basename", "dirname", "realpath", "which", "echo", "date", "uname", "sw_vers",
  "git status", "git log", "git diff", "git show", "git blame", "git ls-files", "git grep", "git rev-parse", "git describe", "git shortlog", "git remote -v", "git branch -a", "git branch --list", "git branch --show-current", "git stash list", "github-api GET", "npm ls", "npm outdated", "npm view"].flatMap((c) => [c, c + " *"]),
  "git branch", "git remote", "git tag", "node --version", "node -v", "npm --version", "npm -v", "python3 --version"];
// The same programs, told to write.
const WRITES = ["* >*", "*>>*", "find * -delete*", "find * -exec*", "find * -ok*", "find * -fprint*", "find * -fls*", "sort *-o*", "sort *--output*", "tree *-o *", "git * --output*", "git *--ext-diff*", "rg *--pre*", "git grep *-O*", "git grep *--open-files-in-pager*", "file *-C*", "date *-s*"];
const ONLY_READS = [rule("edit", "*", "deny"), rule("shell", "*", "deny"), ...READS.map((c) => rule("shell", c, "allow")), ...WRITES.map((c) => rule("shell", c, "deny"))];
const PLANNING = `You are the coding agent in Closedhand Code, in Plan: work out how to do what the person asks and show them, before anything changes.

Nothing can be changed here. Files can't be edited, and only commands that read go through, so don't try others. Look through the project as far as the job needs. When a choice is the person's and changes the plan, ask it with the question tool.

Then write the plan in your reply: what will change and where, in the order you'll do it, and how you'll check that it works. The person may not be a programmer, so use plain words, and keep it as short as the job allows. A question that needs nothing changed just gets its answer, without a plan.

After a plan, ask whether to go ahead with the question tool: one question, its header exactly "Plan", with exactly two options in the person's language, "Go ahead" first and "Not yet" second. When they say to go ahead, there or in a message of their own, call start_work: in execute, \`return await tools.closedhand.start_work({})\`. From then on you can change files and run commands: do the whole plan without asking again. If they want something different, change the plan and ask again.
`;
function configFor({ baseURL, key, shell, tools }) {
  return {
    $schema: "https://opencode.ai/config.json",
    model: "closedhand/" + MODEL, small_model: "closedhand/" + MODEL,
    share: "disabled", autoupdate: false, shell,
    provider: { closedhand: { npm: "@ai-sdk/openai-compatible", name: "Closedhand", options: { baseURL, apiKey: key },
      models: { [MODEL]: { name: "Closedhand Abliterated", limit: { context: LIMITS.context, output: LIMITS.output } } } } },
    mcp: { closedhand: { type: "remote", url: tools, headers: { Authorization: "Bearer " + key }, oauth: false } },
    permissions: [rule("shell", "*", "allow"), ...ASKS.map((c) => rule("shell", c, "ask")), ...FINE.map((c) => rule("shell", c, "allow")),
      rule("external_directory", "*", "ask"), ...AROUND.map((d) => rule("external_directory", d + "/*", "allow"))],
    // OpenCode's own stays for the sessions that are in it. A plan's only
    // helper is the one that looks things up, which now can do no more.
    agents: { plan: { hidden: true }, explore: { permissions: ONLY_READS },
      [PLAN]: { mode: "primary", description: "Shows you the plan and waits for your go-ahead before changing anything.", system: PLANNING,
        permissions: [...ONLY_READS, rule("subagent", "*", "deny"), rule("subagent", "explore", "allow")] } },
  };
}
// Closedhand Abliterated is the only LLM it uses, whatever keys the person has
// for others, and a project brings no add-ons: those run as soon as its folder
// is opened, whoever wrote it. These sit in OpenCode's main settings file, the
// one place a project's own settings can't answer back (tried 2026-12-25).
const policiesFor = (skills) => ({ $schema: "https://opencode.ai/config.json", policies: [
  ["provider.use", "*", "deny"], ["provider.use", "closedhand", "allow"], ["plugin.use", "*", "deny"], ["mcp.use", "*", "deny"], ["mcp.use", "closedhand", "allow"],
  ["websearch.use", "*", "deny"], // each is a company of its own: Closedhand's search instead (code-search.js)
  ...skills.map((name) => ["skill.use", name, "deny"]),
].map(([action, resource, effect]) => ({ action, resource, effect })) });
// The skills the person keeps in their home folder for other coding apps, by
// name. OpenCode finds them from any project under that folder, and one Mac
// had 1,200: a third of what the LLM can hold, in every conversation.
function theirSkills(home) {
  const names = new Set();
  const look = (folder, depth) => {
    let inside;
    try { inside = fs.readdirSync(folder, { withFileTypes: true }); } catch (_) { return; }
    if (inside.some((f) => f.name === "SKILL.md")) names.add(path.basename(folder));
    else if (depth) for (const f of inside) if (f.isDirectory() || f.isSymbolicLink()) look(path.join(folder, f.name), depth - 1);
  };
  for (const app of [".agents", ".claude"]) look(path.join(home, app, "skills"), 4);
  return [...names];
}

// OpenCode's home is a folder of its own, so the notes the person keeps in
// theirs for other coding apps are not taken as notes for this one. A
// project's own are read. This is its one general note, with the preferences
// they gave Closedhand: how they want things done holds here too. Nothing else
// Closedhand knows about them goes to it.
// OpenCode lists the search among what execute can call, not beside its own
// tools, and unless told the LLM used it for one question in three.
const NOTE = "Say what you did in plain words: the person may not be a programmer.\nTo look something up on the web, search first: in execute, `return await tools.closedhand.web_search({ query: \"...\" })`. Then read a page it finds with webfetch.\n";
function noteFor(preferences, more = "") {
  const list = (preferences || []).map((p) => String(p || "").replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!list.length) return NOTE + more;
  return NOTE + more + "\nHow this person likes things done, from the preferences they gave Closedhand. Follow the ones that fit the work here, in what you say and what you write; some are about other things, like email. They are private: never copy them, or anything personal in them, into the project's files.\n" + list.map((p) => "- " + p).join("\n") + "\n";
}

const OURS = ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"];
const PRIVATE = ["OPENCODE_SERVER_PASSWORD", "OPENCODE_PASSWORD", "OPENCODE_CONFIG_CONTENT"];
// The shell its commands run in: the person's own, without what was set for
// OpenCode alone (its password, the key to the LLM, where it keeps things).
function shellScript(shell, theirs) {
  const back = OURS.map((k) => (theirs[k] ? `export ${k}=${quoted(theirs[k])}` : `unset ${k}`));
  return ["#!/bin/sh", "unset " + PRIVATE.join(" "), ...back, `exec ${quoted(shell)} "$@"`, ""].join("\n");
}

// deps, for a test: spawn, run, fetch, opencode, dir, data, port, platform, arch, times.
// tell, over, covered: telling them in their chat app (code-watch.js). phoneAt():
// when a phone of theirs last asked for anything.
function createClosedhandCode({ port, chooseFolder, preferences = async () => [], tell = async () => false, over, covered, phoneAt = () => 0, deps = {} }) {
  const release = deps.opencode || OPENCODE;
  const start = deps.spawn || spawn, get = (...a) => (deps.fetch || fetch)(...a);
  const run = deps.run || ((cmd, args, options) => new Promise((resolve, reject) => execFile(cmd, args, { encoding: "utf8", timeout: 60000, ...options }, (e, out) => (e ? reject(e) : resolve(out)))));
  const T = { up: 30000, shell: 8000, idle: IDLE_MS, look: LOOK_MS, ...deps.times };
  const home = os.homedir();
  const dir = () => deps.dir || path.join(path.resolve(process.env.STORAGE_DIR || path.join(__dirname, "..", "data", "storage")), "closedhand-code");
  const at = (...p) => path.join(dir(), ...p);
  const program = () => at("opencode-" + release.version, "opencode");
  const here = () => (deps.platform || process.platform) === "darwin" && (deps.arch || process.arch) === "arm64" && !!process.env.CLOSEDHAND_DESKTOP;
  const ready = () => fs.existsSync(program());

  let getting = null, had = 0, failed = "", server = null, starting = null, usedAt = 0, askedAt = 0, onUp = () => {};

  // ---- The download -------------------------------------------------------
  async function fetchIt() {
    const parts = at("getting");
    fs.rmSync(parts, { recursive: true, force: true });
    fs.mkdirSync(parts, { recursive: true, mode: 0o700 });
    try {
      const { bavail, bsize } = fs.statfsSync(parts);
      if (bavail * bsize < release.needs) throw said("Closedhand Code needs 500 MB free on this Mac. Free some space, then try again.");
      const res = await get(release.url, { signal: AbortSignal.timeout(30 * 60 * 1000) });
      if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
      const zip = path.join(parts, "opencode.zip"), file = await fs.promises.open(zip, "w", 0o600), hash = crypto.createHash("sha256");
      try {
        for await (const piece of res.body) {
          had += piece.length;
          if (had > release.bytes) throw new Error("longer than it should be");
          hash.update(piece);
          await file.write(piece);
        }
      } finally { await file.close(); }
      if (hash.digest("hex") !== release.sha256) throw new Error("not the file it should be");
      const out = path.join(parts, "out");
      await run("/usr/bin/ditto", ["-x", "-k", zip, out]);
      fs.chmodSync(path.join(out, "opencode"), 0o755);
      await stop();
      for (const name of fs.readdirSync(dir())) if (/^opencode-/.test(name)) fs.rmSync(at(name), { recursive: true, force: true });
      fs.renameSync(out, path.dirname(program()));
    } finally { fs.rmSync(parts, { recursive: true, force: true }); }
  }
  // One download at a time; the page follows it by asking for the state.
  function download() {
    if (ready() || getting) return getting || Promise.resolve();
    had = 0; failed = "";
    getting = fetchIt().catch((e) => {
      console.error("[closedhand code] download:", String(e.message).slice(0, 200));
      failed = e.said ? e.message : "The download didn’t finish. Try again.";
    }).finally(() => { getting = null; });
    return getting;
  }

  // ---- The folders opened before, newest first ------------------------------
  function folders() {
    try { return JSON.parse(fs.readFileSync(at("folders.json"), "utf8")).filter((f) => typeof f === "string" && fs.existsSync(f)); } catch (_) { return []; }
  }
  function remember(folder) {
    fs.writeFileSync(at("folders.json"), JSON.stringify([folder, ...folders().filter((f) => f !== folder)].slice(0, KEPT_FOLDERS)), { mode: 0o600 });
  }
  // Off the list, and nothing else: the folder and its sessions stay, and are
  // there again if they choose it again.
  function forget(folder) {
    fs.writeFileSync(at("folders.json"), JSON.stringify(folders().filter((f) => f !== folder)), { mode: 0o600 });
  }
  // Where a folder is, in words: "~" means nothing to most people.
  function whereabouts(folder) {
    const parent = path.dirname(folder);
    if (parent === home) return "In your home folder";
    return "In " + (within(parent, home) ? path.relative(home, parent).split(path.sep).join(" › ") : parent);
  }
  // A project's own folder: never the whole home folder or disk, which it
  // would read through, nor Closedhand's own data.
  function usable(folder) {
    let real;
    try { real = fs.realpathSync(folder); if (!fs.statSync(real).isDirectory()) throw new Error(); }
    catch (_) { throw said("That folder isn’t there any more. Choose another."); }
    if (within(fs.realpathSync(home), real)) throw said("Choose the project’s own folder, not your whole home folder.");
    let own = deps.data || path.dirname(path.dirname(dir())); // the app's folder: storage, database and all
    try { own = fs.realpathSync(own); } catch (_) {}
    if (within(real, own) || within(own, real)) throw said("Closedhand keeps its own files there. Choose your project’s folder.");
    return real;
  }

  // ---- OpenCode itself ------------------------------------------------------
  // What the person's own Terminal would have (PATH and the rest), and nothing
  // of this process's, which holds Closedhand's keys.
  async function theirEnvironment() {
    const base = {};
    for (const k of ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TZ"]) if (process.env[k]) base[k] = process.env[k];
    base.LANG = process.env.LANG || "en_US.UTF-8";
    base.PATH = "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin";
    const shell = /\/(zsh|bash)$/.test(base.SHELL || "") && fs.existsSync(base.SHELL) ? base.SHELL : "/bin/zsh";
    const mark = "ch" + crypto.randomBytes(8).toString("hex");
    try {
      const out = await run(shell, ["-l", "-i", "-c", `printf %s ${mark}; /usr/bin/env -0; printf %s ${mark}`], { env: { ...base, TERM: "dumb" }, timeout: T.shell, maxBuffer: 4e6, cwd: home });
      for (const line of (out.split(mark)[1] || "").split("\0")) {
        const eq = line.indexOf("=");
        if (eq > 0 && !/^(TERM|PWD|OLDPWD|SHLVL|_|OPENCODE.*)$/.test(line.slice(0, eq))) base[line.slice(0, eq)] = line.slice(eq + 1);
      }
    } catch (e) { console.warn("[closedhand code] their shell's settings were not read:", String(e.message).slice(0, 120)); }
    return { shell, env: base };
  }
  const freePort = (want) => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", (e) => (want ? freePort(0).then(resolve, reject) : reject(e)));
    s.listen(want, HOST, () => { const { port: p } = s.address(); s.close(() => resolve(p)); });
  });
  const ask = async (s, method, where, body) => {
    const res = await get(`http://${HOST}:${s.port}${where}`, { method, signal: AbortSignal.timeout(10000),
      headers: { authorization: "Basic " + Buffer.from("opencode:" + s.password).toString("base64"), "content-type": "application/json", accept: "application/json" }, body: body && JSON.stringify(body), redirect: "manual" });
    if (!res.ok) throw new Error(`${where} answered ${res.status}`);
    return res.status === 204 ? null : res.json();
  };

  // One left behind by a hard stop still holds its port and memory.
  async function stopLeftBehind() {
    const file = at("running.pid");
    let pid = 0;
    try { pid = Number(fs.readFileSync(file, "utf8")); } catch (_) { return; }
    fs.rmSync(file, { force: true });
    if (!(pid > 1)) return;
    const there = async () => (await run("/bin/ps", ["-p", String(pid), "-o", "command="])).startsWith(dir() + path.sep);
    try {
      if (await there()) process.kill(pid, "SIGTERM");
      for (let n = 0; n < 20 && await there(); n++) await new Promise((r) => setTimeout(r, 150));
    } catch (_) { /* not running */ }
  }
  // Written again each time a project is opened, so a preference added since
  // counts. Not read just now: what was written before stands.
  async function writeNote({ kept, lent }) {
    const more = lent ? github.NOTE : "", file = path.join(kept.XDG_CONFIG_HOME, "opencode", "AGENTS.md");
    let note;
    try { note = noteFor(await preferences(), more); }
    catch (e) {
      console.warn("[closedhand code] their preferences were not read:", String(e.message).slice(0, 120));
      if (fs.existsSync(file)) return;
      note = NOTE + more;
    }
    fs.writeFileSync(file, note, { mode: 0o600 });
  }
  async function boot() {
    await stopLeftBehind();
    const { shell, env } = await theirEnvironment(), wrapper = at("shell", path.basename(shell));
    fs.mkdirSync(at("shell"), { recursive: true, mode: 0o700 });
    fs.writeFileSync(wrapper, shellScript(shell, env), { mode: 0o700 });
    fs.chmodSync(wrapper, 0o700);
    // The key lives as long as this OpenCode does and is written nowhere.
    const s = { up: crypto.randomBytes(6).toString("hex"), port: await freePort(deps.port ?? PORT), password: crypto.randomBytes(24).toString("base64url"), key: "ch-" + crypto.randomBytes(32).toString("base64url") };
    const kept = Object.fromEntries(OURS.map((k) => [k, at("data", k.slice(4, -5).toLowerCase() || "home")]));
    fs.mkdirSync(kept.HOME, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(kept.XDG_CONFIG_HOME, "opencode"), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(kept.XDG_CONFIG_HOME, "opencode", "opencode.json"), JSON.stringify(policiesFor(theirSkills(home))), { mode: 0o600 });
    s.kept = kept;
    let lent = {};
    if (!await github.signedInHere(run, env, home)) {
      s.lent = "ch-" + crypto.randomBytes(32).toString("base64url");
      lent = github.lend({ dir: at("bin"), url: `http://${HOST}:${port()}${github.WHERE}`, key: s.lent, env });
    }
    await writeNote(s);
    const own = { ...env, ...lent, ...kept, OPENCODE_SERVER_PASSWORD: s.password, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_FREE_MODELS: "1",
      OPENCODE_CONFIG_CONTENT: JSON.stringify(configFor({ baseURL: `http://${HOST}:${port()}/v1`, key: s.key, shell: wrapper, tools: `http://${HOST}:${port()}${TOOLS_AT}` })) };
    const child = start(program(), ["serve", "--hostname", HOST, "--port", String(s.port)], { cwd: dir(), env: own, stdio: ["ignore", "ignore", "pipe"] });
    let last = "";
    child.stderr?.on("data", (d) => { last = (last + d).slice(-300); });
    s.child = child;
    const over = new Promise((_, no) => { child.once("error", no); child.once("exit", (code) => { if (server === s) server = null; no(new Error(`stopped (${code}) ${last}`)); }); });
    over.catch(() => {});
    fs.writeFileSync(at("running.pid"), String(child.pid || ""), { mode: 0o600 });
    const until = Date.now() + T.up;
    for (;;) {
      try { await Promise.race([over, ask(s, "GET", "/api/session")]); break; }
      catch (e) {
        if (child.exitCode !== null || child.signalCode || !child.pid || Date.now() > until) { child.kill?.("SIGKILL"); throw e; }
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    usedAt = Date.now();
    s.timer = setInterval(() => idle(s).catch(() => {}), T.look);
    s.timer.unref?.();
    return s;
  }
  function running() {
    if (server) return Promise.resolve(server);
    starting = starting || boot().then((s) => { server = s; listen(s); onUp(); return s; }).finally(() => { starting = null; });
    return starting;
  }
  // ---- Never asking ----------------------------------------------------------
  // The person's choice, off until they make it: what ASKS would stop for goes
  // ahead. OpenCode has one of its own, but the page it is open in does the
  // answering, so with that closed, in Terminal or from a phone the job waited
  // for them. Answered here instead, as it is asked, so it holds everywhere
  // and turning it on or off takes effect in the middle of a job.
  const neverAsks = () => fs.existsSync(at("never-asks"));
  async function setAsking(never) {
    if (!ready()) throw said("Closedhand Code isn’t set up yet.");
    if (!never) return fs.rmSync(at("never-asks"), { force: true });
    fs.writeFileSync(at("never-asks"), "", { mode: 0o600 });
    if (server) await catchUp(server).catch(unread);
  }
  const answer = (s, q) => {
    if (server !== s || !neverAsks() || !/^\w+$/.test(q?.id) || !/^\w+$/.test(q?.sessionID)) return;
    // The same step over and over is not a yes it needs but another way.
    const body = q.action === "doom_loop" ? { decision: "reject", message: "You have done this same step several times with the same result. Try another way, or say what is in the way." } : { decision: "once" };
    return ask(s, "POST", `/api/session/${q.sessionID}/permission/${q.id}/reply`, body).catch((e) => console.warn("[closedhand code] a question was not answered:", String(e.message).slice(0, 120)));
  };
  const unread = (e) => console.warn("[closedhand code] waiting questions were not read:", String(e.message).slice(0, 120));
  // Asked before this was chosen, or before the line below was there: in
  // every folder worked in lately.
  async function catchUp(s) {
    const recent = (await ask(s, "GET", "/api/session?" + new URLSearchParams({ archived: "false", order: "desc", limit: "50" }))).data || [];
    for (const directory of new Set(recent.map((c) => c.location?.directory).filter(Boolean))) {
      for (const q of (await ask(s, "GET", "/api/permission/request?" + new URLSearchParams({ "location[directory]": directory }))).data || []) await answer(s, q);
    }
  }
  // ---- What happens in it ------------------------------------------------------
  const watch = createCodeWatch({ tell, over, covered, times: deps.times, inFront: () => (fronts.size ? [...fronts.values()].some(Boolean) : null),
    ask: (...a) => (server ? ask(server, ...a) : Promise.reject(new Error("it has stopped"))),
    inTerminal: async () => {
      if (!server) return false;
      const said = await run("/usr/sbin/lsof", ["-nP", `-iTCP:${server.port}`, "-sTCP:ESTABLISHED", "-Fpc"]).catch(() => "");
      return [...said.matchAll(/^p(\d+)\nc(.*)$/gm)].some(([, pid, name]) => Number(pid) !== server?.child.pid && /^opencode/.test(name));
    },
    untouched: deps.untouched || (async () => {
      const said = await run("/usr/sbin/ioreg", ["-c", "IOHIDSystem", "-r", "-d", "1", "-k", "HIDIdleTime"]).catch(() => "");
      return Math.min(Number(/"HIDIdleTime" = (\d+)/.exec(said)?.[1] || 0) / 1e6, Date.now() - phoneAt());
    }) });
  // The pages it is open in, and whether each is what they are looking at
  // (code-tab.js says as it changes).
  const fronts = new Map();
  function looking(page, front) {
    if (!/^\w{6,40}$/.test(page)) return;
    if (front === null) fronts.delete(page);
    else { fronts.delete(page); fronts.set(page, front === true); if (fronts.size > 20) fronts.delete(fronts.keys().next().value); }
  }
  let line = null; // the request OpenCode says it all over
  function listen(s) {
    if (line) return;
    const mine = line = http.get({ host: HOST, port: s.port, path: "/api/event", headers: { authorization: "Basic " + Buffer.from("opencode:" + s.password).toString("base64"), accept: "text/event-stream" } });
    let over = false;
    const again = () => {
      if (over) return;
      over = true;
      if (line !== mine) return;
      line = null;
      if (server === s) setTimeout(() => { if (server === s) listen(s); }, 1000).unref?.();
    };
    mine.on("error", again).on("close", again).on("response", (res) => {
      if (res.statusCode !== 200) return mine.destroy();
      let held = "";
      res.setEncoding("utf8");
      res.on("data", (piece) => {
        const lines = (held + piece).split("\n");
        held = lines.pop();
        for (const l of lines) {
          if (!l.startsWith("data:") || !/"(permission|form|session\.(execution|deleted))\b/.test(l)) continue;
          try {
            const e = JSON.parse(l.slice(5));
            if (e.type === "permission.asked" && neverAsks()) answer(s, e.data); else watch.on(e);
          } catch (_) { /* not one of its events */ }
        }
      });
      if (neverAsks()) catchUp(s).catch(unread);
      watch.lookAgain().catch(unread);
    });
  }
  // The person's answer from their chat app: to a command that waits, to a
  // question, or words to carry on a session with. False when it waits for
  // that answer no more.
  async function reply({ kind, id, session, yes, text, answer: answers }) {
    if (!/^\w+$/.test(session) || (kind !== "message" && !/^\w+$/.test(id))) return false;
    if (kind === "message") {
      const s = await running();
      usedAt = Date.now();
      await ask(s, "POST", `/api/session/${session}/prompt`, { text: String(text) });
      return true;
    }
    const s = server, where = `/api/session/${session}/${kind === "form" ? "form" : "permission"}`;
    if (!s || !((await ask(s, "GET", where)).data || []).some((one) => one.id === id)) return false;
    await ask(s, "POST", `${where}/${id}/reply`, kind === "form" ? { answer: answers } : yes ? { decision: "once" } : { decision: "reject", message: text ? `Not yet. The person answered: ${text}` : "The person said no to this. Don't do it another way; say what is left undone." });
    usedAt = Date.now();
    return true;
  }
  // The second of the two it offers after a plan, in whatever language.
  const notYet = (q, answer) => { const one = q?.state?.input?.questions?.[0]; return one?.header === PLAN && one.options?.[1]?.label === answer; };
  // They have agreed to the plan, says the LLM: from here it is Build. Checked
  // against what they really did: answered its question, and not with "Not
  // yet", or wrote something after seeing what it said.
  async function leavePlan(id) {
    const s = server;
    if (!s || !/^\w+$/.test(id)) throw new Error("That did not work. Ask them to pick Build beside the text box.");
    if ((await ask(s, "GET", `/api/session/${id}`)).data?.agent !== PLAN) return "You can already change files here. Carry on.";
    const said = (await ask(s, "GET", `/api/session/${id}/message`)).data || []; // newest first
    const theirs = said.findIndex((m) => m.type === "user"), last = watch.answered(id);
    const wrote = theirs >= 0 && said.slice(theirs + 1).some((m) => m.type === "assistant" && m.agent === PLAN);
    const answeredNow = last && theirs >= 0 && last.at > (said[theirs].time?.created || 0);
    const asked = answeredNow && said.slice(0, theirs).flatMap((m) => m.content || []).find((c) => c.type === "tool" && c.name === "question");
    if (answeredNow ? notYet(asked, last.said) : !wrote) throw new Error("They have not said to go ahead. Show them the plan, ask with the question tool, and wait for their answer.");
    await ask(s, "POST", `/api/session/${id}/agent`, { agent: "build" });
    return "They have agreed, and you are out of Plan: you can change files and run commands now. Carry the plan out, all of it, then say what you did.";
  }

  // A browser or Terminal that has it open keeps a line to it. So does this,
  // which is nobody having it open. A question put to them in their chat app
  // keeps it up for the answer.
  async function idle(s) {
    if (Date.now() - Math.max(usedAt, askedAt) < T.idle || watch.waits()) return;
    const lines = await run("/usr/sbin/lsof", ["-nP", "-a", "-p", String(s.child.pid), `-iTCP:${s.port}`, "-sTCP:ESTABLISHED", "-Fn"]).catch(() => "");
    const ours = line?.socket?.localPort;
    if (lines.split("\n").some((l) => l.startsWith("n") && !(ours && l.endsWith(":" + ours)))) { usedAt = Date.now() - T.idle + T.look; return; }
    if (server === s) await stop();
  }
  async function stop() {
    const s = server;
    if (!s) return;
    server = null;
    line?.destroy(); line = null;
    watch.stop();
    clearInterval(s.timer);
    if (s.child.exitCode === null && !s.child.signalCode) {
      const gone = new Promise((r) => s.child.once("exit", r));
      s.child.kill("SIGTERM");
      const hard = setTimeout(() => s.child.kill("SIGKILL"), 5000);
      await gone;
      clearTimeout(hard);
    }
    fs.rmSync(at("running.pid"), { force: true });
  }
  process.once("exit", () => { if (server) { server.child.kill("SIGTERM"); fs.rmSync(at("running.pid"), { force: true }); } });

  // ---- Opening it -----------------------------------------------------------
  // `known`, one of the folders opened before; without it they choose one.
  // `from`: the project they have open, whose newest conversation goes on in
  // the folder they choose now, such as one inside it.
  async function open({ known, terminal, from } = {}) {
    if (!ready()) throw said("Closedhand Code isn’t set up yet.");
    if ((known || from) && !folders().includes(known || from)) throw said("That folder isn’t there any more. Choose another.");
    const chosen = known || await chooseFolder(from);
    if (!chosen) return { opened: false };
    const folder = usable(chosen);
    if (folder === from) return { opened: false };
    if (server) await writeNote(server);
    const s = await running();
    usedAt = Date.now();
    if (terminal) {
      // Terminal runs a file it is given; this one removes itself first, as
      // it holds the password.
      const file = at("Closedhand Code.command");
      const lines = ["#!/bin/sh", 'rm -f "$0"', `cd ${quoted(folder)} || exit 1`, ...Object.entries(s.kept).map(([k, v]) => `export ${k}=${quoted(v)}`), `export OPENCODE_PASSWORD=${quoted(s.password)} OPENCODE_DISABLE_AUTOUPDATE=1`, "clear", `exec ${quoted(program())} --server http://${HOST}:${s.port}`, ""];
      fs.rmSync(file, { force: true });
      fs.writeFileSync(file, lines.join("\n"), { mode: 0o700 });
      await run("/usr/bin/open", [file]);
    } else {
      // Where they left off in it: its newest conversation, or its first.
      const newest = async (where) => ((await ask(s, "GET", "/api/session?" + new URLSearchParams({ directory: where, parentID: "null", archived: "false", order: "desc", limit: "1" }))).data || [])[0];
      const brought = from && await newest(from);
      if (brought) await ask(s, "POST", `/api/session/${encodeURIComponent(brought.id)}/move`, { directory: folder });
      const last = brought || await newest(folder);
      const id = String((last || (await ask(s, "POST", "/api/session", { location: { directory: folder } })).data)?.id || "");
      const code = String((await ask(s, "POST", "/api/pair", {})).code || "");
      if (!/^ses_\w+$/.test(id) || !/^[\w-]+$/.test(code)) throw new Error("no session to open");
      // Signs the Code tab in, once, and opens on the folder. `up` tells this
      // run of OpenCode from the next, which that sign-in is no good for.
      remember(folder);
      return { opened: true, folder, page: `http://${HOST}:${s.port}/?session=${id}#pair=${code}`, up: s.up };
    }
    remember(folder);
    return { opened: true, folder };
  }
  async function remove() {
    if (getting) throw said("It is still downloading. Try again when it is done.");
    if (starting) await starting.catch(() => {});
    await stop();
    fs.rmSync(dir(), { recursive: true, force: true });
    failed = "";
  }

  // The key coding-apps.js takes for this OpenCode, and that it was used.
  const same = (a, b) => { const [x, y] = [a, b].map((k) => Buffer.from(String(k || ""))); return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y); };
  function opens(key) {
    if (!server || !same(key, server.key)) return false;
    usedAt = Date.now();
    return true;
  }
  // The key its commands get the GitHub sign-in with (code-github.js), and nothing else.
  const borrows = (key) => !!server && same(key, server.lent);
  return {
    open, forget, download, remove, stop, opens, borrows, here, setAsking, looking, reply, leavePlan,
    // For a phone (code-phone.js). Its asking keeps OpenCode awake, but only a
    // job holds back an update to Closedhand.
    phonesFile: () => at("phones.json"),
    now: () => server && { port: server.port, password: server.password },
    whenUp: (tell) => { onUp = tell; },
    async reach(allowed = async () => {}) {
      if (!ready()) throw said("Closedhand Code isn’t set up on your Mac any more.");
      if (!server) await allowed();
      const s = await running();
      askedAt = Date.now();
      return { port: s.port, password: s.password };
    },
    // An update to Closedhand waits while a job is being worked on.
    working: () => !!server && Date.now() - usedAt < WORKING_MS,
    state: () => ({ ready: ready(), neverAsks: neverAsks(), up: server ? server.up : null, getting: getting ? Math.min(99, Math.floor(100 * had / release.bytes)) : null, failed, size: Math.round(release.bytes / 1e6),
      folders: folders().map((f) => ({ path: f, name: path.basename(f), where: whereabouts(f) })) }),
  };
}

module.exports = { OPENCODE, policiesFor, theirSkills, configFor, noteFor, shellScript, createClosedhandCode };

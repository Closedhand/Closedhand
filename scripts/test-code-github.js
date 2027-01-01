// Closedhand Code uses the person's GitHub connection where the Mac has no
// GitHub sign-in of its own (webapp/code-github.js), with real git and sh.
// Nothing here reaches GitHub.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const github = require("../webapp/code-github");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const run = (cmd, args, o = {}) => new Promise((ok, no) => { const c = execFile(cmd, args, { encoding: "utf8", timeout: 20000, ...o }, (e, out, err) => (e ? no(Object.assign(e, { out, err })) : ok({ out, err }))); c.stdin.end(o.input || ""); });

// A home with a git of its own settings, and Closedhand's answer.
async function setUp(t, { token = "gho_invented1" } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ch-gh-"))), home = path.join(root, "home"), kept = path.join(root, "kept");
  fs.mkdirSync(home);
  const now = { token, asked: 0 }, routes = [];
  github.mount({ all: (where, h) => { assert.equal(where, github.WHERE); routes.push(h); } }, { opens: (k) => k === "ch-key", signIn: async () => { now.asked++; if (now.broken) throw new Error("resting"); return now.token; } });
  const server = http.createServer((q, r) => {
    const res = { set: (k, v) => (r.setHeader(k, v), res), status: (c) => ((r.statusCode = c), res), type: () => res, send: (b) => r.end(b), end: () => r.end() };
    routes[0]({ method: q.method, headers: q.headers }, res);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => { server.close(); server.closeAllConnections(); fs.rmSync(root, { recursive: true, force: true }); });
  // A helper that keeps what git hands it, as a Mac's keychain does.
  const keeps = path.join(root, "keeps");
  fs.writeFileSync(keeps, `#!/bin/sh\n[ "$1" = store ] && cat >> '${kept}'\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, ".gitconfig"), `[credential]\n\thelper = ${keeps}\n`);
  const base = { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" }, url = `http://127.0.0.1:${server.address().port}${github.WHERE}`;
  const dir = path.join(root, "Application Support", "bin");
  return { root, home, kept, now, base, url, dir, env: { ...base, ...github.lend({ dir, url, key: "ch-key", env: base }) } };
}
const fill = (env, host = "github.com") => run("git", ["credential", "fill"], { env, input: `protocol=https\nhost=${host}\n\n` });

test("git is given the connection's sign-in for github.com alone, and nothing of the person's keeps it", async (t) => {
  const c = await setUp(t);
  const { out } = await fill(c.env);
  assert.match(out, /^username=x-access-token$/m); assert.match(out, /^password=gho_invented1$/m);
  await run("git", ["credential", "approve"], { env: c.env, input: out + "\n" });
  assert.equal(fs.existsSync(c.kept), false, "their keychain is not handed it");
  c.now.token = "gho_invented2";
  assert.match((await fill(c.env)).out, /^password=gho_invented2$/m, "asked for at each use, so a renewed one counts");
  const asked = c.now.asked;
  await assert.rejects(fill(c.env, "github.com.kestrel.example"));
  await assert.rejects(fill(c.env, "gitlab.com"));
  assert.equal(c.now.asked, asked, "no other address is given it, or even asks");
});

test("with GitHub not connected it says how, and a sign-in made on the Mac since is used", async (t) => {
  const c = await setUp(t, { token: null });
  await assert.rejects(fill(c.env), (e) => e.err.includes(github.NOT_CONNECTED));
  await assert.rejects(run("github-api", ["GET", "/user"], { env: c.env }), (e) => e.err.trim() === github.NOT_CONNECTED);
  c.now.broken = true;
  const warn = console.warn; console.warn = () => {};
  try { await assert.rejects(fill(c.env)); } finally { console.warn = warn; }
  fs.writeFileSync(path.join(c.home, ".gitconfig"), `[credential "https://github.com"]\n\thelper = "!f() { echo username=me; echo password=mine; }; f"\n`);
  assert.match((await fill(c.env)).out, /^password=mine$/m);
});

test("a Mac where git signs in already is left alone, and only a clear no counts as none", async (t) => {
  const c = await setUp(t), ask = (env) => github.signedInHere((cmd, args, o) => run(cmd, args, o), env, c.home);
  assert.equal(await ask(c.base), false);
  fs.writeFileSync(path.join(c.home, ".gitconfig"), `[credential "https://github.com"]\n\thelper = "!f() { echo username=me; echo password=mine; }; f"\n`);
  assert.equal(await ask(c.base), true);
  assert.equal(await github.signedInHere(async () => { throw Object.assign(new Error("slow"), { killed: true, code: null }); }, {}, "/"), true);
});

test("their own git settings passed the same way are kept beside it", async (t) => {
  const c = await setUp(t), env = { ...c.base, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Robin" };
  const all = { ...env, ...github.lend({ dir: c.dir, url: c.url, key: "ch-key", env }) };
  assert.equal((await run("git", ["config", "user.name"], { env: all })).out.trim(), "Robin");
  assert.match((await fill(all)).out, /gho_invented1/);
});

test("github-api goes to GitHub's API and nowhere else, and never shows the sign-in", async (t) => {
  const c = await setUp(t), script = path.join(c.dir, "github-api"), got = path.join(c.root, "got");
  // curl written down instead of run, but for asking Closedhand.
  const stand = path.join(c.root, "curl");
  fs.writeFileSync(stand, `#!/bin/sh\nfor a; do last=$a; done\ncase "$last" in http://127.0.0.1*) exec curl "$@" ;; esac\nprintf '%s\\n' "$@" > '${got}'; cat > '${got}.in'\n`, { mode: 0o755 });
  fs.writeFileSync(script, fs.readFileSync(script, "utf8").replaceAll("/usr/bin/curl", `'${stand}'`), { mode: 0o755 });
  const call = (...a) => run("github-api", a, { env: c.env });
  await call("POST", "/user/repos", '{"name":"garden","private":true}');
  const args = fs.readFileSync(got, "utf8").split("\n").filter(Boolean);
  assert.equal(args.at(-1), "https://api.github.com/user/repos");
  assert.equal(args[args.indexOf("--data-raw") + 1], '{"name":"garden","private":true}');
  assert.ok(!args.join(" ").includes("gho_"), "not where a list of running programs shows it");
  assert.equal(fs.readFileSync(got + ".in", "utf8"), 'header = "Authorization: Bearer gho_invented1"\n');
  await call("GET", "/user", "left out"); assert.doesNotMatch(fs.readFileSync(got, "utf8"), /left out/, "a read sends nothing");
  for (const bad of [["GET", "https://kestrel.example/"], ["GET", ".kestrel.example/"], ["-o", "/x"], []]) await assert.rejects(call(...bad), (e) => e.code === 2, bad.join(" "));
});

test("its key opens this alone, and the sign-in is written nowhere", async (t) => {
  const c = await setUp(t);
  for (const [key, method, code] of [["wrong", "GET", 401], ["", "GET", 401], ["ch-key", "POST", 405], ["ch-key", "GET", 200]]) assert.equal((await fetch(c.url, { method, headers: { authorization: "Bearer " + key } })).status, code, key + method);
  for (const f of ["github-api", "github-sign-in"]) { const text = fs.readFileSync(path.join(c.dir, f), "utf8"); assert.doesNotMatch(text, /gho_|ch-key/, f); assert.equal(fs.statSync(path.join(c.dir, f)).mode & 0o777, 0o700); }
  c.now.token = "odd\nheader: x";
  assert.equal((await fetch(c.url, { headers: { authorization: "Bearer ch-key" } })).status, 404, "nothing but a plain token is passed on");
});

test("the bot gives it only to the dashboard, from the person's GitHub connection", async () => {
  let handler; const asked = [];
  require("../lib/code-github-route").register({ post: (where, h) => { assert.equal(where, "/internal/code-github"); handler = h; } }, { verifyToken: (x) => (x === "good" ? "u1" : null), signIn: async (...a) => { asked.push(a); return "gho_x"; } });
  const send = async (token) => { const res = { code: 200, set: () => res, status: (c) => ((res.code = c), res), json: (b) => ((res.body = b), res) }; await handler({ get: () => token }, res); return res; };
  assert.equal((await send("bad")).code, 401); assert.deepEqual(asked, []);
  assert.deepEqual((await send("good")).body, { token: "gho_x" }); assert.deepEqual(asked, [["u1", "github"]]);
  assert.match(read("index.js"), /require\("\.\/lib\/code-github-route"\)\.register\(ctx\.expressApp\);/);
  assert.match(read("webapp/server.js"), /require\("\.\/code-github"\)\.mount\(app, \{ opens: closedhandCode\.borrows,/);
});

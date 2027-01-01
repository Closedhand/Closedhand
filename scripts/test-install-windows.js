// The way in for a Windows PC (install.ps1): what the page shows there, that
// the script fetches everything the compose file needs, and the script itself
// run in PowerShell with a stand-in for Docker. CI runs it on Windows, in the
// Windows PowerShell every PC has and in the newer one (checks.yml, windows).
// What this can't show is Docker Desktop itself starting the containers.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn, spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const script = read("install.ps1");

test("the script is safe to paste: plain ASCII, and it never closes the window", () => {
  assert.doesNotMatch(script, /[^\x00-\x7F]/, "Windows PowerShell misreads anything else");
  assert.doesNotMatch(script.replace(/^\s*#.*$/gm, ""), /\bexit\b/i, "exit through iex closes the person's window");
});

test("it fetches every file, and makes every secret, that the compose file mounts", () => {
  const compose = read("docker-compose.yml");
  const files = [...compose.matchAll(/^\s+- \.\/([^:\s]+):/gm)].map((m) => m[1]);
  assert.ok(files.length, "the schema at least");
  for (const f of [...files, "docker-compose.yml", ".env.example"]) {
    assert.ok(script.includes(`'${f}'`), f + " is fetched");
    assert.ok(fs.existsSync(path.join(ROOT, f)), f + " is in the repository");
  }
  const secrets = [...compose.matchAll(/file: \.\/secrets\/(\w+)/g)].map((m) => m[1]);
  assert.ok(secrets.length >= 5);
  for (const s of secrets) assert.ok(script.includes(`'${s}'`), s + " is made");
});

test("each kind of computer is shown what it can run", () => {
  const home = read("closedhand-com/views/home.html");
  const marks = home.match(/if \(\/Macintosh\/[\s\S]*?classList\.add\('windows'\);/)[0];
  const classFor = (ua) => { const on = []; new Function("navigator", "document", marks)({ userAgent: ua }, { documentElement: { classList: { add: (c) => on.push(c) } } }); return on.join(); };
  assert.equal(classFor("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0 OPR/127.0"), "windows");
  assert.equal(classFor("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), "mac");
  assert.equal(classFor("Mozilla/5.0 (X11; Linux x86_64)"), "");
  const pick = home.match(/\(function \(ways, is\) \{[\s\S]*?\}\)(?=\(document\.getElementById\('ways'\))/)[0];
  const first = (cls) => { const ways = { dataset: { line: "server" } }; new Function("ways", "is", `(${pick})(ways, is)`)(ways, { contains: (c) => c === cls }); return `${ways.dataset.way} ${ways.dataset.line}`; };
  assert.deepEqual(["mac", "windows", ""].map(first), ["mac server", "windows pc", "docker server"], "its own way is the one in view");
  for (const w of ["mac", "windows", "docker"]) assert.match(home, new RegExp(`<button type="button" data-pick="${w}"`), w + " can be picked on any computer");
  const pc = home.slice(home.indexOf('id="wayWindows"'), home.indexOf('id="wayDocker"')), docker = home.slice(home.indexOf('id="wayDocker"'), home.indexOf('class="hero-footer"'));
  assert.match(pc, /href="\/download\/windows"[\s\S]*Download free for Windows/, "a PC gets the app first");
  assert.match(docker, /<code data-line="pc">irm https:\/\/closedhand\.com\/install\.ps1 \| iex<\/code>/, "and Docker's line for PowerShell");
  assert.match(docker, /<code data-line="server">curl -fsSL https:\/\/closedhand\.com\/install \| sh<\/code>/, "with the one for a server");
  assert.ok(read("README.md").includes("irm https://closedhand.com/install.ps1 | iex"));
});

const shells = (process.platform === "win32" ? ["powershell", "pwsh"] : ["pwsh"])
  .filter((s) => spawnSync(s, ["-NoProfile", "-Command", "1"], { timeout: 60000 }).status === 0);
if (process.env.CLOSEDHAND_WINDOWS_CI) test("both PowerShells are here to test with", () => assert.deepEqual(shells, ["powershell", "pwsh"]));

for (const shell of shells) {
  test(`run in ${shell}: installs, then updates and keeps everything`, { timeout: 280000 }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "closedhand windows "));
    const bin = path.join(tmp, "bin"), dir = path.join(tmp, "my closedhand"), log = path.join(tmp, "docker.log");
    fs.mkdirSync(bin);
    // Docker, as far as the script asks: it writes progress to stderr, as the real one does.
    fs.writeFileSync(path.join(bin, "docker.js"), `
      const a = process.argv.slice(2).join(" ");
      require("fs").appendFileSync(process.env.FAKE_LOG, a + "\\n");
      if (process.env.FAKE_DOWN && a.startsWith("info")) { console.error("cannot connect"); process.exit(1); }
      const fs = require("fs"), store = process.env.APPDATA + "/Docker/settings-store.json", up = fs.readFileSync(process.env.FAKE_LOG, "utf8").includes("desktop start");
      if (a.includes("MemTotal")) console.log(process.env.FAKE_SHORT ? (up ? JSON.parse(fs.readFileSync(store, "utf8")).MemoryMiB * 1e6 : 2049000000) + (a.includes("Kernel") ? " 6.10.14-linuxkit" : "") : "8000000000 6.10.14-linuxkit");
      else if (a.startsWith("info")) console.log(process.env.FAKE_OS || "linux");
      else if (a === "desktop version") console.log("v0.2.0");
      else if (a === "compose version") console.log("Docker Compose version v2.40.0");
      else console.error("progress for " + a);`);
    fs.writeFileSync(path.join(bin, "docker.cmd"), '@node "%~dp0docker.js" %*\r\n');
    fs.writeFileSync(path.join(bin, "docker"), '#!/bin/sh\nexec node "$(dirname "$0")/docker.js" "$@"\n', { mode: 0o755 });
    // The files, the script and Closedhand's own health, from one stand-in server.
    const server = http.createServer((req, res) => {
      if (req.url === "/health") return res.end("{}");
      const f = path.join(ROOT, req.url.slice(1));
      if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
      // Port 3000 in the settings becomes this server's.
      const text = fs.readFileSync(f, "utf8").replace(/^WEBAPP_PORT=3000$/m, "WEBAPP_PORT=" + server.address().port);
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end(text);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = "http://127.0.0.1:" + server.address().port;
    const run = (extra = {}) => new Promise((resolve) => {
      const p = spawn(shell, ["-NoProfile", "-Command", `irm ${base}/install.ps1 | iex; 'window still open'`], { env: {
        ...process.env, PATH: bin + path.delimiter + process.env.PATH, FAKE_LOG: log,
        CLOSEDHAND_FILES: base, CLOSEDHAND_DIR: dir, CLOSEDHAND_NO_OPEN: "1", ...extra },
        // Nothing to type: left open, PowerShell waits on it for ever.
        stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      const stuck = setTimeout(() => { out += "\n[still going after 60 s, stopped]"; p.kill(); server.closeAllConnections(); resolve(out); }, 60000); p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
      p.on("close", () => { clearTimeout(stuck); resolve(out); });
    });
    try {
      const down = await run({ FAKE_DOWN: "1" });
      assert.match(down, /Docker Desktop is not running/, down);
      assert.match(down, /window still open/, down);
      assert.match(await run({ FAKE_OS: "windows" }), /Switch to Linux containers/);
      assert.ok(!fs.existsSync(dir), "nothing written until Docker is ready");

      // Docker short of memory: raised in its own settings, which stay otherwise.
      const appdata = path.join(tmp, "appdata"), store = path.join(appdata, "Docker", "settings-store.json");
      fs.mkdirSync(path.dirname(store), { recursive: true });
      fs.writeFileSync(store, '{\n  "AutoStart": true,\n  "MemoryMiB": 2048\n}');
      const short = { FAKE_SHORT: "1", APPDATA: appdata };
      if (process.platform === "win32") {
        const elsewhere = { ...short, CLOSEDHAND_DIR: path.join(tmp, "short") };
        const no = await run({ ...elsewhere, CLOSEDHAND_DIR: path.join(tmp, "no"), CLOSEDHAND_MEMORY: "0" });
        assert.match(no, /Docker has 1\.9 GB of memory/, no);
        assert.match(no, /Setup is opening in your browser/, no);
        assert.equal(JSON.parse(fs.readFileSync(store, "utf8")).MemoryMiB, 2048);
        assert.doesNotMatch(fs.readFileSync(log, "utf8"), /desktop stop/);
        const raised = await run({ ...elsewhere, CLOSEDHAND_MEMORY: "1" });
        assert.match(raised, /Docker now has/, raised);
        assert.match(raised, /Setup is opening in your browser/, raised);
        const now = JSON.parse(fs.readFileSync(store, "utf8"));
        assert.ok(now.AutoStart === true && now.MemoryMiB >= 4096, JSON.stringify(now));
        assert.match(fs.readFileSync(log, "utf8"), /desktop stop[^\n]*\n(?:[^\n]*\n)*?desktop start/);
        fs.rmSync(log);
      }

      const out = await run();
      assert.match(out, /Setup is opening in your browser/, out);
      const calls = fs.readFileSync(log, "utf8");
      assert.match(calls, /^compose pull$/m);
      assert.match(calls, /^compose up -d$/m);
      const kept = {};
      for (const s of fs.readdirSync(path.join(dir, "secrets"))) kept[s] = fs.readFileSync(path.join(dir, "secrets", s), "utf8");
      assert.deepEqual(Object.keys(kept).sort(), ["cookie_secret", "postgres_password", "sandbox_token", "token_encryption_key", "ws_auth_secret"]);
      assert.match(kept.postgres_password, /^[0-9a-f]{48}$/);
      assert.equal(Buffer.from(kept.token_encryption_key, "base64").length, 32);
      assert.equal(new Set(Object.values(kept)).size, 5);
      for (const f of [".env", "docker-compose.yml", path.join("migrations", "000_baseline_schema.sql")]) {
        const bytes = fs.readFileSync(path.join(dir, f));
        assert.ok(!bytes.includes("\r\n") && bytes[0] !== 0xef, f + " is as Linux reads it");
      }
      assert.match(fs.readFileSync(path.join(dir, ".env"), "utf8"), /^CLOSEDHAND_ON_WINDOWS=1$/m);

      fs.appendFileSync(path.join(dir, ".env"), "MINE=kept\n");
      const again = await run();
      assert.match(again, /up to date/, again);
      const env = fs.readFileSync(path.join(dir, ".env"), "utf8");
      assert.match(env, /^MINE=kept$/m);
      assert.equal(env.match(/CLOSEDHAND_ON_WINDOWS/g).length, 1);
      for (const s of Object.keys(kept)) assert.equal(fs.readFileSync(path.join(dir, "secrets", s), "utf8"), kept[s], s + " is never made again");
    } finally {
      server.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

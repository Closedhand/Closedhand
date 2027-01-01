// The Windows app (windows/) can only be built and used on Windows
// (windows/test/run.ps1). This checks what it shares with the rest of
// Closedhand: node --test scripts/test-windows-app.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const compose = read("docker-compose.yml"), setup = read("windows/linux/setup.sh"), override = read("windows/linux/docker-compose.override.yml");

test("its Linux jobs parse", () => {
  for (const f of ["closedhand.sh", "engine.sh", "setup.sh"]) execFileSync("sh", ["-n", path.join(root, "windows/linux", f)]);
  execFileSync(process.execPath, ["-c", path.join(root, "windows/linux/sandbox-soon.js")]);
});

test("it makes every secret docker-compose.yml reads", () => {
  const wanted = new Set([...compose.matchAll(/file: \.\/secrets\/(\w+)/g)].map((m) => m[1]));
  assert.ok(wanted.size > 0);
  for (const s of wanted) assert.match(setup, new RegExp(`\\b${s}\\b`), `setup.sh makes ${s}`);
});

test("what it changes in docker-compose.yml is there to change", () => {
  for (const s of ["db", "bot", "webapp", "sandbox"]) assert.match(compose, new RegExp(`^  ${s}:`, "m"));
  for (const n of [...override.matchAll(/^      (\w+): \{ aliases/gm)].map((m) => m[1])) assert.match(compose.slice(compose.search(/^networks:/m)), new RegExp(`^  ${n}:`, "m"), `the ${n} network`);
});

// The jobs' script with a made-up docker, which prints what the real one does.
function update(printed) {
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "closedhand-update-"));
  try {
    fs.mkdirSync(path.join(dir, "bin"));
    const put = (f, s) => fs.writeFileSync(path.join(dir, f), s, { mode: 0o755 });
    put("version", "v1.0.0\n");
    put("bin/docker", `#!/bin/sh\ncase "$*" in *pull*) printf '${printed}'; sleep 3 ;; esac\n`);
    put("bin/curl", `#!/bin/sh\ncase "$*" in *releases/latest*) echo https://example.invalid/releases/tag/v1.0.0 ;; *) while [ $# -gt 1 ]; do [ "$1" = -o ] && : > "$2"; shift; done ;; esac\n`);
    put("bin/awk", "#!/bin/sh\necho 1\n");
    put("job.sh", read("windows/linux/closedhand.sh").replace("cd /closedhand\n", ""));
    return execFileSync("sh", ["job.sh", "update"], { cwd: dir, encoding: "utf8", env: { PATH: path.join(dir, "bin") + ":" + process.env.PATH } }).trim().split("\n");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
test("looking for an update says it is downloading only when there is something to download", () => {
  const none = update(" bot Pulling \\n bot Pulled \\n");
  assert.ok(!none.includes("downloading"), none.join(" | "));
  assert.equal(none.at(-1), "newest");
  const some = update(" bot Pulling \\n 3f1a2b Already exists \\n 9c8d7e Pulling fs layer \\n");
  assert.equal(some.filter((l) => l === "downloading").length, 1, some.join(" | "));
  assert.match(read("windows/src/Tray.cs"), /if \(line\.StartsWith\("at "\)\) return;/);
});

test("nothing people read there has an em dash or says Docker", () => {
  for (const f of fs.readdirSync(path.join(root, "windows/src"))) {
    const words = [...read("windows/src/" + f).replace(/^\s*\/\/.*$/gm, "").matchAll(/"([A-Z][^"]* [^"]*)"/g)].map((m) => m[1]);
    for (const w of words) assert.doesNotMatch(w, /\u2014|Docker|ClosedHand/, `${f}: ${w}`);
  }
});

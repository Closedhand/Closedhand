// The Windows download on closedhand.com (public/windows-app.js), and that every
// release carries the app it points at.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("on a PC, what is said once the download is pressed names the file and what Windows will ask", () => {
  const window = {}, kids = [];
  require("node:vm").runInNewContext(read("closedhand-com/public/windows-app.js"), { window, document: { createElement: () => ({}) } });
  window.closedhandWindows.tell({ replaceChildren: (...x) => kids.push(...x) });
  const said = kids.map((k) => k.textContent).join(" ");
  assert.match(said, /open Closedhand-Setup\.exe from your Downloads/);
  assert.match(said, /press More info, then Run anyway/);
});

test("every page that offers the download or a way to it loads it", () => {
  for (const f of ["home", "chat"]) assert.match(read(`closedhand-com/views/${f}.html`), /src="\/windows-app\.js" defer/, f);
});

test("no release goes out without the Windows app, under the name the site and the app ask for", () => {
  const wf = read(".github/workflows/build-desktop.yml");
  assert.match(wf, /needs: \[decide, workspace, windows\]\s+if: [^\n]*needs\.windows\.result == 'success'/);
  assert.match(wf, /ASSETS=\([^\n]* windows\/dist\/Closedhand-Setup\.exe\)/);
  assert.match(wf, /cache\/restore@[^\n]+\n\s+with:\n\s+path: windows\/dist\/Closedhand-Setup\.exe\n[^#]*?fail-on-cache-miss: true/);
  assert.doesNotMatch(wf, /':!windows'/, "a change to it is released like any other");
  for (const f of ["windows/src/Tray.cs", "closedhand-com/lib/insights.js"]) assert.match(read(f), /releases\/latest\/download\/Closedhand-Setup\.exe/, f);
});

// The release's own first step, run on a repository made here with a stand-in
// for GitHub. Windows trusts a file, so an unchanged app must stay one file.
test("a release carries the same Windows file as the one before unless the Windows app changed", () => {
  const { spawnSync, execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "same-"));
  const wf = read(".github/workflows/build-desktop.yml");
  const from = wf.indexOf("        run: |\n", wf.indexOf("- id: d\n")) + 15;
  const run = wf.slice(from, wf.indexOf("\n  workspace:\n", from)).split("\n").map((l) => l.slice(10)).join("\n");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX)$/.test(k)) delete env[k];
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: dir, env, encoding: "utf8" }).trim();
  const commit = (file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); git("add", file); git("commit", "-qm", file); return git("rev-parse", "HEAD"); };
  fs.mkdirSync(path.join(dir, "bin"));
  fs.writeFileSync(path.join(dir, "bin/gh"), '#!/bin/sh\ncase "$1" in run) echo "$PASSED";; *) echo "";; esac\n', { mode: 0o755 });
  const decide = (more = {}) => {
    const sha = git("rev-parse", "HEAD"), out = path.join(dir, "out");
    fs.writeFileSync(out, "");
    const r = spawnSync("bash", ["-c", run], { cwd: dir, encoding: "utf8", env: { ...env, PATH: path.join(dir, "bin") + ":" + env.PATH, PASSED: sha, GITHUB_SHA: sha, GITHUB_OUTPUT: out, GITHUB_REF_TYPE: "branch", ...more } });
    assert.equal(r.status, 0, r.stderr);
    return Object.fromEntries(fs.readFileSync(out, "utf8").trim().split("\n").map((l) => l.split("=")));
  };
  git("init", "-q");
  commit("windows/src/App.cs", "1"); commit("lib/a.js", "1"); git("tag", "v1.0.9");
  commit("lib/a.js", "2"); commit("windows/test/run.ps1", "2"); commit("windows/README.md", "2");
  let r = decide();
  assert.deepEqual([r.release, r.version, r.windows], ["true", "1.0.10", "v1.0.9"], "nothing in it changed: that file again");
  git("tag", "v1.0.10"); commit("lib/a.js", "3");
  assert.equal(decide().windows, "v1.0.10", "and again from the release after");
  commit("windows/src/App.cs", "2");
  assert.equal(decide().windows, "", "its code changed: a new one");
  git("tag", "v1.0.11");
  r = decide({ GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v1.0.11" });
  assert.deepEqual([r.version, r.windows], ["1.0.11", ""], "a tag pushed by hand is compared with the release before it, never itself");
  fs.rmSync(dir, { recursive: true, force: true });
  assert.match(wf, /if: needs\.decide\.outputs\.windows != ''\n\s+continue-on-error: true[^#]*gh release download "\$FROM" --pattern Closedhand-Setup\.exe --dir windows\/dist/);
  assert.match(wf, /if: steps\.same\.outcome != 'success'\n\s+shell: powershell/, "built when there is none to take");
});

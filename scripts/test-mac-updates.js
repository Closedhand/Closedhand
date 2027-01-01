// Closedhand for Mac keeps itself up to date with Sparkle: the newest
// release's feed, signed with the update key, installed once Closedhand is
// between replies. These hold the pieces together; a missing one leaves
// every Mac on the version it was installed with.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("the app knows where to look and which signature to trust", () => {
  const plist = read("desktop/Info.plist");
  assert.match(plist, /<key>SUFeedURL<\/key><string>https:\/\/github\.com\/Closedhand\/Closedhand\/releases\/latest\/download\/appcast\.xml<\/string>/);
  const key = (plist.match(/<key>SUPublicEDKey<\/key><string>([^<]*)<\/string>/) || [])[1] || "";
  assert.equal(Buffer.from(key, "base64").length, 32, "an Ed25519 public key, not a placeholder");
  assert.match(plist, /<key>SUEnableAutomaticChecks<\/key><true\/>/);
  assert.doesNotMatch(plist, /SUAutomaticallyUpdate/, "no silent download: every update shows in the menu (Updater.swift)");
  assert.match(plist, /<key>CFBundleVersion<\/key><string>__VERSION__<\/string>/, "each release's own version, which Sparkle compares");
});

test("an app someone builds themselves never takes our updates over their changes", () => {
  const { execFileSync } = require("node:child_process"), os = require("node:os");
  const build = read("desktop/build.sh");
  const step = build.slice(build.indexOf('if [ -z "${IDENTITY:-}" ] || [ "${GITHUB_REPOSITORY:-}"'));
  const run = step.slice(0, step.indexOf("\nfi\n") + 4);
  assert.ok(build.indexOf(run) > build.indexOf('> "$APP/Contents/Info.plist"') && build.indexOf(run) < build.indexOf("# --- sign"), "before the app is signed");
  const updater = read("desktop/Sources/ClosedHand/Updater.swift");
  assert.match(updater, /static let follows = Bundle\.main\.object\(forInfoDictionaryKey: "SUFeedURL"\) != nil/);
  assert.match(updater, /func start\(\) \{\n\s*guard Updater\.follows else \{ return \}/);
  assert.match(read("desktop/Sources/ClosedHand/MenuView.swift"), /if Updater\.follows \{ UpdateRow\(\) \}/, "and offers none");
  assert.match(read("desktop/Sources/ClosedHand/Supervisor.swift"), /"ClosedHandOwnBuild"\) as\? Bool == true \{ env\["CLOSEDHAND_OWN_BUILD"\] = "1" \}/);
  if (process.platform !== "darwin") return;
  const built = (env) => {
    const app = fs.mkdtempSync(path.join(os.tmpdir(), "own-build-"));
    fs.mkdirSync(path.join(app, "Contents"));
    const plist = path.join(app, "Contents/Info.plist");
    fs.writeFileSync(plist, read("desktop/Info.plist"));
    execFileSync("sh", ["-ec", run], { env: { PATH: process.env.PATH, APP: app, ...env } });
    const out = JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", plist], { encoding: "utf8" }));
    fs.rmSync(app, { recursive: true });
    return out;
  };
  const release = built({ IDENTITY: "x", GITHUB_REPOSITORY: "Closedhand/Closedhand" });
  assert.ok(release.SUFeedURL && release.SUPublicEDKey && !release.ClosedHandOwnBuild, "our own release follows them");
  for (const env of [{}, { IDENTITY: "x" }, { IDENTITY: "x", GITHUB_REPOSITORY: "someone/closedhand" }]) {
    const own = built(env);
    assert.ok(!own.SUFeedURL && !own.SUPublicEDKey && own.ClosedHandOwnBuild === true, JSON.stringify(env));
  }
});

test("Sparkle is built in, shipped inside the app and signed with it", () => {
  assert.match(read("desktop/Package.swift"), /\.package\(url: "https:\/\/github\.com\/sparkle-project\/Sparkle", exact: "2\.10\.0"\)/);
  assert.match(read("desktop/Package.swift"), /"-rpath", "-Xlinker", "@executable_path\/\.\.\/Frameworks"/);
  const build = read("desktop/build.sh");
  assert.match(build, /cp -R "\$\(dirname "\$BIN"\)\/Sparkle\.framework" "\$APP\/Contents\/Frameworks\/"/);
  const order = ["XPCServices/Installer.xpc", "XPCServices/Downloader.xpc", "$SPARKLE/Autoupdate", "$SPARKLE/Updater.app", 'Frameworks/Sparkle.framework"\n', 'ClosedHand.entitlements" "$APP"'].map((s) => build.indexOf(s));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), "inside out, the app last");
});

test("an update installs only between replies, without asking, clicked or daily alike", () => {
  const updater = read("desktop/Sources/ClosedHand/Updater.swift");
  // Sparkle's own window is replaced by the menu row, which answers yes.
  assert.match(updater, /SPUUpdater\(hostBundle: \.main, applicationBundle: \.main, userDriver: driver, delegate: nil\)/);
  assert.doesNotMatch(updater, /SPUStandardUpdaterController|willInstallUpdateOnQuit/);
  assert.match(updater, /u\.automaticallyChecksForUpdates = true/);
  assert.match(updater, /u\.automaticallyDownloadsUpdates = false/, "downloads go through the row, so it can show them");
  assert.match(updater, /if state\.stage == \.installing \{ whenFree \{ reply\(\.install\) \} \} else \{ reply\(\.install\) \}/);
  assert.match(updater, /func showReady\(toInstallAndRelaunch reply: @escaping \(SPUUserUpdateChoice\) -> Void\) \{\n\s*whenFree \{ reply\(\.install\) \}/, "never waits for a click");
  assert.match(updater, /Supervisor\.shared\.isIdle \{ idle in\n\s*guard idle, let self, self\.idleTimer != nil/);
  assert.match(updater, /show\(\.downloading\(version: version, done: min\(1, Double\(received\) \/ Double\(expected\)\)\)\)/);
  // The row: what each step says.
  const menu = read("desktop/Sources/ClosedHand/MenuView.swift");
  assert.match(menu, /UpdateRow\(\)/);
  for (const words of ['"Check for updates"', '"Checking for updates…"', '"Downloading \\(v)"', '"\\(v) installs when Closedhand is free"', '"Up to date"', `"Couldn't update. Try again"`]) assert.ok(menu.includes(words), words);
  assert.match(read("desktop/Sources/ClosedHand/ClosedHandApp.swift"), /Updater\.shared\.start\(\)/);
  assert.match(read("desktop/Sources/ClosedHand/Supervisor.swift"), /let busy = \(health\?\["busy"\] as\? Bool\) \?\? false/);
  assert.match(read("index.js"), /const busy = Object\.values\(ctx\.currentAsk \|\| \{\}\)\.some\(Boolean\) \|\| Object\.values\(ctx\.pendingIncoming \|\| \{\}\)\.some\(\(n\) => n > 0\);\n\s*res\.json\(\{ status: "ok", platform: "closedhand-bot", uptime: process\.uptime\(\), busy \}\);/);
});

test("each release carries its signed feed and the small differences from the last three", () => {
  const wf = read(".github/workflows/build-desktop.yml");
  assert.match(wf, /HAS_SPARKLE: \$\{\{ secrets\.SPARKLE_PRIVATE_KEY != '' \}\}/);
  assert.match(wf, /echo "c2bf58aa8387266ac179357b1415d6f2635f044da8be41042af32425dae6da0c  \$RUNNER_TEMP\/sparkle\.tar\.xz" \| shasum -a 256 -c -/, "the tools are the ones checked");
  assert.match(wf, /printf '%s' "\$SPARKLE_PRIVATE_KEY" \| "\$RUNNER_TEMP\/sparkle\/bin\/generate_appcast" --ed-key-file -/, "the private key never touches the disk");
  assert.match(wf, /--maximum-versions 1 --maximum-deltas 3/);
  assert.match(wf, /done \| head -3\) \|\| true/, "the three releases numbered just below this one");
  assert.match(wf, /for t in \$EARLIER; do gh release download "\$t" --pattern 'Closedhand-\*-arm64\.dmg' --dir "\$U"/, "each one's app, to make a difference from");
  assert.match(wf, /ASSETS\+=\("\$RUNNER_TEMP\/updates\/appcast\.xml"\)/);
  assert.match(wf, /gh release create "\$TAG" "\$\{ASSETS\[@\]\}"[^\n]*--latest/, "on the latest release, where SUFeedURL points");
});

test("a release whose feed does not verify with the app's key is not published", () => {
  const crypto = require("node:crypto");
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feed-"));
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const other = crypto.generateKeyPairSync("ed25519").privateKey;
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  fs.writeFileSync(path.join(dir, "Info.plist"), `<key>SUPublicEDKey</key><string>${pub}</string>`);
  fs.writeFileSync(path.join(dir, "Closedhand-9.9.9-arm64.dmg"), "the app");
  fs.writeFileSync(path.join(dir, "Closedhand9.9.9-9.9.8.delta"), "the difference");
  const sig = (key, f) => crypto.sign(null, fs.readFileSync(path.join(dir, f)), key).toString("base64");
  const feed = (k1, k2) => `<rss><channel><item><enclosure url="https://example.test/v9.9.9/Closedhand-9.9.9-arm64.dmg" sparkle:edSignature="${sig(k1, "Closedhand-9.9.9-arm64.dmg")}"/><sparkle:deltas><enclosure url="https://example.test/v9.9.9/Closedhand9.9.9-9.9.8.delta" sparkle:edSignature="${sig(k2, "Closedhand9.9.9-9.9.8.delta")}"/></sparkle:deltas></item></channel></rss>`;
  const { verifyFeed } = require("./verify-update-feed");
  fs.writeFileSync(path.join(dir, "good.xml"), feed(privateKey, privateKey));
  assert.deepEqual(verifyFeed(path.join(dir, "good.xml"), dir, path.join(dir, "Info.plist")).map((r) => r.ok), [true, true], "the app and its difference file");
  fs.writeFileSync(path.join(dir, "bad.xml"), feed(privateKey, other));
  assert.deepEqual(verifyFeed(path.join(dir, "bad.xml"), dir, path.join(dir, "Info.plist")).map((r) => r.ok), [true, false], "one file signed with another key is caught");
  fs.rmSync(dir, { recursive: true, force: true });
  const wf = read(".github/workflows/build-desktop.yml");
  const made = wf.indexOf('cat "$U/appcast.xml"'), checked = wf.indexOf('node scripts/verify-update-feed.js "$U/appcast.xml" "$U" desktop/Info.plist'), released = wf.indexOf("- name: Release");
  assert.ok(made > 0 && checked > made && released > checked, "checked after it is made and before the release");
});

// Three versions on GitHub at a time: once a release is out, it and the two
// before it stay, for the next release's small updates; older ones go with
// their tags. The sandbox computers those apps name stay, their tags moved
// onto the same commit; older ones go. Older deploy records and runs, which name earlier commits, go too.
test("each release leaves itself and the two before it, and the sandbox computer's files at the same commit", () => {
  const wf = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", ".github/workflows/build-desktop.yml"), "utf8");
  const step = wf.slice(wf.indexOf("- name: Keep the last three releases"));
  assert.match(step, /--json tagName,createdAt --jq 'sort_by\(\.createdAt\) \| reverse \| \.\[\]\.tagName' \| grep '\^v' \| grep -vx "\$TAG" \| tail -n \+3\); do gh release delete "\$t" --cleanup-tag --yes; done/, "v releases older than the newest three go by name, never a workspace one");
  assert.match(step, /deployments\?per_page=100" --jq '\.\[1:\]\[\]\.id'/);
  assert.match(step, /LATER=\$\(gh api "repos\/\$GITHUB_REPOSITORY\/compare\/\$SHA\.\.\.main" --jq '\[\.commits\[\]\.sha\] \| join\(" "\)'\)/, "the commits made after this release");
  assert.match(step, /select\(\.head_sha != \\"\$SHA\\" and \.id != \$GITHUB_RUN_ID and \.status == \\"completed\\" and \(\.head_sha as \\\$h \| \\"\$LATER\\" \| contains\(\\\$h\) \| not\)\)/, "their runs stay: a newer commit's passing Checks, deleted, left the next release with nothing to ship");
  assert.match(wf, /permissions:\n  contents: write\n[^\n]*\n  deployments: write\n  actions: write\n/);
  assert.doesNotMatch(wf, /\[Every change\]/, "no link to a release that is gone");
});

// The clean-up itself, run with a stand-in for GitHub.
test("the clean-up keeps every sandbox computer a kept app downloads, and does nothing unless this release is out", () => {
  const { spawnSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "keep-"));
  const wf = read(".github/workflows/build-desktop.yml");
  const run = wf.slice(wf.indexOf("        run: |\n", wf.indexOf("- name: Keep the last three releases")) + 15).split("\n").map((l) => l.slice(10)).join("\n");
  // Only what clears releases: the rest clears deploy records and runs.
  const script = run.slice(0, run.indexOf("for id in $(gh api"));
  assert.match(script, /gh release delete/);
  fs.writeFileSync(path.join(dir, "gh"), `#!/bin/bash
echo "$*" >> "${dir}/asked"
case "$1 $2" in
  "release list") if [ "$7" = --jq ]; then jq -r "$8" "${dir}/list"; else cat "${dir}/list"; fi ;;
  "release delete") jq --arg t "$3" 'map(select(.tagName != $t))' "${dir}/list" > "${dir}/left"; mv "${dir}/left" "${dir}/list" ;;
  "api repos/x/y/releases/latest") cat "${dir}/latest" ;;
esac
`, { mode: 0o755 });
  const clear = (list, latest, version) => {
    fs.writeFileSync(path.join(dir, "list"), JSON.stringify(list.map(([tagName, at]) => ({ tagName, publishedAt: `2030-01-${at}:00Z`, createdAt: `2030-01-${at}:00Z` }))));
    fs.writeFileSync(path.join(dir, "latest"), latest + "\n"); fs.writeFileSync(path.join(dir, "asked"), "");
    const out = spawnSync("bash", ["-e", "-c", script], { encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: "x/y", VERSION: version, SHA: "abc" } });
    const asked = fs.readFileSync(path.join(dir, "asked"), "utf8");
    return { code: out.status, err: out.stderr, gone: [...asked.matchAll(/^release delete (\S+)/gm)].map((m) => m[1]), moved: [...asked.matchAll(/refs\/tags\/(\S+)/g)].map((m) => m[1]) };
  };
  // Two sandbox computers from releases that failed came after the one 1.0.2 downloads.
  const list = [["v1.0.3", "05T10:00"], ["workspace-e", "05T09:00"], ["workspace-d", "04T09:00"], ["v1.0.2", "03T10:00"], ["workspace-c", "03T09:00"], ["v1.0.1", "02T10:00"], ["workspace-b", "02T09:00"], ["v1.0.0", "01T10:00"], ["workspace-a", "01T09:00"]];
  let done = clear(list, "v1.0.3", "1.0.3");
  assert.equal(done.code, 0, done.err);
  assert.deepEqual(done.gone, ["v1.0.0", "workspace-a"]);
  assert.deepEqual(done.moved, ["workspace-e", "workspace-d", "workspace-c", "workspace-b"]);
  done = clear(list.slice(1), "v1.0.2", "1.0.3");
  assert.equal(done.code, 1);
  assert.deepEqual([done.gone, done.moved], [[], []], "a release that did not come out clears nothing");
  fs.rmSync(dir, { recursive: true, force: true });
  assert.match(wf, /\nconcurrency:\n  group: mac-release\n  cancel-in-progress: false\n/, "and two releases never run together");
  assert.match(wf, /HAS=\$\(gh release view "\$TAG" --json targetCommitish --jq \.targetCommitish\)\n\s+\[ "\$HAS" = "\$SHA" \] \|\| \{ [^\n]+ exit 1; \}\n\s+gh release upload/, "nor adds to another commit's");
});

test("a released app is not kept again as a build artifact", () => {
  const wf = read(".github/workflows/build-desktop.yml");
  const at = wf.indexOf("actions/upload-artifact@");
  assert.ok(at > 0);
  const step = wf.slice(at, wf.indexOf("\n      - ", at));
  assert.match(step, /if: \$\{\{ env\.IDENTITY == '' \}\}/, "only a build that is not released, whose app has nowhere else to go");
  assert.match(step, /retention-days: 7/);
  assert.match(wf, /- name: Release\n        if: \$\{\{ env\.IDENTITY != '' \}\}/, "the same test decides the release");
});

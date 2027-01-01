// What goes into a release, and what reaches the computers running
// Closedhand, is fixed and checked, and passes Checks first: actions by
// commit, downloads by checksum, packages by hash, images by digest. And the
// Mac app hands its services nothing from where it was launched.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const workflows = fs.readdirSync(path.join(root, ".github/workflows")).filter((f) => f.endsWith(".yml"));

test("every action runs at one commit, and no checkout leaves its token behind", () => {
  for (const f of workflows) {
    const text = read(".github/workflows/" + f);
    for (const [line] of text.matchAll(/uses: .*/g)) assert.match(line, /^uses: [\w.-]+\/[\w.-]+(?:\/[\w.-]+)*@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, `${f}: ${line}`);
    const checkouts = [...text.matchAll(/- uses: actions\/checkout@[^\n]*\n((?: {8}[^\n]*\n)*)/g)];
    assert.ok(checkouts.length > 0 || !text.includes("actions/checkout"), f);
    for (const [, block] of checkouts) assert.match(block, /persist-credentials: false/, f + ": no job pushes with git; releases go through gh");
  }
});

test("the daily release takes the newest push to main that passed Checks, never a fork's pull request", () => {
  assert.match(read(".github/workflows/build-desktop.yml"), /gh run list --workflow checks\.yml --branch main --event push /);
});

test("images every self-hosted Closedhand pulls are built only from a push that passed Checks", () => {
  for (const f of ["build-selfhost-images.yml", "build-sandbox.yml"]) {
    const text = read(".github/workflows/" + f);
    assert.match(text, /\non:\n  workflow_run:\n    workflows: \[Checks\]\n    types: \[completed\]\n    branches: \[main\]\n(?:  #[^\n]*\n)*  workflow_dispatch:\n/, f);
    assert.doesNotMatch(text, /\n  push:/, f + ": never on a push by itself");
    assert.ok(text.includes("if: github.event_name == 'workflow_dispatch' || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push' && github.event.workflow_run.head_repository.full_name == github.repository)"), f);
    assert.match(text, /SHA: \$\{\{ github\.event\.workflow_run\.head_sha \|\| github\.sha \}\}/, f + ": the commit that passed");
    assert.equal((text.match(/\bgithub\.sha\b/g) || []).length, 1, f + ": built and tagged as that commit (env.SHA), not main's newest");
    assert.match(text, /docker manifest inspect "ghcr\.io\/\$OWNER\/closedhand-[a-z]+:src-\$SRC"/, f + ": the same content is not built again");
  }
});

test("the Mac app's downloads are checked: Node and Postgres by SHA-256, pgvector by commit, dmgbuild by hash", () => {
  const build = read("desktop/build.sh");
  assert.match(build, /v22\.23\.2-arm64\) NODE_SHA=61130f394c1630d211dd50aecc4353d379480f36d3ac913cd85dbba1aed585c6 ;;/, "nodejs.org's SHASUMS256.txt");
  assert.match(build, /printf '%s  %s\\n' "\$NODE_SHA" "\$CACHE\/node\.tgz" \| shasum -a 256 -c -/);
  assert.match(build, /printf '%s  %s\\n' "\$LLAMA_SHA" "\$CACHE\/llama\.tgz" \| shasum -a 256 -c -/);
  const pg = read("desktop/pg.sh");
  assert.match(pg, /PG_SHA256=c1575341fa7bd40f5274ea465b34390f4dc64cdd0770af327005caaeb9f6b7ed/, "postgresql.org's .sha256 beside the tarball");
  assert.match(pg, /printf '%s  %s\\n' "\$PG_SHA256" "postgresql-\$PG_VERSION\.tar\.bz2" \| shasum -a 256 -c -/);
  assert.match(pg, /PGVECTOR_TAG=v0\.8\.7\nPGVECTOR_COMMIT=f37c13f68b57d2c3472b2214fbcff699d6d34876/);
  assert.match(pg, /clone -q --depth 1 --branch "\$PGVECTOR_TAG" https:\/\/github\.com\/pgvector\/pgvector\.git\n\[ "\$\(git -C pgvector rev-parse HEAD\)" = "\$PGVECTOR_COMMIT" \]/);
  const dmg = read("desktop/dmg.sh");
  assert.match(dmg, /pip" install --quiet --require-hashes --only-binary :all: --no-deps -r "\$REQS"/);
  const reqs = read("desktop/dmg/requirements.txt");
  const pins = reqs.match(/^[a-z][\w-]*==[\d.]+ \\$/gm);
  assert.deepEqual(pins.map((p) => p.split("==")[0]).sort(), ["dmgbuild", "ds-store", "mac-alias"]);
  for (const block of reqs.split(/\n(?=[a-z])/).filter((b) => /^[a-z]/.test(b))) assert.match(block, /--hash=sha256:[0-9a-f]{64}/, block.split("\n")[0]);
});

test("a build from this folder carries only what git tracks or could add, never notes, settings or data", () => {
  const build = read("desktop/build.sh");
  assert.match(build, /git -C "\$ROOT" ls-files -z --cached --others --exclude-standard/);
  assert.doesNotMatch(build, /rsync -a/);
});

test("the images are built from fixed inputs, and a build from source bakes in no secret", () => {
  for (const f of ["Dockerfile", "webapp/Dockerfile"]) {
    assert.match(read(f), /COPY --from=ghcr\.io\/astral-sh\/uv:\d+\.\d+\.\d+@sha256:[0-9a-f]{64} \/uv \/uvx \/usr\/local\/bin\//, f);
    assert.doesNotMatch(read(f), /:latest/, f);
  }
  const sandbox = read("sandbox-image/Dockerfile");
  for (const [line] of sandbox.matchAll(/^FROM .*/gm)) assert.match(line, /@sha256:[0-9a-f]{64}( AS \w+)?$/, line);
  assert.doesNotMatch(sandbox, /\| *(ba)?sh\b|nodesource/, "no script piped to a shell");
  assert.match(sandbox, /pip install --no-cache-dir --require-hashes --only-binary :all: -r \/tmp\/requirements\.txt/);
  assert.match(sandbox, /COPY agent\/package\.json agent\/package-lock\.json \.\/\nRUN npm ci --omit=dev/);
  const lock = JSON.parse(read("sandbox-image/agent/package-lock.json"));
  assert.equal(lock.packages["node_modules/ws"].version.split(".").map(Number)[1] >= 23, true, "ws with the ping-flood fix (GHSA-37g9-w4hg-h9qr)");
  const reqs = read("sandbox-image/requirements.txt");
  for (const block of reqs.split(/\n(?=[a-z])/).filter((b) => /^[a-z]/.test(b))) assert.match(block, /^[a-z][\w.-]*==[^\s]+ \\\n\s+--hash=sha256:[0-9a-f]{64}/, block.split("\n")[0]);
  for (const name of read("sandbox-image/requirements.in").trim().split("\n")) assert.match(reqs, new RegExp("^" + name + "==", "m"), name);
  const ignore = read(".dockerignore");
  for (const line of ["secrets", ".env", ".env.*", "update.log", "**/__pycache__", "data", "config.json"]) {
    assert.match(ignore, new RegExp("^" + line.replace(/[.*]/g, (c) => "\\" + c) + "$", "m"), line);
  }
});

test("every lockfile has ws with the ping-flood fix, and the bot checks the web chat's ticket before the connection opens", () => {
  for (const f of ["package-lock.json", "webapp/package-lock.json", "sandbox-image/agent/package-lock.json"]) {
    const lock = JSON.parse(read(f));
    for (const [where, pkg] of Object.entries(lock.packages || {})) {
      if (!where.endsWith("node_modules/ws")) continue;
      const [major, minor] = pkg.version.split(".").map(Number);
      assert.ok(major > 8 || (major === 8 && minor >= 23), `${f} ${where} ${pkg.version}`);
    }
  }
  assert.match(read(".github/workflows/checks.yml"), /--no-fund ws@8\.23\.0\n/);
  const chat = read("lib/web-chat-ws.js");
  const upgrade = chat.slice(chat.indexOf('if (pathname === "/chat") {'), chat.indexOf("wss.handleUpgrade("));
  assert.match(upgrade, /if \(!userId\) \{\n\s+socket\.end\("HTTP\/1\.1 401 Unauthorized/);
});

test("the Mac app gives Node and Postgres only what it chooses, and honours no DYLD_ variable", () => {
  const sup = read("desktop/Sources/ClosedHand/Supervisor.swift");
  assert.match(sup, /static let inheritedEnvironment = \["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TZ"\]/);
  const uses = [...sup.matchAll(/ProcessInfo\.processInfo\.environment/g)].length;
  assert.equal(uses, 2, "the launch environment is read in launchEnvironment() and, in a debug build only, for CLOSEDHAND_RESOURCES");
  assert.match(sup, /#if DEBUG\n\s+if let dev = ProcessInfo\.processInfo\.environment\["CLOSEDHAND_RESOURCES"\]/);
  assert.match(sup, /private func environment\(\) -> \[String: String\] \{\n\s+var env = launchEnvironment\(\)/);
  assert.match(sup, /p\.arguments = args\n\s+var env = launchEnvironment\(\)/, "Postgres's tools too");
  for (const f of ["desktop/Runtime.entitlements", "desktop/ClosedHand.entitlements", "desktop/WorkspaceVM.entitlements", "bridge-app/Sources/ClosedHandBridge.entitlements"]) {
    assert.doesNotMatch(read(f), /allow-dyld-environment-variables/, f);
  }
  assert.doesNotMatch(read("desktop/ClosedHand.entitlements"), /disable-library-validation/, "the app loads only Sparkle, signed with its own certificate");
  assert.match(read("desktop/build.sh"), /sign_code "\$APP\/Contents\/Frameworks\/Sparkle\.framework"/);
});

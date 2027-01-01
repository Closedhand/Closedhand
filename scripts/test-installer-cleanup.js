// Re-running the installer is how Closedhand updates. Each update replaces its
// images, and the replaced ones used to stay on disk for good (3 to 5 GB a
// time) until the disk filled. The installer notes the images it runs on
// before the update and removes exactly those once the new version answers.
// Runs the installer's own code against a stand-in docker.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const install = fs.readFileSync(path.join(__dirname, '..', 'install.sh'), 'utf8');
const listing = install.match(/closedhand_images\(\) \{[\s\S]*?\n\}\n/)[0];
const cleanup = install.match(/if \[ "\$tries" -lt 45 \] && \[ -n "\$PREVIOUS_IMAGES" \]; then[\s\S]*?\nfi\n/)[0];

function update({ before, after, inUse = [], answered = true, running = { before: {}, after: {} } }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-clean-'));
  const ids = (m) => Object.entries(m).map(([img, id]) => `${img}) echo ${id} ;;`).join(' ');
  const file = path.join(dir, 'run.sh');
  fs.writeFileSync(file, `set -eu
STATE=before
step() { :; }
docker() {
  case "$1 $2" in
    "compose config") printf '%s\\n' ${Object.keys(before).join(' ')} ;;
    "image inspect") if [ "$STATE" = before ]; then case "$5" in ${ids(before)} esac; else case "$5" in ${ids(after)} esac; fi ;;
    "compose ps") if [ "$STATE" = before ]; then printf '%s\\n' ${Object.keys(running.before).join(' ')}; else printf '%s\\n' ${Object.keys(running.after).join(' ')}; fi ;;
    "inspect --format") if [ "$STATE" = before ]; then case "$4" in ${ids(running.before)} esac; else case "$4" in ${ids(running.after)} esac; fi ;;
    "image rm") case " ${inUse.join(' ')} " in *" $3 "*) return 1 ;; esac; echo "removed $3" >> "${dir}/removed" ;;
  esac
}
${listing}
PREVIOUS_IMAGES=$(closedhand_images)
STATE=after
tries=${answered ? 3 : 45}
${cleanup}`);
  execFileSync('sh', [file], { encoding: 'utf8' });
  const log = path.join(dir, 'removed');
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
}

test('an update removes the images it replaced, and only those', () => {
  const removed = update({
    before: { 'ghcr.io/x/closedhand-bot:latest': 'sha256:oldbot', 'ghcr.io/x/closedhand-webapp:latest': 'sha256:oldweb', 'pgvector/pgvector:pg16': 'sha256:pg' },
    after: { 'ghcr.io/x/closedhand-bot:latest': 'sha256:newbot', 'ghcr.io/x/closedhand-webapp:latest': 'sha256:newweb', 'pgvector/pgvector:pg16': 'sha256:pg' },
  });
  assert.deepEqual(removed, ['removed sha256:oldbot', 'removed sha256:oldweb'], 'the unchanged database image stays');
});

test('an image a container still uses is kept, and nothing goes if the new version never answered', () => {
  const before = { 'ghcr.io/x/closedhand-bot:latest': 'sha256:oldbot' };
  const after = { 'ghcr.io/x/closedhand-bot:latest': 'sha256:newbot' };
  assert.deepEqual(update({ before, after, inUse: ['sha256:oldbot'] }), []);
  assert.deepEqual(update({ before, after, answered: false }), []);
});

test('images pulled before the installer ran (the daily update does) still go', () => {
  const removed = update({
    before: { 'ghcr.io/x/closedhand-bot:latest': 'sha256:newbot' },
    after: { 'ghcr.io/x/closedhand-bot:latest': 'sha256:newbot' },
    running: { before: { c1: 'sha256:oldbot' }, after: { c1: 'sha256:newbot' } },
  });
  assert.deepEqual(removed, ['removed sha256:oldbot']);
});

test('a first install has nothing to clear', () => {
  assert.deepEqual(update({ before: { 'ghcr.io/x/closedhand-bot:latest': '' }, after: { 'ghcr.io/x/closedhand-bot:latest': 'sha256:newbot' } }), []);
});

test('the images are noted before anything is pulled or built', () => {
  assert.ok(install.indexOf('PREVIOUS_IMAGES=$(closedhand_images)') < install.indexOf('pull_progress docker compose pull'));
  assert.ok(install.indexOf('PREVIOUS_IMAGES=$(closedhand_images)') < install.indexOf('up -d --build'));
});

// Docker Desktop short of memory: raised in its own settings, on a yes, on a
// first install only. The same code against a stand-in Docker Desktop.
const memory = install.match(/docker_memory\(\) \{[\s\S]*?\n\}\n/)[0];
function raise({ has = 2049000000, computer = 16, settings = '{\n  "AutoStart": true,\n  "MemoryMiB": 2048\n}\n', answer = '1', back = true, ignores = false }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-memory-')), dir = path.join(home, 'Library/Group Containers/group.com.docker'), file = path.join(dir, 'settings-store.json');
  fs.mkdirSync(dir, { recursive: true });
  if (settings !== null) fs.writeFileSync(file, settings);
  const run = path.join(home, 'run.sh');
  fs.writeFileSync(run, `set -eu
say() { printf '%s\\n' "$*"; }
fail() { say "$*"; exit 1; }
sleep() { :; }
uname() { echo Darwin; }
sysctl() { echo ${computer * 1024 ** 3}; }
docker() {
  echo "$*" >> "$HOME/calls"
  case "$*" in
    "desktop stop"*) : > "$HOME/stopped" ;;
    "desktop start"*) ${back ? 'rm "$HOME/stopped"' : 'return 1'} ;;
    "info --format {{.MemTotal}}") if grep -q "desktop start" "$HOME/calls" && [ ${ignores ? 1 : 0} = 0 ]; then sed -n 's/.*"MemoryMiB": \\([0-9]*\\).*/\\1000000/p' "$HOME/Library/Group Containers/group.com.docker/settings-store.json"; else echo ${has}; fi ;;
    info*) [ ! -f "$HOME/stopped" ] ;;
  esac
}
${memory}
docker_memory
echo carried on`);
  const r = require('node:child_process').spawnSync('sh', [run], { encoding: 'utf8', env: { ...process.env, HOME: home, CLOSEDHAND_MEMORY: answer } });
  const calls = fs.existsSync(path.join(home, 'calls')) ? fs.readFileSync(path.join(home, 'calls'), 'utf8') : '';
  return { out: r.stdout + r.stderr, code: r.status, calls, settings: settings === null ? null : fs.readFileSync(file, 'utf8') };
}

test("Docker Desktop's memory is raised to what Closedhand needs, keeping its other settings", () => {
  const big = raise({});
  assert.equal(big.code, 0, big.out);
  assert.deepEqual(JSON.parse(big.settings), { AutoStart: true, MemoryMiB: 6144 });
  assert.match(big.out, /Docker has 1\.9 GB of memory[^\n]*This computer has 16 GB\.\n[\s\S]*Docker now has 5\.7 GB\.\ncarried on/);
  assert.ok(big.calls.indexOf('desktop stop') < big.calls.indexOf('desktop start'));
  assert.equal(JSON.parse(raise({ computer: 8 }).settings).MemoryMiB, 4096, 'half of a smaller computer, no more');
  assert.deepEqual(JSON.parse(raise({ settings: '{"AutoStart":true}' }).settings), { MemoryMiB: 6144, AutoStart: true }, 'never set before');
  assert.match(raise({ ignores: true }).out, /kept its old limit[^\n]*\ncarried on/);
});

test('nothing restarts when there is enough, no more to give, or the person says no', () => {
  for (const [why, o] of Object.entries({ enough: { has: 4100000000 }, 'small computer': { computer: 4 }, no: { answer: '0' }, 'not Docker Desktop': { settings: null } })) {
    const r = raise(o);
    assert.equal(r.code, 0, why + r.out);
    assert.match(r.out, /carried on/);
    assert.doesNotMatch(r.calls, /desktop (stop|start)/, why);
    if (r.settings) assert.match(r.settings, /"MemoryMiB": 2048/);
  }
  assert.match(install, /\[ -f \.env \] \|\| docker_memory/);
  assert.equal(install.match(/^\s+(\[ -f \.env \] \|\| )?docker_memory$/gm).length, 2, 'only where nothing is installed yet, so never from the daily update');
});

test("Docker that doesn't come back has its settings put back, and is said", () => {
  const r = raise({ back: false });
  assert.equal(r.code, 1);
  assert.match(r.out, /Docker did not start again\./);
  assert.equal(JSON.parse(r.settings).MemoryMiB, 2048);
});

// The sandbox screen is what a person watching from a phone pays for in
// bytes: every redraw crosses the tunnel. Keep it laptop-sized, and keep
// Chrome's window inside it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const entry = fs.readFileSync(path.join(__dirname, '..', 'sandbox-image', 'entrypoint.sh'), 'utf8');

// The screen is laptop-sized unless a phone watching asks for its shape
// (agent /desktop/shape). Xvnc is the display and shares it, a frame for
// each the viewer asks for, asked ahead (closedhand-screen.js).
test('the sandbox screen is laptop-sized, shared by Xvnc on this machine only, and Chrome fits inside it', () => {
  const [, w, h] = entry.match(/gosu sandbox Xvnc :99 -geometry (\d+)x(\d+) -depth 24 -rfbport 5900 -localhost \\\n\s+-SecurityTypes None -AlwaysShared -AcceptSetDesktopSize=0/).map(Number);
  assert.ok(w * h <= 1280 * 800, `the screen, ${w}x${h}, is bigger than 1280x800`);
  const windows = [...entry.matchAll(/--window-size=(\d+),(\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  assert.ok(windows.length >= 1);
  for (const [ww, wh] of windows) assert.ok(ww <= w && wh <= h, `window ${ww}x${wh} does not fit ${w}x${h}`);
  const status = fs.readFileSync(path.join(__dirname, '..', 'sandbox-image', 'agent', 'server.js'), 'utf8');
  assert.match(status, new RegExp(`resolution: "${w}x${h}"`));
  assert.doesNotMatch(entry, /gosu sandbox (x11vnc|Xvfb)/, "one display, sharing itself");
  assert.match(entry, /gosu sandbox websockify "\$WS_LISTEN" localhost:5900/, "only websockify, on this machine, connects to it");
});

// A display killed outright, or one from before a restart, left its lock, and
// Xvfb refused to start while the lock's process number was in use by
// anything: the screen stayed grey and the browser crash-looped for hours.
// The processes each crash left behind piled up under an agent server that
// was process 1 and collected none of them.
test("the screen comes back after its display dies, and crashed browsers are collected", () => {
  const entry = require("fs").readFileSync(require("path").join(__dirname, "..", "sandbox-image/entrypoint.sh"), "utf8");
  assert.match(entry, /\[ "\$\(cat \/proc\/"\$pid"\/comm 2>\/dev\/null\)" != "Xvnc" \]; then\n\s+rm -f \/tmp\/\.X99-lock \/tmp\/\.X11-unix\/X99/, "a lock not held by a running display is cleared");
  assert.match(entry, /while true; do\n\s+rest_as display\n\s+clear_stale_display\n\s+gosu sandbox Xvnc :99/, "before every start");
  assert.match(entry, /exec tini -s -- gosu sandbox env DISPLAY=:99 "\$@"/);
  assert.match(require("fs").readFileSync(require("path").join(__dirname, "..", "sandbox-image/Dockerfile"), "utf8"), /curl ca-certificates gosu tini/);
});

// A part of the screen that stops answering without quitting (a frozen
// Chrome, a display that no longer answers) is ended so its supervisor starts
// it again, and the Computers tab says so meanwhile (screen-watch.js).
test("a part that stops answering twice in a row is restarted, the first of them only, three times in ten minutes at most", async () => {
  const { createWatch } = require("../sandbox-image/agent/screen-watch.js");
  let t = 0;
  const up = { display: true, browser: true, screen: true, stream: true };
  const ended = [];
  const parts = Object.keys(up).map((name) => ({ name, check: async () => up[name] }));
  const w = createWatch({ parts, end: (p) => ended.push(p.name), now: () => t });
  const tick = async (ms = 30000) => { t += ms; return { ...(await w.tick()) }; };
  assert.deepEqual(await tick(0), { screen: "ok", part: null }, "nothing is asked in the first minute");
  t = 60000;
  assert.equal((await tick()).screen, "ok");
  up.browser = false;
  assert.equal((await tick()).screen, "ok", "one slow answer is not a failure");
  assert.deepEqual(await tick(), { screen: "restarting", part: "browser" });
  assert.deepEqual(ended, ["browser"]);
  assert.equal((await tick()).screen, "restarting", "left a minute to come back");
  up.browser = true;
  assert.deepEqual(await tick(60000), { screen: "ok", part: null });
  // A dead display takes Chrome with it: only the display is restarted.
  up.display = false; up.browser = false;
  await tick(); await tick();
  assert.deepEqual(ended, ["browser", "display"]);
  up.display = true; up.browser = true;
  await tick(60000);
  // Restarting that does not help stops after three in ten minutes, and is
  // tried again once the first of them is ten minutes old.
  up.stream = false;
  for (let i = 0; i < 12; i++) await tick();
  assert.deepEqual(ended.filter((n) => n === "stream").length, 3);
  assert.deepEqual(w.state, { screen: "stuck", part: "stream" });
  for (let i = 0; i < 12; i++) await tick();
  assert.ok(ended.filter((n) => n === "stream").length > 3);
});

test("the watchdog runs beside the screen it watches, and the Computers tab shows what it finds", () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  const server = read("sandbox-image/agent/server.js");
  assert.match(server, /if \(!DESKTOP\) screenWatch\.startScreenWatch\(CDP_PORT, \(\) => !!screenRest && screenRest\.state !== "running"\);/);
  assert.match(server, /res\.json\(\{ status: "running", \.\.\.screenWatch\.screenState\(\), display: ":99"/, "the sandbox stays running while its browser restarts");
  assert.match(entry, /websockify_supervisor\(\) \{\n\s+while true; do\n\s+rest_as stream\n\s+gosu sandbox websockify "\$WS_LISTEN" localhost:5900 \|\| true/);
  const watch = read("sandbox-image/agent/screen-watch.js");
  assert.match(watch, /fields\[0\] === "Z"/, "finished processes are never taken for the browser");
  assert.match(watch, /filter\(\(p\) => !p\.args\.includes\("--type="\) && p\.args\.includes\("\/\.chromium-profile"\)\)/, "the screen's browser itself, not a tab's or the hidden one's");
  const page = read("webapp/views/index.html");
  assert.match(page, /if \(window\._monDesktopMode\) \{ monDesktopShots\(\); return; \}\n\s+if \(monPhone\(\)\) monFullOpen\(\);\n\s+monWatchScreen\(\);/, "watched from the moment the browser view opens");
  assert.match(page, /restarting: 'Restarting the browser\\u2026',/);
  assert.match(page, /\} else if \(d\.screen && d\.screen !== 'ok'\) \{\n\s+if \(browser\) monSayScreen\(MON_SCREEN_SAYS\[d\.screen\] \|\| MON_SCREEN_SAYS\.restarting\);\n\s+\} else \{\n\s+if \(browser && !_monScreenOn\) await monConnectScreen\(\);/, "connects again once it is back");
});

test("every tool the screen watch runs is installed by the image itself, whichever browser the machine gets", () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  const watch = read("sandbox-image/agent/screen-watch.js");
  const docker = read("sandbox-image/Dockerfile");
  assert.match(watch, /execFile\("xdpyinfo"/);
  // Google Chrome (amd64, Railway) does not bring x11-utils the way Debian's Chromium does.
  assert.match(docker, /tigervnc-standalone-server x11-xserver-utils python3-websockify x11-utils \\/);
});

// Asleep after 15 minutes unused, the sandbox computer took 15 to 40 seconds
// to start once it was opened. The web chat wakes it as it
// opens, and again on coming back after ten minutes or more.
test('the web chat wakes the sandbox computer as it opens, and on coming back after a while', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'webapp/views/index.html'), 'utf8');
  assert.match(page, /function wake\(\) \{\n\s+if \(document\.hidden \|\| Date\.now\(\) - woken < 10 \* 60 \* 1000\) return;\n\s+woken = Date\.now\(\);\n\s+fetch\('\/api\/sandbox\/runtime\?ahead=1', \{ method: 'POST' \}\)\.catch\(function \(\) \{\}\);/);
  assert.match(page, /document\.addEventListener\('visibilitychange', wake\);/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'desktop/workspace/host.js'), 'utf8'), /Date\.now\(\) - this\.lastUse < 15 \* 60 \* 1000/, 'the 15 minutes it sleeps after');
});

// Work in the hidden browser drew nothing on the screen, so a task said to be
// using the sandbox computer looked stopped to whoever opened it (2026-12-22).
// While there is some, the page open there shows in a small window over it.
test('work in the hidden browser shows on the screen, and only while there is some', async () => {
  const vm = require('node:vm');
  const agent = fs.readFileSync(path.join(__dirname, '..', 'sandbox-image/agent/server.js'), 'utf8');
  const from = agent.indexOf('const HIDDEN_LINGER_MS');
  let tabs = [{ type: 'page', url: 'about:blank', webSocketDebuggerUrl: 'blank' }], data = 'cGljdHVyZQ==', asked = 0;
  const box = {
    Date, URL, Array, crypto: require('node:crypto'), HEADLESS_PORT: 9223, auth() {}, app: { get() {} },
    httpJson: async () => { asked++; return tabs; },
    cdpCall: async () => { if (!data) throw new Error('busy'); return { data }; },
  };
  vm.runInNewContext(agent.slice(from, agent.indexOf('app.get("/desktop/hidden"', from)) + '\nthis.view = hiddenView; this.set = (steps, done) => { hiddenSteps = steps; hiddenDoneAt = done; };', box);
  const view = async (seen = '') => JSON.parse(JSON.stringify(await box.view(seen)));

  assert.deepEqual(await view(), { working: false });
  assert.equal(asked, 0, 'the hidden browser is left alone when nothing runs there');
  box.set(1, 0);
  assert.deepEqual(await view(), { working: true }, 'starting: no page yet');
  tabs = [...tabs, { type: 'page', url: 'https://www.oldmill.example/book?table=2', webSocketDebuggerUrl: 'mill' }];
  const first = await view();
  assert.equal(first.site, 'oldmill.example', 'the site by name, not the whole address');
  assert.equal(first.picture, data);
  assert.deepEqual(await view(first.mark), { working: true, site: 'oldmill.example', mark: first.mark }, 'the same picture is not sent twice');
  data = null;
  assert.deepEqual(await view(first.mark), { working: true, site: 'oldmill.example' }, 'a page too busy to draw keeps its window');
  box.set(0, Date.now() - 5000);
  assert.equal((await view()).working, true, 'kept between steps, while the LLM thinks');
  box.set(0, Date.now() - 21000);
  assert.deepEqual(await view(), { working: false });
  assert.match(agent, /if \(onScreen\) \{ browserUsed\(\); hiddenDoneAt = 0; \}/, 'gone as soon as the work moves to the screen');
  assert.match(agent, /if \(hiddenWork\) \{ hiddenSteps--; hiddenDoneAt = Date\.now\(\); \}/);

  const page = fs.readFileSync(path.join(__dirname, '..', 'webapp/views/index.html'), 'utf8');
  assert.match(page, /if \(document\.hidden \|\| !\(_monScreenOn \|\| window\._monDesktopMode\)\)/, 'asked only while the screen runs and is looked at, so a sleeping sandbox computer is not woken');
  assert.match(page, /site\.textContent = site\._says = name;/, "a site's name is only ever text");
});

// The screen server paints its own pointer into the picture for a viewer whose
// last word is not where it stands: a second, black one stood in the middle of
// the screen beside Closedhand's. It is put in the corner while the person's
// is elsewhere, and inside the screen they see their own computer's pointer.
const load = () => import(require("node:url").pathToFileURL(path.join(__dirname, "..", "webapp/public/novnc/closedhand-screen.js")));
const drawn = (hotx, hoty, rows) => ({ hotx, hoty, w: rows[0].length, h: rows.length,
  rgbaPixels: Uint8Array.from(rows.flatMap((r) => [...r].flatMap((c) => [0, 0, 0, c === "." ? 0 : 255]))) });
const ARROW = drawn(1, 1, [".........", ".X.......", ".XX......", ".XXX.....", ".XXXX....", ".XXXXX...", ".XXXXXX..", ".XXXXXXX.", ".XXXXXXXX", ".XXXXX...", ".XX.XX...", ".X...XX..", ".....XX.."]);
const HAND = drawn(5, 0, [".....XX.......", "....XXXX......", "....XXXX......", "....XXXXXX....", "....XXXXXXXXX.", "XXX.XXXXXXXXXX", "XXXXXXXXXXXXXX", ".XXXXXXXXXXXXX", "..XXXXXXXXXXXX", "...XXXXXXXXXX.", "....XXXXXXXX.."]);
const BAR = drawn(3, 6, ["XXX.XXX", "..XXX..", "...X...", "...X...", "...X...", "...X...", "...X...", "...X...", "...X...", "...X...", "..XXX..", "XXX.XXX"]);
const UPDOWN = drawn(4, 6, ["....X....", "...XXX...", "..XXXXX..", ".XXXXXXX.", "...XXX...", "...XXX...", "...XXX...", "...XXX...", ".XXXXXXX.", "..XXXXX..", "...XXX...", "....X...."]);

test("the arrow, the hand and the text bar are the person's own; any other shape is shown as sent", async () => {
  const { ownPointer } = await load();
  assert.equal(ownPointer(ARROW), "default");
  assert.equal(ownPointer(HAND), "pointer");
  assert.equal(ownPointer(BAR), "text");
  assert.equal(ownPointer(UPDOWN), null, "an edge to drag");
  assert.equal(ownPointer(drawn(4, 4, Array.from({ length: 9 }, (_, y) => (y === 4 ? "XXXXXXXXX" : "....X....")))), null, "a cross");
  assert.equal(ownPointer(drawn(0, 0, Array.from({ length: 9 }, () => "........."))), null, "nothing drawn");
  assert.equal(ownPointer(drawn(0, 0, Array.from({ length: 64 }, () => "X".repeat(48)))), null, "a picture of a site's own");
});

test("the sandbox's own pointer is put away until the person's comes in, and again when it leaves", async () => {
  const { makeScreen } = await load();
  const sent = [], on = {}, none = { rgbaPixels: new Uint8Array(), w: 0, h: 0, hotx: 0, hoty: 0 };
  class Base {
    static cursors = { none };
    constructor() {
      Object.assign(this, { _rfbConnectionState: "connected", _fbWidth: 1280, _fbHeight: 800, _sock: "s", _mouseButtonMask: 0, _mouseMoveTimer: null, _cursorImage: none });
      this._canvas = { style: {}, addEventListener: (type, fn) => { on[type] = fn; } };
      this._cursor = { _target: this._canvas, _canvas: {}, clear: () => { this._canvas.style.cursor = "none"; } };
    }
    _refreshCursor() { this._canvas.style.cursor = this._cursorImage.w ? "url(sent)" : "none"; }
    _framebufferUpdate() { return true; }
    _resize(w, h) { this._fbWidth = w; this._fbHeight = h; }
  }
  const messages = { pointerEvent: (sock, x, y, mask) => sent.push([x, y, mask]), fbUpdateRequest() {} };
  const s = new (makeScreen(Base, messages, { clock: () => 0, visible: () => true, every: () => 0, coarse: () => false }))();
  s._framebufferUpdate();
  assert.deepEqual(sent, [], "not before there is a picture");
  s._pictured = true; s._framebufferUpdate(); s._framebufferUpdate();
  assert.deepEqual(sent, [[1279, 799, 0]], "once, in the corner");
  s._mouseButtonMask = 1; on.mouseleave();
  assert.equal(sent.length, 1, "never while a button is held");
  s._mouseButtonMask = 0; on.mouseleave();
  assert.equal(sent.length, 2);
  s._resize(508, 900); s._framebufferUpdate();
  assert.deepEqual(sent.at(-1), [507, 899, 0], "a new shape moves it, so it is put away again");
  s._viewOnly = true; on.mouseleave(); s._viewOnly = false;
  assert.equal(sent.length, 3, "a viewer that only watches moves nothing");

  s._refreshCursor(); assert.equal(s._canvas.style.cursor, "default", "before the sandbox has sent one");
  for (const [shape, css] of [[HAND, "pointer"], [UPDOWN, "url(sent)"], [ARROW, "default"], [{ ...none }, "none"]]) { s._cursorImage = shape; s._refreshCursor(); assert.equal(s._canvas.style.cursor, css); }
});

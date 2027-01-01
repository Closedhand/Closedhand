// The Computers tab on a phone: one computer at a time, files that open on a
// tap, no terminal, and the sandbox computer's browser full screen with a
// keyboard that types into it. Checked in a phone-sized browser while built;
// these hold the pieces in place.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const page = read("webapp/views/index.html");
const phone = page.slice(page.indexOf("  /* === PHONES === */"), page.indexOf("  @media (max-width:768px) and (orientation:portrait)"));

// The Computers tab is the sandbox computer alone, everywhere: Closedhand
// copies a file from the Mac it runs on into it itself (sandbox_upload
// mac_path), and the sandbox computer is reachable from any device, so a
// Local computer panel beside it had nothing left to do (2026-12-01).
test("the Computers tab is the sandbox computer alone, on every width", () => {
  for (const gone of ['id="monLocalWrap"', 'id="monSwitch"', 'id="monDivider"', "monShow(", "monLoadLocal", "monCopyLocal", "monCopyToCloud", "monToggleSync", "Local computer</button>", "bridgePairModal", "no-local"]) assert.ok(!page.includes(gone), gone);
  assert.match(page, /#monCloudWrap \{ flex:1 1 auto; width:100%; \}/, "the full width");
  assert.match(page, /\.mon-storage-phone, \.mon-bar-btn, \.mon-full-bar, \.mon-busy-note, \.mon-scrim \{ display:none; \}/, "a phone's own pieces stay off a computer");
  // A phone shows the card's name and its i too: with the switch gone, nothing
  // else said which computer this is.
  assert.match(phone, /\n    \.mon-max-btn, \.sandbox-close, #monFileControls \.mon-view-toggle, \.mon-term-bar, \.mon-term, #monSyncTip \{ display:none !important; \}/);
  assert.doesNotMatch(page, /mon-info-phone/, "one i, the title's own");
  assert.doesNotMatch(page, /monExpand|mon-ghost|Mobile divider drag/, "the old phone code that never dropped anything is gone");
});

test("the terminal stays off a phone, and its storage line moves beside the status", () => {
  assert.match(phone, /\.mon-term-bar, \.mon-term, #monSyncTip \{ display:none !important; \}/);
  assert.match(page, /storage\.textContent = online === null \? '' : ' \\u00b7 ' \+ String\(data\.storage \|\| '0'\)\.replace\(\/\(\[KMGT\]\)\$\/, '\$1B'\) \+ \(room \? ' of ' \+ room : ''\)/);
});

test("on a phone a tap opens a folder, or a file's actions as a sheet", () => {
  assert.match(page, /if \(item\.ondblclick\) item\.ondblclick\(e\);\n\s*else if \(item\.oncontextmenu\) item\.oncontextmenu\(e\);/);
  assert.match(phone, /\.mon-context-menu \{ left:0.5rem !important; right:0.5rem; top:auto !important; bottom:calc\(0.5rem \+ env\(safe-area-inset-bottom\)\);/);
  for (const draw of ["_monCloudView==='grid'&&!monPhone()", "view === 'grid' && !monPhone()"]) assert.ok(page.includes(draw), draw);
});

// The page had a small view of the browser with "Tap to open full screen",
// under two rows of header, a title, a switch and five boxed logos. On a phone
// the page is the browser now: one line above it, one below.
test("on a phone the page is the browser, with one line above it and one below", () => {
  assert.doesNotMatch(page, /Tap to open full screen|mon-open-full/, "no small view to tap first");
  assert.match(page, /if \(monPhone\(\)\) monFullOpen\(\);\n\s*monWatchScreen\(\);/, "opened as the page opens");
  assert.match(phone, /\.computers-view\.active, body\.chat-active\.sandbox-beside \.computers-view \{ top:0; z-index:20; overflow:hidden;/, "edge to edge, alone or over a conversation");
  assert.match(phone, /#monCloud \.mon-bar \{ position:relative; z-index:6; display:grid; grid-template-columns:2\.75rem 1fr 2\.75rem;/);
  assert.match(page, /<button type="button" class="mon-bar-btn" onclick="closeSandbox\(\)" aria-label="Back">/);
  assert.match(page, /id="monDesktopBtn" title="Browser" onclick="if\(!window\._monDesktopActive\)monToggleDesktop\(\)"/, "Browser pressed while on it stays on it");
  // What it is, how it is and the sites are behind the bar's menu there, and
  // in the bar's own line on a computer.
  assert.match(page, /\.mon-about \{ display:contents; \}/);
  assert.match(phone, /\.mon-about \{ display:none; position:absolute;/);
  assert.match(phone, /\.mon-about\.open \{ display:block; \}/);
  assert.match(page, /<div class="mon-about" id="monAbout">\s*<div class="mon-bar-title">[\s\S]*?id="monSignins"[\s\S]*?<\/div>\s*<div class="mon-bar-right">/);
  assert.match(page, /state\.textContent = site\.signedIn \? 'Signed in' : 'Sign in';/, "a site is a line with its name and how it stands");
  assert.match(page, /\.mon-signin svg ~ span \{ display:none; \}/, "its mark alone on a computer");
  assert.match(page, /if \(r\.ok && monPhone\(\)\) \{ text\.textContent = ''; monToggleAbout\(false\); monBrowser\('state'\); \}/, "pressed, the menu makes way for its page");
  assert.match(page, /id="monKeysBtn" aria-pressed="false" aria-label="Keyboard" onmousedown="event\.preventDefault\(\)" onclick="monKeyboard\(\)"/, "pressing it leaves the keyboard's box the focus, so it can close it");
  for (const name of ["monFullOpen", "monFullClose", "monLeaveFull", "monKeyboard", "monToggleAbout"]) assert.match(page, new RegExp(`window\\.${name} = ${name};`), name);
});

test("a wider screen without the Fullscreen API gets the browser over the window, with a way out", () => {
  assert.match(page, /if \(!desktop\.requestFullscreen\) \{ monFullOpen\(\); return; \}/);
  assert.match(page, /onclick="monLeaveFull\(\)" aria-label="Exit full screen" title="Exit full screen">/);
  assert.match(page, /@media \(max-width:768px\) \{ \.mon-full-bar \.mon-full-close \{ display:none; \} \}/, "a phone's page has nothing to exit to but Back");
  const wide = page.slice(page.indexOf("@media (min-width:768.02px) {"), page.indexOf("/* Until the picture has the shape asked for"));
  assert.match(wide, /body\.mon-full \.mon \{ container-type:normal; overflow:visible; \}/, "the pane no longer holds the fixed view");
  assert.match(wide, /body\.mon-full \.mon-area \{ z-index:auto; \}\n\s*body\.mon-full \.computers-view \{ z-index:2000 !important; overflow:visible !important; \}/, "nothing on the page sits above it");
  assert.doesNotMatch(page, /body\.mon-full \{ overflow:hidden; \}/, "a body scroll lock made iPhone Safari clip it to the page's height");
});

// While Closedhand browses, the sandbox computer's screen is a laptop's.
test("while Closedhand has the browser its screen is shown whole with what is going on, and the phone view comes back soon after", () => {
  assert.match(page, /<b>Closedhand is using the browser<\/b><i>The phone view comes back afterwards<\/i>/);
  assert.match(page, /desk\.classList\.toggle\('mon-laptop', !\(d && d\.width < 1280\)\);\n\s*document\.getElementById\('monBusyNote'\)\.hidden = !busy;/);
  assert.match(page, /if \(busy\) again = 8000;/, "asked more often than the half minute of a phone's own view");
  assert.match(page, /setProperty\('--mon-picture', e\.data\.width \/ Math\.max\(1, e\.data\.height - \(e\.data\.top \|\| 0\)\)\)/, "the picture's shape, without Chrome's bars");
});

test("Forward comes beside Back once Back has been used, and goes when there is nowhere forward", () => {
  const code = page.slice(page.indexOf("  var monBackBy = 0,"), page.indexOf("    return fetch('/api/sandbox/phone-browser'"));
  const forward = { hidden: true }, box = { document: { getElementById: () => forward } };
  require("node:vm").runInNewContext(code + "}; this.press = monBrowser; this.shows = monForwardShows;", box);
  box.shows("https://kestrel.example/a");
  box.shows("https://kestrel.example/b");
  assert.equal(forward.hidden, true, "nowhere forward yet");
  box.press("back"); box.shows("https://kestrel.example/a");
  assert.equal(forward.hidden, false);
  box.press("state"); box.shows("https://kestrel.example/a");
  assert.equal(forward.hidden, false, "still there while they look");
  box.press("forward"); box.shows("https://kestrel.example/b");
  assert.equal(forward.hidden, true, "all the way forward again");
  box.press("back"); box.shows("https://kestrel.example/a");
  box.shows("https://kestrel.example/c");
  assert.equal(forward.hidden, true, "a link followed leaves nothing forward");
});

test("what is typed reaches the remote browser, from this page only", () => {
  assert.match(page, /frame\.contentWindow\.postMessage\(Object\.assign\(\{ type: 'closedhand-keys' \}, msg\), location\.origin\)/);
  const vnc = read("webapp/public/novnc/vnc_lite.html");
  assert.match(vnc, /if \(e\.origin !== window\.location\.origin \|\| e\.source !== window\.parent \|\| !e\.data\) return;\n(?:[^\n]*\n){2}\s*if \(e\.data\.type !== 'closedhand-keys' \|\| !rfb\) return;/);
  assert.match(vnc, /rfb\.sendKey\(keysyms\.lookup\(ch\.codePointAt\(0\)\), null\)/);
  assert.match(vnc, /Backspace: \[KeyTable\.XK_BackSpace, 'Backspace'\], Enter: \[KeyTable\.XK_Return, 'Enter'\]/);
});

test("an i opens on a tap (Closedhand's one, llm-hint.js), and the sign-in marks are drawn into the page, not fetched", () => {
  assert.match(page, /<script src="\/llm-hint\.js"><\/script>/);
  assert.match(page, /<span data-info="Closedhand's sandbox computer keeps[^"]*" data-info-label="About the sandbox computer"><\/span>/);
  const marks = page.slice(page.indexOf("var MON_SIGNIN_LOGOS = {"), page.indexOf("};", page.indexOf("var MON_SIGNIN_LOGOS = {")));
  for (const site of ["google", "instagram", "tiktok", "x", "facebook"]) assert.match(marks, new RegExp(`\\n    ${site}: '<svg aria-hidden="true"`), site);
  assert.doesNotMatch(page, /'\/logos\/' \+ site\.id/, "a content blocker stopped the Facebook file on an iPhone");
});

test("full screen on a phone, the sandbox computer's screen takes the phone's shape, which lapses after", () => {
  const entry = read("sandbox-image/entrypoint.sh");
  assert.match(entry, /gosu sandbox Xvnc :99 -geometry 1280x800 /, "laptop-shaped unless a phone asks");
  assert.match(entry, /rm -f \/home\/sandbox\/\.config\/openbox\/rc\.xml\nopenbox_supervisor\(\)/, "openbox runs on the image's own settings");
  assert.doesNotMatch(read("sandbox-image/openbox-config/rc.xml"), /<margins>/, "the screen is all shown: windows use all of it");
  const agent = read("sandbox-image/agent/server.js");
  assert.match(agent, /const LAPTOP = \{ width: 1280, height: 800 \}, NARROWEST = 508;/);
  assert.match(agent, /app\.post\("\/desktop\/shape", auth,/);
  assert.match(agent, /if \(phone && botBrowsing\(\)\) return res\.json\(\{ \.\.\.\(await queueShape\(LAPTOP\)\), busy: true \}\);/, "never reshaped under Closedhand's own browsing");
  assert.match(agent, /function botBrowsing\(\) \{\n\s*return browseBusy > 0 \|\| Date\.now\(\) - lastBrowseAt < 20000;/, "Closedhand is browsing while a step runs and just after, not whenever its lasting helper exists");
  assert.match(agent, /shapeTimer = setTimeout\(\(\) => queueShape\(LAPTOP\)/, "back to laptop by itself when the phone stops asking");
  assert.match(agent, /const run = shaping\.then\(\(\) => setShape\(next\)\);/, "one change of shape at a time");
  // The screen is resized by RandR, by a mode of that size: setting only
  // the screen's size left it with no screen showing.
  assert.match(agent, /await onScreen\("xrandr", \["--output", "VNC-0", "--mode", mode\]\);/);
  assert.match(agent, /const scale = Math\.max\(1, NARROWEST \/ phone\.width\);/, "at least Chrome's narrowest window, drawn larger");
  assert.match(agent, /await fitWindows\(\{ left: -frame, top: frame - bars, width: width \+ 2 \* frame, height: height \+ bars \}\);/, "the page fills the screen, Chrome's bars and frame outside it");
  assert.match(agent, /res\.json\(await queueShape\(phone \? \{ phone: \{ width, height \} \} : LAPTOP\)\);/, "the phone's own size in CSS pixels");
  const server = read("webapp/server.js");
  assert.match(server, /app\.post\("\/api\/sandbox\/screen",[\s\S]{0,600}sandboxFetch\(info, "POST", "\/desktop\/shape", phone \? \{ width, height \} : \{\}, 15000\)/);
  assert.match(page, /function monPictureComes\(\) \{[\s\S]{0,300}monPhoneShape\(true\);/);
  // Leaving full screen stops asking and the shape lapses by itself: reshaping
  // at once redrew the whole screen on the way out and again on the way in.
  assert.match(page, /function monFullClose\(\) \{[\s\S]{0,800}monStopAsking\(\);\n  \}/);
  assert.doesNotMatch(page.slice(page.indexOf("function monFullClose() {"), page.indexOf("function monFullClose() {") + 900), /monLaptopShape\(/);
  assert.match(page, /function monStopAsking\(\) \{\n\s*clearTimeout\(monShapeTimer\);\n\s*monFollowBrowser\(false\);\n\s*monShaped = false; monShapeSize = null;\n/);
  assert.match(page, /again = 30000;[\s\S]*?monShapeTimer = setTimeout\(monPhoneShape, again\);/);
  assert.match(page, /window\.addEventListener\('pagehide', function \(\) \{ monLaptopShape\(true\); \}\);/);
});

// Measured from a phone over the internet (2026-11-06): with noVNC asking
// for each frame only once the last had come, scrolling showed 4 to 7 frames
// a second; asking ahead, 11 to 14 from x11vnc and 27 to 37 from Xvnc, and
// nothing at all while the screen stood still. Xvnc's own way, frames sent
// unasked, each waiting for the last one's fence, gave 5 to 7.
test("the sandbox computer's screen comes as fast as it changes, and a new size is drawn whole", async () => {
  const { pathToFileURL } = require("node:url");
  const { makeScreen, aheadFor, AHEAD_EVERY_MS } = await import(pathToFileURL(path.join(__dirname, "..", "webapp/public/novnc/closedhand-screen.js")));
  const asked = [];
  const messages = { pointerEvent() {}, fbUpdateRequest: (sock, incremental, x, y, w, h) => asked.push({ incremental, w, h }) };
  let frameDone = false;
  class Base {
    constructor() { this._rfbConnectionState = "connecting"; this._fbWidth = 0; this._fbHeight = 0; this._sock = {}; }
    _sendEncodings() { messages.clientEncodings(this._sock, [7, -224, -312, -313, -223]); }
    _framebufferUpdate() { return frameDone; }
    _resize(w, h) { this._fbWidth = w; this._fbHeight = h; }
  }
  let now = 0, shown = true, tick = null;
  const Screen = makeScreen(Base, messages, { clock: () => now, visible: () => shown, every: (fn, ms) => { assert.equal(ms, AHEAD_EVERY_MS); tick = fn; } });
  const screen = new Screen();
  const sizes = [];
  screen.onScreenSize = (w, h, drawn) => sizes.push(`${w}x${h}${drawn ? " drawn" : ""}`);
  const frame = (took) => { frameDone = false; screen._framebufferUpdate(); now += took; frameDone = true; assert.equal(screen._framebufferUpdate(), true); };

  screen._resize(1280, 800);
  assert.deepEqual(asked, [], "connecting: noVNC asks for the first whole frame itself");
  screen._rfbConnectionState = "connected";
  tick(); tick(); tick();
  assert.deepEqual(asked.map((a) => a.incremental), [true, true], "two frames asked ahead at most");
  frame(10);
  assert.deepEqual(sizes, ["1280x800", "1280x800 drawn"], "the size is told, and again once a frame of it is drawn");
  tick(); tick(); tick();
  assert.equal(asked.length, 4, "a frame that came asks ahead again");

  // A slow connection: frames that take longer to arrive than frames come.
  for (let i = 0; i < 6; i++) frame(200);
  asked.length = 0;
  tick(); tick();
  assert.deepEqual(asked, [], "nothing asked ahead to queue up behind them");
  assert.equal(aheadFor(200), 0); assert.equal(aheadFor(60), 1); assert.equal(aheadFor(10), 2);

  for (let i = 0; i < 12; i++) frame(5);
  shown = false; tick();
  assert.deepEqual(asked, [], "nothing asked ahead while the page is out of sight");
  shown = true;
  // Fences and continuous updates are not offered: Xvnc then answers each
  // frame asked for, rather than one per round trip.
  const offered = [];
  messages.clientEncodings = (sock, encs) => offered.push(encs);
  screen._sendEncodings();
  assert.deepEqual(offered, [[7, -224, -223]]);
  screen._sendEncodings();
  assert.equal(offered.length, 2, "noVNC's own way of sending them is left as it was");

  // The phone shape: one whole frame of the new size, and only for a size
  // that changed (x11vnc answers each whole frame with the size again).
  asked.length = 0; sizes.length = 0;
  screen._resize(508, 834);
  assert.deepEqual(asked, [{ incremental: false, w: 508, h: 834 }]);
  screen._resize(508, 834);
  assert.equal(asked.length, 1, "the same size again asks for nothing");
  frame(5);
  assert.deepEqual(sizes, ["508x834", "508x834 drawn"]);

  screen._rfbConnectionState = "disconnected";
  let cleared = false; const clear = global.clearInterval; global.clearInterval = () => { cleared = true; };
  try { tick(); } finally { global.clearInterval = clear; }
  assert.ok(cleared, "stops with the connection");

  const vnc = read("webapp/public/novnc/vnc_lite.html");
  assert.match(vnc, /const Screen = makeScreen\(RFB, RFB\.messages\);/);
  assert.match(vnc, /rfb = new Screen\(document\.getElementById\('screen'\), url,/);
  assert.doesNotMatch(vnc, /resizeSession = true/, "x11vnc ignores a viewer asking for its own size");
});

test("a viewer sent no picture asks again, then starts a new connection, and says it is connecting meanwhile", async () => {
  const { pathToFileURL } = require("node:url");
  const { makeScreen, ASK_AGAIN_MS, NO_PICTURE_MS } = await import(pathToFileURL(path.join(__dirname, "..", "webapp/public/novnc/closedhand-screen.js")));
  const asked = [];
  const messages = { pointerEvent() {}, fbUpdateRequest: (sock, incremental) => { if (!incremental) asked.push("whole"); } };
  let rectDone = true, frameDone = false;
  class Base {
    constructor() { this._rfbConnectionState = "connecting"; this._fbWidth = 1280; this._fbHeight = 800; this._sock = {}; this._FBU = { encoding: null }; }
    _framebufferUpdate() { return frameDone; }
    _handleRect() { return rectDone; }
    _resize() {}
  }
  let now = 0, shown = true, tick = null;
  const Screen = makeScreen(Base, messages, { clock: () => now, visible: () => shown, every: (fn) => { tick = fn; } });
  const screen = new Screen();
  let told = 0, framed = 0;
  screen.onNoPicture = () => told++;
  screen.onFrame = () => framed++;
  screen._aheadMax = 0;
  screen._rfbConnectionState = "connected";
  tick();
  // The size alone came: not a picture.
  screen._FBU.encoding = -308; screen._handleRect();
  frameDone = true; screen._framebufferUpdate(); frameDone = false; screen._frameStart = null;
  assert.equal(framed, 0, "the size alone is not the first picture");
  now = ASK_AGAIN_MS - 1; tick();
  assert.deepEqual(asked, []);
  now = ASK_AGAIN_MS; tick(); tick();
  assert.deepEqual(asked, ["whole"], "the whole screen asked for again, once");
  shown = false; now += 60000; tick();
  shown = true; tick();
  assert.equal(told, 0, "time out of sight does not count");
  now += NO_PICTURE_MS; tick(); tick();
  assert.equal(told, 1, "then a new connection, once");

  // A first frame that started and never finished: given twice as long.
  const stuck = new Screen();
  let stuckTold = 0; stuck.onNoPicture = () => stuckTold++;
  stuck._aheadMax = 0; stuck._rfbConnectionState = "connected";
  tick(); stuck._frameStart = now;
  now += NO_PICTURE_MS; tick();
  assert.equal(stuckTold, 0, "a frame still arriving is given longer");
  now += NO_PICTURE_MS; tick();
  assert.equal(stuckTold, 1, "but not for ever");

  const pictured = new Screen();
  pictured.onNoPicture = () => { throw new Error("a picture came"); };
  pictured._aheadMax = 0;
  pictured._rfbConnectionState = "connected";
  tick();
  pictured._FBU.encoding = 7; pictured._handleRect();
  let drawn = 0; pictured.onFrame = () => drawn++;
  frameDone = true; pictured._framebufferUpdate();
  assert.equal(drawn, 1, "a picture is the first frame");
  now += NO_PICTURE_MS * 2; tick();

  const vnc = read("webapp/public/novnc/vnc_lite.html");
  assert.match(vnc, /if \(this && this !== rfb\) return;/, "noVNC's events carry no target: the connection is this");
  assert.match(vnc, /connect\(\);\n[^\n]*\n[^\n]*\n\s+restarting = false;\n\s+\}/, "a new connection that fails is tried again");
  assert.match(vnc, /rfb\.onNoPicture = function \(\) \{\n\s+if \(document\.hidden\) return;\n\s+clearTimeout\(retry\);\n\s+restarting = true;\n\s+showPicture\(\);\n\s+try \{ rfb\.disconnect\(\); \} catch \(e\) \{\}\n\s+reconnect\(\);/);
  assert.match(vnc, /<div id="waiting" hidden>Connecting to the sandbox computer…<\/div>/);
});

test("full screen on a phone shows the picture once it has the phone's shape, fills the width, and keeps that shape", () => {
  const vnc = read("webapp/public/novnc/vnc_lite.html");
  assert.match(vnc, /if \(drawn && window\.parent !== window\) window\.parent\.postMessage\(\{ type: 'closedhand-screen', width, height, top: barsAbove\(\) \}, window\.location\.origin\);/);
  assert.match(vnc, /if \(e\.data\.type === 'closedhand-fit'\) \{ fit = e\.data\.fit === 'width' \? 'width' : 'contain'; fitScreen\(\); return; \}/);
  assert.match(vnc, /\(window\.innerWidth \* screenSize\.height \/ screenSize\.width\) \+ 'px'/, "the height follows the width, so the keyboard covers rather than shrinks it");
  assert.match(page, /if \(e\.origin !== location\.origin \|\| !frame \|\| e\.source !== frame\.contentWindow \|\| !e\.data\) return;\n\s*if \(e\.data\.type === 'closedhand-leave-full'\) \{ monLeaveFull\(\); return; \}\n\s*if \(e\.data\.type !== 'closedhand-screen'\) return;/);
  assert.match(page, /function monPictureComes\(\) \{[\s\S]{0,300}monHideUntilDrawn\(\);/);
  assert.match(page, /monRevealTimer = setTimeout\(monRevealScreen, 5000\);/, "never left out of sight");
  assert.match(page, /#monDesktop\.mon-shaping #monVncFrame \{ opacity:0; transition:none; \}/);
  assert.match(page, /if \(!monPhone\(\)\) return;\n\s*monSetFit\('width'\);/, "in either shape");
  // Asking again every half minute keeps the size: taking it again each time
  // reshaped the screen whenever the keyboard happened to be up.
  assert.match(page, /if \(measure === true \|\| !monShapeSize\) \{ monShapeSize = \{ width: desk\.clientWidth, height: monPageHeight\(\) \};/);
  assert.match(page, /body: JSON\.stringify\(monShapeSize\) \}\)/);
  assert.match(page, /if \(monShaped && height >= 200 && Math\.abs\(height - monShapeSize\.height\) > 100\) monPhoneShape\(true\);/, "the keyboard coming or going reshapes it, Safari's own bar does not");
  // A moment in another app leaves it as it was: the screen is not
  // reshaped for every glance away.
  assert.match(page, /document\.addEventListener\('visibilitychange', function \(\) \{ if \(!document\.hidden\) monPhoneShape\(\); \}\);/);
  assert.doesNotMatch(page, /if \(document\.hidden\) monLaptopShape\(true\)/);
  const agent = read("sandbox-image/agent/server.js");
  assert.match(agent, /if \(phone\) lastPhoneAsk = Date\.now\(\);/);
  assert.match(agent, /if \(!DESKTOP && shape\.phone && Date\.now\(\) - lastPhoneAsk > 35000\) \{\n\s*await queueShape\(LAPTOP\)/, "with nobody watching any more, Closedhand browses laptop-shaped at once");
  assert.match(agent, /const shorter = !!shape\.phone && height < shape\.height;/, "a phone shape that got shorter");
  assert.match(agent, /if \(shorter\) await showTypingPlace\(\)/, "what is typed into is scrolled into the height left");
});

test("in the phone shape Chrome acts as the phone watching, so sites pick their phone versions at its text size", () => {
  const agent = read("sandbox-image/agent/server.js");
  assert.match(agent, /await phoneMode\(\{ width: phone\.width, height: phone\.height, scale \}\);/, "on with the phone shape");
  assert.match(agent, /await phoneMode\(null\);\n\s*await screenSize\(LAPTOP\);/, "off before the laptop shape");
  assert.match(agent, /Target\.setAutoAttach", \{ autoAttach: true, waitForDebuggerOnStart: true, flatten: true \}/, "new pages wait for the phone settings");
  for (const call of ["Emulation.setDeviceMetricsOverride", "Emulation.setUserAgentOverride", "Emulation.setTouchEmulationEnabled", "Emulation.setEmitTouchEventsForMouse", "Page.addScriptToEvaluateOnNewDocument"]) assert.ok(agent.includes(`send("${call}"`), call);
  // Drawn scale times larger and shown that much larger in Chrome's own
  // view: with the size alone the page took the top left of the screen.
  assert.match(agent, /return \{ width, height, deviceScaleFactor: scale, scale, dontSetVisibleSize: true, mobile: true, screenWidth: width, screenHeight: height \};/, "the phone's CSS width at its text size, filling the screen");
  assert.match(agent, /send\("Page\.enable", \{\}, sessionId\);\n\s*send\("Page\.addScriptToEvaluateOnNewDocument"/, "the page agent on, or the default viewport is never added");
  assert.match(agent, /Mobile Safari\/537\.36/);
  // The pages already open are never reloaded: a reload of every page looked
  // like the computer restarting each time the phone came back, and lost what
  // was typed. The person's own reload button still reloads.
  const phoneModeCode = agent.slice(agent.indexOf("async function phoneMode("), agent.indexOf("function goAddress("));
  assert.ok(phoneModeCode.length > 500);
  assert.doesNotMatch(phoneModeCode, /Page\.reload/, "the phone shape never reloads a page");
  assert.match(agent, /\} else if \(action === "reload" && front\) \{\n\s*await cdpCall\(front\.webSocketDebuggerUrl, "Page\.reload"\);/);
});

// A phone's own fallback for a page that names no viewport is a 980-wide
// layout shrunk to the screen: with nothing to pinch, pages made only for
// computers were unreadable (2026-10-20). Such a page gets the phone's width;
// a page's own viewport, later in its <head>, still wins.
test("a page that names no viewport of its own gets the phone's width, not a shrunk 980-wide layout", () => {
  const agent = read("sandbox-image/agent/server.js");
  const source = agent.match(/const PHONE_VIEWPORT = `([\s\S]*?)`;/)[1];
  const run = (doc) => {
    const observers = [];
    class MutationObserver { constructor(fn) { this.fn = fn; observers.push(this); } observe() {} disconnect() { this.off = true; } }
    new Function("document", "MutationObserver", source)(doc, MutationObserver);
    return observers;
  };
  const element = () => ({ name: "", content: "" });
  const headOf = (metas) => ({ children: metas, prepend(m) { metas.unshift(m); } });
  const doc = (metas, head = headOf(metas)) => ({ head, createElement: element, querySelector: () => metas.find((m) => m.name === "viewport") || null });

  const none = []; run(doc(none));
  assert.deepEqual(none.map((m) => m.content), ["width=device-width, initial-scale=1"], "no viewport: the phone's width");
  const own = [{ name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" }]; run(doc(own));
  assert.equal(own.length, 1, "a page's own viewport is left alone");
  const later = []; const early = doc(later, null);
  const [watch] = run(early);
  assert.equal(later.length, 0, "no <head> yet");
  early.head = headOf(later); watch.fn([], watch);
  assert.equal(later[0].content, "width=device-width, initial-scale=1", "added first in <head> once it exists");
  assert.ok(watch.off);
});

test("the sandbox browser starts on Google, which a person can still change", () => {
  const policy = JSON.parse(read("sandbox-image/chrome-policies.json"));
  assert.equal(policy.DefaultSearchProviderName, "Google");
  assert.equal(policy.DefaultSearchProviderSearchURL, "https://www.google.com/search?q={searchTerms}");
  const docker = read("sandbox-image/Dockerfile");
  assert.match(docker, /COPY chrome-policies\.json \/etc\/opt\/chrome\/policies\/recommended\/closedhand\.json/, "Google Chrome, on amd64");
  assert.match(docker, /COPY chrome-policies\.json \/etc\/chromium\/policies\/recommended\/closedhand\.json/, "Debian's Chromium, on arm64, which starts on DuckDuckGo");
  assert.doesNotMatch(docker, /COPY chrome-policies\.json \/etc\/[^ ]*managed/, "the search engine recommended, never enforced");
  assert.match(page, /<span class="mon-signins-label">Stay signed in to<\/span>/, "the marks after it finish the sentence");
});

test("full screen on a phone has a phone browser's bar at the bottom, standing in for Chrome's", () => {
  const agent = read("sandbox-image/agent/server.js");
  assert.match(agent, /app\.post\("\/desktop\/phone-browser", auth,/);
  assert.match(agent, /"\[document\.visibilityState, outerHeight - innerHeight, outerWidth - innerWidth\]\.join\(' '\)"/, "Chrome's bars and frame, asked of the page");
  const goAddress = new Function(agent.slice(agent.indexOf("function goAddress"), agent.indexOf("async function browserState")) + "return goAddress;")();
  assert.equal(goAddress("kestrel.example"), "https://kestrel.example");
  assert.equal(goAddress("harbour ferry times"), "https://www.google.com/search?q=harbour%20ferry%20times");
  assert.equal(goAddress("javascript:alert(1)"), "https://www.google.com/search?q=javascript%3Aalert(1)", "only web addresses open");
  const server = read("webapp/server.js");
  assert.match(server, /app\.post\("\/api\/sandbox\/phone-browser",[\s\S]{0,700}"\/desktop\/phone-browser"/);
  assert.equal((server.match(/app\.post\("\/api\/sandbox\/browser"/g) || []).length, 1, "the route that opens the browser keeps its own name");
  assert.match(page, /fetch\('\/api\/sandbox\/phone-browser'/);
  assert.match(page, /body\.mon-full \.mon-full-bar \{ display:flex; order:3;/, "at the bottom, as on a phone");
  assert.match(page, /<input type="text" id="monAddress" placeholder="Search or type an address"/);
  for (const action of ["back", "forward", "reload"]) assert.match(page, new RegExp(`onclick="monBrowser\\('${action}'\\)"`), action);
  assert.match(page, /id="monTabsBtn" aria-label="Tabs"/);
  assert.match(page, /clientHeight - document\.getElementById\('monFullBar'\)\.offsetHeight;/, "the page's room is what the bar leaves");
});

test("the sandbox browser shows every script and keeps to what Closedhand uses it for", () => {
  const docker = read("sandbox-image/Dockerfile");
  assert.match(docker, /fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji/, "Japanese, Chinese, Korean, the other scripts and emoji");
  assert.match(docker, /COPY chrome-policies-managed\.json \/etc\/opt\/chrome\/policies\/managed\/closedhand\.json/);
  assert.match(docker, /COPY chrome-policies-managed\.json \/etc\/chromium\/policies\/managed\/closedhand\.json/);
  const policy = JSON.parse(read("sandbox-image/chrome-policies-managed.json"));
  for (const kept of ["passwords", "payments", "autofill", "bookmarks"]) assert.ok(!policy.SyncTypesListDisabled.includes(kept), kept + " still come with a Google sign-in: they let Closedhand do more");
  for (const left of ["extensions", "typedUrls", "tabs", "preferences"]) assert.ok(policy.SyncTypesListDisabled.includes(left), left + " do not");
  assert.equal(policy.ExtensionInstallBlocklist, undefined, "an extension added here by hand still works");
  assert.equal(policy.AutofillCreditCardEnabled, undefined, "saved cards fill in");
  assert.equal(policy.MetricsReportingEnabled, false);
  assert.match(read("desktop/workspace/guest/Dockerfile"), /ARG WORKSPACE_IMAGE\nFROM \$\{WORKSPACE_IMAGE\}/, "the Mac's Workspace is built on the same image");
  // Never on :latest, which may still be the release before's (2026-12-23).
  const build = read("desktop/workspace/build-runtime.sh"), publish = read(".github/workflows/build-sandbox.yml");
  const source = /git ls-files -s -- sandbox-image \.github\/workflows\/build-sandbox\.yml \| sha256(?:sum)? \| cut -c1-16/;
  assert.match(build, source);
  assert.match(publish, source, "the tag is worked out the same way in both");
  assert.match(build, /--build-arg WORKSPACE_IMAGE="\$BASE"/);
  assert.doesNotMatch(build.replace(/^#.*$/gm, ""), /:latest/);
  assert.match(build, /cmp \/rootfs\/app\/browser_helper\.py \/rootfs\/usr\/local\/lib\/python3\.12\/browser_helper\.py/, "and both copies are the same one");
  for (const launcher of ["sandbox-image/chromium-launcher.sh", "desktop/workspace/guest/browser.sh"]) assert.match(read(launcher), /--no-default-browser-check --disable-default-apps/, launcher + ": none of Chrome's own add-ons");
});

test("full screen on a computer has a way back beside Esc, and its hint shows inside the full-screen view", () => {
  const page = read("webapp/views/index.html");
  assert.match(page, /<button type="button" class="mon-exit-full" id="monExitFull" onclick="monLeaveFull\(\)" title="Exit full screen \(Esc\)" aria-label="Exit full screen">/);
  assert.match(page, /#monDesktop:fullscreen \.mon-exit-full \{ display:inline-flex; \}/, "only while the view fills the screen");
  assert.match(page, /hint\.textContent = 'Press Esc to exit full screen';\n\s*desktop\.appendChild\(hint\);/, "outside the full-screen view it was never seen");
});

// Full screen was left two ways, the browser's own by its API and the phone's
// by a class, and each control knew only one. Esc pressed in the sandbox
// computer's screen went to the sandbox computer, as every key there does,
// and full screen stayed (2026-12-08).
test("full screen is left one way, whichever kind it is, by Esc wherever the keys are going", () => {
  const start = page.indexOf("  function monIsFull() {");
  const end = page.indexOf("  document.addEventListener('fullscreenchange', monTellFull);");
  assert.ok(start > 0 && end > start);
  const calls = [];
  const cls = new Set();
  const box = {
    location: { origin: "https://bright-river-12.closedhand.ai" },
    monFullClose: () => { calls.push("close"); cls.delete("mon-full"); },
    document: {
      fullscreenElement: null,
      exitFullscreen: () => { calls.push("exit"); return Promise.reject(new Error("not in full screen")); },
      body: { classList: { contains: (c) => cls.has(c) } },
      getElementById: () => ({ contentWindow: { postMessage: (msg, origin) => calls.push(`tell ${msg.type} ${msg.on} ${origin}`) } }),
    },
  };
  require("node:vm").runInNewContext(page.slice(start, end) + "this.leave = monLeaveFull; this.tell = monTellFull;", box);
  box.leave();
  assert.deepEqual(calls.splice(0), [], "nothing to leave");
  box.document.fullscreenElement = {};
  box.leave();
  assert.deepEqual(calls.splice(0), ["exit"], "the browser's own full screen, by its API; its refusal is caught");
  box.tell();
  assert.deepEqual(calls.splice(0), ["tell closedhand-full true https://bright-river-12.closedhand.ai"], "the viewer is told, at this page's address only");
  box.document.fullscreenElement = null;
  cls.add("mon-full");
  box.leave();
  assert.deepEqual(calls.splice(0), ["close"], "the phone's");
  // Every way out goes through it.
  assert.match(page, /if \(e\.key === 'Escape' && e\.target\.id !== 'monKeys' && monIsFull\(\)\) monLeaveFull\(\);/);
  assert.match(page, /if \(window\._monDesktopActive\) \{\n\s*monLeaveFull\(\);/, "the browser view closing");
  assert.match(page, /if \(monIsFull\(\)\) \{\n\s*monLeaveFull\(\);/, "the full screen button, pressed again");
  assert.doesNotMatch(page, /onclick="(?:monFullClose|document\.exitFullscreen)\(\)"/);
  assert.equal((page.match(/document\.exitFullscreen\(\)/g) || []).length, 1, "only monLeaveFull leaves the browser's own");
  // The viewer hears when it turns on or off, and when it loads.
  assert.match(page, /document\.body\.classList\.add\('mon-full'\);\n\s*monTellFull\(\);/);
  assert.match(page, /document\.body\.classList\.remove\('mon-full'\);\n\s*monTellFull\(\);/);
  assert.match(page, /document\.addEventListener\('fullscreenchange', monTellFull\);/);
  assert.match(page, /monSetFit\(monFit\); monTellFull\(\); \}\);/);
});

test("the viewer passes Esc back while full screen is on, and otherwise to the sandbox computer", () => {
  const vnc = read("webapp/public/novnc/vnc_lite.html");
  const start = vnc.indexOf("        let full = false;");
  const end = vnc.indexOf("        window.addEventListener('keydown', escLeavesFull, true);");
  assert.ok(start > 0 && end > start, "listened for before noVNC, which takes every key");
  const sent = [];
  const parent = { postMessage: (msg, origin) => sent.push(`${msg.type} ${origin}`) };
  const box = { window: { parent, location: { origin: "https://bright-river-12.closedhand.ai" } } };
  require("node:vm").runInNewContext(vnc.slice(start, end) + "this.esc = escLeavesFull; this.setFull = (on) => { full = on; };", box);
  const key = (k) => { const e = { key: k, stopped: false, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } }; box.esc(e); return e; };
  let e = key("Escape");
  assert.equal(e.stopped, false, "not full screen: Esc is the sandbox computer's");
  assert.deepEqual(sent, []);
  box.setFull(true);
  e = key("a");
  assert.equal(e.stopped, false, "other keys still type");
  e = key("Escape");
  assert.ok(e.stopped && e.prevented, "noVNC never sees it");
  assert.deepEqual(sent, ["closedhand-leave-full https://bright-river-12.closedhand.ai"]);
  // Told by the page around it only.
  assert.match(vnc, /if \(e\.origin !== window\.location\.origin \|\| e\.source !== window\.parent \|\| !e\.data\) return;\n\s*if \(e\.data\.type === 'closedhand-full'\) \{ full = e\.data\.on === true; return; \}/);
});

// Back from full screen to the size it connected at, the picture stayed
// scaled for full screen: noVNC skipped a resize to the size it last kept,
// which it kept only on connecting (2026-12-08). Run with noVNC's own resize
// code, as it came.
test("back from full screen, the picture fits the smaller frame again", async () => {
  const { pathToFileURL } = require("node:url");
  const { makeScreen } = await import(pathToFileURL(path.join(__dirname, "..", "webapp/public/novnc/closedhand-screen.js")));
  const rfb = read("webapp/public/novnc/core/rfb.js");
  const methods = rfb.slice(rfb.indexOf("    _saveExpectedClientSize() {"), rfb.indexOf("    // Requests a change of remote desktop size."));
  assert.ok(methods.includes("_handleResize()") && methods.includes("_updateScale()"));
  const frames = [];
  const box = { window: { requestAnimationFrame: (fn) => frames.push(fn) } };
  const Base = require("node:vm").runInNewContext(`(class {
    constructor() { this._screen = { clientWidth: 600, clientHeight: 400 }; this._scaleViewport = true; this._clipViewport = false; this._resizeSession = false;
      this._display = { clipViewport: false, autoscale: (w, h) => this.scaled.push(w + 'x' + h) }; this._saveExpectedClientSize(); }
    _screenSize() { return { w: this._screen.clientWidth, h: this._screen.clientHeight }; }
    _fixScrollbars() {} _setClippingViewport() {}
${methods}
  })`, box);
  const run = (screen, w, h) => { screen._screen.clientWidth = w; screen._screen.clientHeight = h; screen._handleResize(); while (frames.length) frames.shift()(); };
  const sizes = (Kind) => {
    const screen = new Kind();
    screen.scaled = [];
    run(screen, 1440, 900);
    run(screen, 600, 400);
    return screen.scaled;
  };
  assert.deepEqual(sizes(Base), ["1440x900"], "noVNC as it came: back at the size it connected at, nothing happens");
  const Screen = makeScreen(Base, { pointerEvent() {} }, { clock: () => 0, visible: () => true, every: () => 0, coarse: () => false, frame: (fn) => frames.push(fn) });
  assert.deepEqual(sizes(Screen), ["1440x900", "600x400"]);
});

// Full screen on a phone a finger dragged scrolled by holding the mouse
// button down, one round trip at a time: laggy, with a grey pointer drawn as
// if the mouse was meant. It scrolls by the wheel now, with a flick carrying
// on, and a phone gets no pointer. A tap says where it landed, in the
// screen's pixels, so a text box tapped opens the keyboard.
test("on a phone a dragged finger scrolls by the wheel, a flick carries on, and no pointer is drawn", async () => {
  const { pathToFileURL } = require("node:url");
  const { makeScreen, SCROLL_STEP } = await import(pathToFileURL(path.join(__dirname, "..", "webapp/public/novnc/closedhand-screen.js")));
  const events = [];
  let pointers = 0;
  class Base {
    constructor() {
      this._rfbConnectionState = "connected"; this._fbWidth = 508; this._fbHeight = 900; this._sock = {};
      this._canvas = { getBoundingClientRect: () => ({ left: 0, top: 100, width: 390, height: 690 }) };
      this._display = { absX: (x) => Math.round(x * 508 / 390), absY: (y) => Math.round(y * 508 / 390) };
      // noVNC's pointer: its clear() reads its target, so taking it away
      // made an empty pointer throw mid-frame.
      this._cursor = { _canvas: { width: 300, height: 150 }, detach: () => { this._cursor.target = null; } , target: "screen" };
    }
    _refreshCursor() { if (!this._cursor.target) throw new TypeError("null is not an object"); pointers++; }
    _handleGesture(ev) { events.push(`drag-as-mouse ${ev.type}`); }
    _handleMouseMove(x, y) { events.push(`move ${Math.round(x)},${Math.round(y)}`); }
    _handleMouseButton(x, y, down, mask) { if (down) events.push(mask === 0x10 ? "wheel down" : mask === 0x8 ? "wheel up" : `button ${mask}`); }
    _framebufferUpdate() { return true; }
  }
  let now = 0;
  const Screen = makeScreen(Base, { pointerEvent() {} }, { clock: () => now, visible: () => true, every: () => 0, coarse: () => true });
  const screen = new Screen();
  screen._refreshCursor();
  assert.equal(pointers, 0, "a phone gets no pointer drawn");
  assert.equal(screen._cursor.target, "screen", "and noVNC's pointer stays where it is, so an empty one cannot throw");
  assert.deepEqual([screen._cursor._canvas.width, screen._cursor._canvas.height], [0, 0]);
  const Desk = makeScreen(Base, { pointerEvent() {} }, { clock: () => now, visible: () => true, every: () => 0, coarse: () => false });
  const desk = new Desk(); desk._refreshCursor();
  assert.equal(pointers, 1, "a computer's pointer is drawn as before");
  const g = (type, kind, x, y) => screen._handleGesture({ type, detail: { type: kind, clientX: x, clientY: y } });

  g("gesturestart", "drag", 200, 600);
  assert.deepEqual(events, ["drag-as-mouse gesturestart"], "not full screen on a phone: noVNC's own drag");
  events.length = 0;

  screen.dragScrolls = true;
  g("gesturestart", "drag", 200, 600);
  assert.deepEqual(events, ["move 200,500"], "the wheel turns where the finger is");
  now = 100; g("gesturemove", "drag", 200, 600 - SCROLL_STEP * 2 - 5);
  assert.deepEqual(events.slice(1), ["wheel down", "wheel down"], "finger up: the page goes down, a step per SCROLL_STEP pixels");
  events.length = 0;
  let scrolled = 0; screen.onScrolled = () => scrolled++;
  now = 120; g("gesturemove", "drag", 200, 600 - SCROLL_STEP * 2 - 45);
  now = 130; g("gestureend", "drag", 200, 600 - SCROLL_STEP * 2 - 45);
  assert.ok(events.filter((e) => e === "wheel down").length >= 4, "a flick carries on: " + events.join(", "));
  assert.equal(scrolled, 1, "told the scroll ended, so where to type is looked at again");
  events.length = 0;
  g("gesturestart", "drag", 200, 300); now = 400; g("gesturemove", "drag", 200, 300 + SCROLL_STEP + 1); now = 900; g("gestureend", "drag", 200, 300 + SCROLL_STEP + 1);
  assert.deepEqual(events.slice(1), ["wheel up"], "finger down: the page goes up; a slow drag has no flick");

  const taps = [];
  screen.onTap = (x, y) => taps.push([x, y]);
  events.length = 0;
  g("gesturestart", "onetap", 195, 300);
  assert.deepEqual(taps, [[254, 261]], "a tap says where it landed, in the screen's pixels");
  assert.deepEqual(events, ["drag-as-mouse gesturestart"], "and is still a click");

  let drawn = 0; screen.onFrame = () => drawn++;
  screen._pictured = true; // a rectangle of the picture came (closedhand-screen.js _handleRect)
  screen._framebufferUpdate(); screen._framebufferUpdate();
  assert.equal(drawn, 1, "told once, when the first frame is drawn");
});

// A tap on a phone arrives as a hand's click does: the pointer comes to the
// spot in a few moves, presses, and lets go a beat later. noVNC's own tap
// jumped there and clicked at once, and Cloudflare's "Verify you are human"
// box took no notice of it; a click that moved there first passed.
test("on a phone a tap moves the pointer to the spot before it clicks, and a double tap clicks one spot", async () => {
  const { pathToFileURL } = require("node:url");
  const { makeScreen, TAP_STEPS, TAP_STEP_MS, TAP_HOLD_MS } = await import(pathToFileURL(path.join(__dirname, "..", "webapp/public/novnc/closedhand-screen.js")));
  const events = [];
  class Base {
    constructor() { this._canvas = { getBoundingClientRect: () => ({ left: 0, top: 100, width: 390, height: 690 }) }; this._cursor = { _canvas: { width: 1, height: 1 } }; }
    _handleTapEvent(ev, mask) { events.push(`noVNC tap ${mask}`); }
    _handleMouseMove(x, y) { events.push(["move", Math.round(x), Math.round(y)]); }
    _handleMouseButton(x, y, down, mask) { events.push([down ? "down" : "up", Math.round(x), Math.round(y), mask]); }
  }
  let now = 0;
  const timers = [];
  const later = (fn, ms) => timers.push([now + ms, fn]);
  const run = () => { timers.sort((a, b) => a[0] - b[0]).splice(0).forEach(([, fn]) => fn()); };
  const Screen = makeScreen(Base, { pointerEvent() {} }, { clock: () => now, visible: () => true, every: () => 0, coarse: () => true, later });
  const screen = new Screen();
  const tap = (x, y, mask = 0x1) => screen._handleTapEvent({ detail: { clientX: x, clientY: y } }, mask);
  tap(195, 300);
  assert.equal(events.length, 0, "nothing at the same instant");
  const order = timers.map(([at]) => at);
  run();
  const moves = events.filter((e) => e[0] === "move");
  assert.equal(moves.length, TAP_STEPS, "it comes in steps");
  assert.deepEqual(moves[moves.length - 1], ["move", 195, 200], "ending on the spot (in the screen element's pixels)");
  assert.ok(moves[0][1] < 195 && moves[0][2] > 200, "from a little way off");
  assert.deepEqual(events.slice(-2), [["down", 195, 200, 1], ["up", 195, 200, 1]], "then a click there");
  assert.deepEqual(order.slice(-2), [TAP_STEPS * TAP_STEP_MS, TAP_STEPS * TAP_STEP_MS + TAP_HOLD_MS], "pressed after the last move, let go a beat later");
  events.length = 0; now = 500;
  tap(205, 310); run();
  assert.deepEqual(events.slice(-2), [["down", 195, 200, 1], ["up", 195, 200, 1]], "a second tap close by within a second clicks the same spot");
  events.length = 0;
  tap(195, 300, 0x4); run();
  assert.deepEqual(events, ["noVNC tap 4"], "a two-finger tap (a right click) is noVNC's own");
  const Desk = makeScreen(Base, { pointerEvent() {} }, { clock: () => now, visible: () => true, every: () => 0, coarse: () => false, later });
  events.length = 0;
  new Desk()._handleTapEvent({ detail: { clientX: 1, clientY: 1 } }, 0x1);
  assert.deepEqual(events, ["noVNC tap 1"], "a computer's taps are noVNC's own");
});

// Coming back to the phone showed grey for about five seconds while the
// screen connected again. The last picture stays until the new connection
// draws, and coming back starts a new one at once.
test("coming back, the last picture stays and the screen connects again at once", () => {
  const lite = read("webapp/public/novnc/vnc_lite.html");
  assert.match(lite, /if \(document\.hidden\) \{ keepPicture\(\); awaySince = Date\.now\(\); return; \}/);
  assert.match(lite, /if \(rfb\._rfbConnectionState === 'disconnected' \|\| Date\.now\(\) - awaySince > 5000\) \{[\s\S]{0,300}showPicture\(\);[\s\S]{0,200}reconnect\(\);/);
  assert.match(lite, /rfb\.onFrame = function \(\) \{ restarting = false; dropPicture\(\); waiting\(false\); loadEditables\(\); \};/);
  assert.match(lite, /if \(this && this !== rfb\) return;/, "a replaced connection does not start another");
  assert.match(lite, /if \(!document\.hidden\) retry = setTimeout\(reconnect, 3000\);/, "nothing is asked while away");
});

// A text box tapped opens the phone's keyboard, and anything else tapped closes
// it. It did so only in the phone's shape, so while Closedhand had been using
// the browser (a sign-in it asked for, say) nothing but the keyboard button
// opened it; and noVNC took the focus at every touch, closing it as a finger
// came down to scroll. Run with the viewer's own code.
test("a tapped text box opens the phone's keyboard, and a tap elsewhere closes it, in any shape", async () => {
  const lite = read("webapp/public/novnc/vnc_lite.html");
  assert.match(lite, /const touch = window\.matchMedia\('\(pointer: coarse\)'\)\.matches;/);
  assert.match(lite, /rfb\.focusOnClick = !touch;/, "a touch alone never takes the keyboard's focus");
  assert.match(lite, /rfb\.focusOnClick = !touch && !document\.hidden;/, "nor after coming back");
  const code = lite.slice(lite.indexOf("        let editables = null, asking = false;"), lite.indexOf("    </script>\n</head>"));
  assert.ok(code.length > 500);
  assert.doesNotMatch(code, /\bfit\b/, "whatever shape the screen has");
  const typed = [], told = [];
  let answer = { rects: [] }, asked = 0;
  const box = {
    touch: true, screenSize: { width: 1280, height: 800 }, pageTop: 0, document: { hidden: false },
    window: { parent: { monTypeHere: (on) => typed.push(on) } }, rfb: { focus: () => typed.push("screen") },
    tellScreenSize: (w, h, drawn) => told.push([w, h, drawn, box.pageTop]),
    fetch: async (url) => { asked++; assert.equal(url, "/api/sandbox/editables"); return { json: async () => answer }; },
    setInterval() {}, setTimeout() {},
  };
  const vm = require("node:vm");
  vm.runInNewContext(code + "this.load = loadEditables; this.tap = tapped;", box);
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
  box.tap(50, 50);
  assert.deepEqual(typed, [], "not known yet: the keyboard stays as it is");
  answer = { top: 87, rects: [[24, 216, 1232, 44]] };
  box.load(); box.load(); await settle();
  assert.equal(asked, 1, "one question at a time");
  assert.deepEqual(told, [[1280, 800, true, 87]], "where the page starts, below Chrome's bars, is told once");
  box.tap(300, 230);
  assert.deepEqual(typed.splice(0), [true]);
  box.tap(300, 400);
  assert.deepEqual(typed.splice(0), [false, "screen"]);
  answer = { rects: [], error: "no page just now" };
  box.load(); await settle(); box.tap(300, 230);
  assert.deepEqual(typed.splice(0), [true], "an answer that failed is not an empty page");
  box.touch = false; asked = 0; box.load();
  assert.equal(asked, 0, "never asked for a computer's mouse");

  // The page around it: opened, kept, closed, and opened again after the
  // phone put it away by itself, which leaves the box with the focus.
  const keysCode = page.slice(page.indexOf("  function monOpenKeys() {"), page.indexOf("  (function () {\n    var keys = document.getElementById('monKeys'), btn"));
  const did = [];
  const keys = { focus() { did.push("open"); ui.document.activeElement = keys; }, blur() { did.push("close"); ui.document.activeElement = null; }, setSelectionRange() {} };
  const ui = { window: {}, up: false, monKeysUp: () => ui.up, document: { activeElement: null, getElementById: () => keys } };
  vm.runInNewContext(keysCode + "this.button = monKeyboard;", ui);
  ui.window.monTypeHere(true); ui.up = true;
  ui.window.monTypeHere(true);
  assert.deepEqual(did.splice(0), ["open"], "the next box keeps it, without a flicker");
  ui.window.monTypeHere(false); ui.up = false;
  ui.window.monTypeHere(false);
  assert.deepEqual(did.splice(0), ["close"]);
  ui.button(); ui.up = true; ui.button(); ui.up = false;
  assert.deepEqual(did.splice(0), ["open", "close"]);
  ui.window.monTypeHere(true);
  ui.window.monTypeHere(true);
  assert.deepEqual(did.splice(0), ["open", "close", "open"], "put away by the phone, it opens again");
});

test("the sandbox computer says every place the page can be typed into", async () => {
  const agent = read("sandbox-image/agent/server.js");
  assert.match(agent, /app\.get\("\/desktop\/editables", auth, async \(req, res\) => \{/);
  assert.match(agent, /const scale = shape\.phone \? shape\.width \/ shape\.phone\.width : 1;/, "the phone shape draws the page scale times larger");
  assert.match(read("webapp/server.js"), /app\.get\("\/api\/sandbox\/editables", async \(req, res\) => \{/);
  // Run on a page: boxes and their labels, those a site's own component or
  // its own frame holds, not buttons, hidden ones, covered ones or ones out
  // of sight.
  const expr = agent.match(/const EDITABLE_RECTS = `([\s\S]*?)`;/)[1];
  const vm = require("node:vm");
  const make = (tagName, rect, more = {}) => ({ tagName, type: "text", contains: () => false, clientLeft: 0, clientTop: 0, ...more,
    getBoundingClientRect: () => ({ left: rect[0], top: rect[1], width: rect[2], height: rect[3], right: rect[0] + rect[2], bottom: rect[1] + rect[3] }) });
  const root = (els, over = null) => ({ querySelectorAll: (q) => (q === "*" ? els : els.filter((e) => /^(INPUT|TEXTAREA)$/.test(e.tagName))),
    elementFromPoint: (x, y) => [over, ...els].filter(Boolean).find((e) => { const r = e.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; }) || null });
  const view = { innerWidth: 390, innerHeight: 700 };
  const run = (document) => JSON.parse(JSON.stringify(vm.runInNewContext(expr.replace("look(document, window, 0, 0)", "look(document, view, 0, 0)"), { document, view, screenX: 0, screenY: 0, innerWidth: 390, innerHeight: 700, outerWidth: 390, outerHeight: 785 })));
  const els = [
    make("INPUT", [10, 20, 200, 30], { labels: [make("LABEL", [10, 2, 80, 14])] }),
    make("INPUT", [10, 60, 20, 20], { type: "checkbox" }),
    make("TEXTAREA", [10, 90, 300, 80]),
    make("INPUT", [10, 200, 200, 30], { disabled: true }),
    make("INPUT", [10, 2000, 200, 30]),
    make("X-BOX", [10, 240, 200, 30], { shadowRoot: root([make("INPUT", [10, 240, 200, 30])]) }),
    make("IFRAME", [10, 300, 300, 60], { contentDocument: root([make("INPUT", [5, 5, 100, 30])]), contentWindow: view }),
  ];
  let got = run(root(els));
  assert.deepEqual(got.rects, [[10, 20, 200, 30], [10, 2, 80, 14], [10, 90, 300, 80], [10, 240, 200, 30], [15, 305, 100, 30]]);
  assert.equal(got.framed, false); assert.equal(got.bars, 85);
  got = run(root(els.slice(0, 1), make("DIV", [0, 0, 390, 700])));
  assert.deepEqual(got.rects, [], "under a window of the page's own");
  got = run(root(els.slice(0, 1), make("SPAN", [20, 25, 60, 20])));
  assert.equal(got.rects.length, 2, "words drawn over the box are part of it");
  got = run(root([make("IFRAME", [10, 300, 300, 60], { get contentDocument() { return null; } })]));
  assert.equal(got.framed, true, "another site's frame is asked itself");

  // Another site's frame: its boxes, where the page says the frame stands.
  const code = agent.slice(agent.indexOf("async function framedRects(tab) {"), agent.indexOf('app.get("/desktop/editables"'));
  const box = { EDITABLE_RECTS: "", cdpTargets: async () => [{ type: "page" }, { type: "iframe", id: "F1", webSocketDebuggerUrl: "one" }, { type: "iframe", id: "F2", webSocketDebuggerUrl: "gone" }],
    cdpCall: async (url) => { if (url === "gone") throw new Error("closed"); return { result: { value: { rects: [[5, 5, 100, 30], [5, 500, 100, 30]] } } }; },
    cdpTalk: async (url, talk) => talk(async (method, params) => { if (method === "DOM.getFrameOwner") assert.equal(params.frameId, "F1"); return { backendNodeId: 1, object: { objectId: "o" }, result: { value: [20, 300, 340, 90] } }; }) };
  vm.runInNewContext(code + "this.run = framedRects;", box);
  assert.deepEqual(JSON.parse(JSON.stringify(await box.run({ webSocketDebuggerUrl: "page" }))), [[25, 305, 100, 30]], "one that closed meanwhile is left out");
});

// On a phone the "i" beside the status was a copy of the title's, made with
// cloneNode: it looked the same and did nothing when tapped. The phone now
// shows the title and its own i.
test("the phone's i is the title's own", () => {
  assert.match(page, /<span class="mon-title-line">[\s\S]{0,600}<span>Sandbox computer<span data-info="/);
  assert.doesNotMatch(page, /cloneNode\(true\);\n\s+copy\.classList/);
});

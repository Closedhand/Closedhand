const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const dashboard = fs.readFileSync(path.join(root, 'webapp/views/dashboard.html'), 'utf8');
const index = fs.readFileSync(path.join(root, 'webapp/views/index.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'webapp/server.js'), 'utf8');
function section(source, start, end) {
  const from = source.indexOf(start);
  assert.ok(from >= 0, start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, end);
  return source.slice(from, to);
}
function ui(data, ok = true) {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, {
      innerHTML: '', textContent: '', style: {}, value: '',
      classList: { contains: () => false, add() {}, remove() {} },
    });
    return nodes.get(id);
  };
  const context = vm.createContext({
    // The dashboard's steps (in-place.js) are tested on their own.
    inPlace: { open() {}, back() {}, forget() {}, leave() {}, isOpen: () => false }, closeAppleModal() {},
    window: {}, document: { getElementById: get, querySelector: () => null },
    fetch: async () => ({ ok, json: async () => data }),
  });
  vm.runInContext(section(dashboard, '    async function loadBridgeStatus()', '    function toggleBridgeUnfurl()'), context);
  vm.runInContext(section(dashboard, '    async function openAppleModal()', '    function closeAppleModal()'), context);
  vm.runInContext(section(index, 'async function readMacAccessStatus()', 'function checkBridgeStatus()'), context);
  return { context, get };
}

// The computer at the top of the web chat says the Mac is connected and what
// Closedhand may use there, and the menu bar's fist changes it: a Mac access
// tile on the dashboard only said so again, with nothing to do.
test('Closedhand for Mac has no Mac access tile, nor a link to one, in any state', async () => {
  for (const status of ['connected', 'reconnecting', 'not_paired']) {
    const { context, get } = ui({ desktop: true, status });
    await context.loadBridgeStatus();
    assert.equal(get('bridge-standalone-card').innerHTML || '', '');
    assert.equal(get('apple-local-section').style.display, 'none');
    await context.openAppleModal();
    assert.equal(get('apple-step-desktop').style.display, 'block');
    assert.equal(get('apple-step-setup').style.display, 'none');
  }
  assert.match(index, /sheet\.querySelectorAll\('\.device-settings'\)\.forEach\(function \(el\) \{ el\.style\.display = data\.desktop \|\| data\.pc \? 'none' : ''; \}\);/);
  assert.match(index, /<button type="button" class="device-settings" onclick="closeDeviceSheet\(\); openDashSlide\('#bridge'\)">Mac access settings<\/button>/, 'kept where Bridge is paired from the dashboard');
});

test('Docker keeps Bridge setup and disconnect, without invented permission states', async () => {
  for (const desktop of [false, undefined]) {
    const setup = ui({ desktop, status: 'not_paired' });
    await setup.context.loadBridgeStatus();
    assert.match(setup.get('bridge-standalone-card').innerHTML, /Set up &#/);
    await setup.context.openAppleModal();
    assert.equal(setup.get('apple-step-setup').style.display, 'block');
    const paired = ui({ desktop, status: 'reconnecting' });
    await paired.context.loadBridgeStatus();
    const html = paired.get('bridge-standalone-card').innerHTML;
    assert.match(html, /Reconnecting/);
    assert.match(html, /disconnectBridge/);
    assert.doesNotMatch(html, />Connected<|>Shared</);
  }
});

test('a Bridge too old to connect says to update it, with the download, and can still be disconnected', async () => {
  const { context, get } = ui({ desktop: false, status: 'outdated' });
  await context.loadBridgeStatus();
  const html = get('bridge-standalone-card').innerHTML;
  assert.match(html, />Update Bridge</);
  assert.match(html, /Closedhand Bridge on your Mac is out of date/);
  assert.match(html, /href="\/download\/ClosedHandBridge\.dmg" download/);
  assert.match(html, /disconnectBridge/);
  assert.doesNotMatch(html, />Connected<|Reconnecting/);
});

test('a failed status check never opens the Bridge installation steps', async () => {
  const { context, get } = ui({ desktop: true, status: 'unavailable' }, false);
  await context.openAppleModal();
  assert.equal(get('apple-step-setup').style.display, 'none');
  assert.match(get('apple-error').textContent, /Could not check/);
  const state = await context.readMacAccessStatus();
  assert.equal(state.desktop, true);
  assert.equal(context.macAccessHelp(state).setup, undefined);
});

test('file errors show recovery for existing access and setup only for an unpaired Bridge', () => {
  // File Search's notice (macAccessNotice) when a Mac folder cannot be read.
  const context = vm.createContext({ BRIDGE_PITCH: 'Closedhand Bridge gives your assistant access to the Mac it runs on.' });
  vm.runInContext(section(index, 'function macAccessHelp(data)', 'function macAccessNotice(data)'), context);
  for (const data of [
    { desktop: true, status: 'not_paired' },
    { desktop: true, status: 'connected' },
    { desktop: false, status: 'connected' },
    { desktop: false, status: 'reconnecting' },
    { desktop: false, status: 'not_paired' },
    { status: 'unavailable' },
  ]) {
    const help = context.macAccessHelp(data);
    assert.equal(!!help.setup, !data.desktop && data.status === 'not_paired', JSON.stringify(data));
    assert.ok(help.title && help.text, JSON.stringify(data));
  }
  assert.match(index, /\+ \(data\.pc \? '' : '<button class="bridge-cta-pair" onclick="ragCloseModal\(\);openDashSlide\(\\'#bridge\\'\)">Mac access settings<\/button>'\) \+ '<\/div>';/, 'setup itself is on the dashboard');
});

test('status distinguishes live connections, missing pairings and database failures', async () => {
  const source = section(server, 'app.get("/api/bridge/status",', '// Disconnect bridge');
  for (const desktop of [false, true]) {
    for (const scenario of ['missing', 'live', 'reconnecting', 'error', 'outdated']) {
      let handler, body, code = 200;
      const query = {
        select() { return this; }, eq() { return this; },
        async single() {
          if (scenario === 'error') return { error: { code: '08006' } };
          if (scenario === 'missing') return { data: null, error: { code: 'PGRST116' } };
          return { data: { status: 'connected' } };
        },
      };
      vm.runInNewContext(source, {
        app: { get(_route, fn) { handler = fn; } },
        process: { env: desktop ? { CLOSEDHAND_DESKTOP: '1' } : {} },
        getUserIdFromRequest: () => 'test',
        supabase: { from: () => query },
        bridgeConnections: new Map(scenario === 'live' ? [['user:test', { readyState: 1, bridgeAccess: { device: 'Mira\u2019s MacBook Air', allowed: { calendar: true, files: false } } }]] : []),
        bridgeDevices: new Map([['test', 'Mira\u2019s MacBook Air']]),
        // A Bridge too old to connect tried lately (scripts/test-bridge-handshake.js).
        bridgeOutdated: new Map(scenario === 'outdated' ? [['test', Date.now()]] : []),
      });
      await handler({}, { status(n) { code = n; return this; }, json(value) { body = value; } });
      assert.equal(body.status, { missing: 'not_paired', live: 'connected', reconnecting: 'reconnecting', error: 'unavailable', outdated: 'outdated' }[scenario]);
      assert.equal(code, scenario === 'error' ? 503 : 200);
      if (source.includes('CLOSEDHAND_DESKTOP')) assert.equal(body.desktop, desktop);
      // Its name, and while it is connected what it allows (scripts/test-mac-access-icon.js).
      if (scenario === 'live' || scenario === 'reconnecting') assert.equal(body.device, 'Mira\u2019s MacBook Air');
      assert.deepEqual(body.allowed, scenario === 'live' ? { calendar: true, files: false } : undefined);
    }
  }
});

test('a Bridge pairing code lasts ten minutes on the Mac and on the dashboard', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'server.js'), 'utf8');
  assert.match(server, /const BRIDGE_PAIR_CODE_MS = 10 \* 60 \* 1000;/);
  assert.match(server, /ws\.bridgeCodeAt = Date\.now\(\);/, 'when the Mac offered its code');
  assert.match(server, /if \(key\.startsWith\("user:"\) \|\| !ws\.bridgeCodeAt \|\| Date\.now\(\) - ws\.bridgeCodeAt <= BRIDGE_PAIR_CODE_MS\) continue;\n\s*bridgeConnections\.delete\(key\);/, 'a code shown too long stops working');
  assert.match(server, /ws\.send\(JSON\.stringify\(\{ type: "error", message: "That pairing code ran out\. Pair again for a new one\." \}\)\)/, 'and the Bridge app starts over');
  assert.match(server, /if \(Date\.now\(\) - Date\.parse\(row\.paired_at \|\| 0\) > BRIDGE_PAIR_CODE_MS\) \{\n\s*const \{ error: expireError \} = await supabase\.from\("user_bridges"\)\.delete\(\)\.eq\("user_id", row\.user_id\)\.eq\("status", "pending_pair"\);/, 'a request typed on the dashboard waits ten minutes, not forever');
  const swift = fs.readFileSync(path.join(__dirname, '..', 'bridge-app', 'Sources', 'BridgeManager.swift'), 'utf8');
  assert.match(swift, /case "error":[\s\S]{0,200}pairingCode = ""/, 'the Mac app clears its code on "error"');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'bridge-server.js'), 'utf8'), /Date\.now\(\) - entry\.timestamp <= 10 \* 60 \* 1000/);
});

test('Mac access settings are offered only where there is a Mac to reach: Closedhand for Mac, Docker on a Mac, or a Mac already paired', () => {
  assert.match(dashboard, /var reachable = !!\(data\.desktop \|\| data\.mac \|\| \(data\.status !== 'not_paired' && data\.status !== 'unavailable'\)\);\n[\s\S]*?if \(!reachable\) macCard\.style\.display = 'none';/, 'the dashboard holds the same rule');
  assert.match(server, /const mac = desktop \|\| process\.env\.CLOSEDHAND_ON_MAC === "1";/);
  assert.equal((server.match(/desktop, mac[,}\s]/g) || []).length, 4, 'every answer says whether it runs on a Mac');
  const install = fs.readFileSync(path.join(root, 'install.sh'), 'utf8');
  assert.match(install, /\[ "\$\(uname -s 2>\/dev\/null\)" != "Darwin" \] \|\| echo 'CLOSEDHAND_ON_MAC=1'; \} > \.env\.tmp/);
  assert.doesNotMatch(index, /bridgeCta|bridgeFeatureCard|bridgeConnectPill|feat-card|monLocalWrap|macReachable/, 'the Bridge prompts with no page behind them are gone, and the Local computer panel with them');
});

test('a move leaves a Bridge pairing behind: Bridge reaches Closedhand on its own Mac, which stops running it', () => {
  const move = fs.readFileSync(path.join(root, 'webapp/move.js'), 'utf8');
  assert.match(move, /const LEFT_BEHIND = new Set\(\["dashboard_sessions", "schema_migrations", "user_bridges"\]\);/);
});

// The menu in the menu bar (2026-12-01): five "Running" rows for Closedhand's
// parts were data nobody acts on, and "Calendar" or "Contacts" could as well
// have meant the Google ones connected in the dashboard. One line now says
// whether Closedhand runs, naming a part only when it doesn't; the switches
// sit under "What Closedhand can use on this Mac", in two groups, by plain names.
test("the menu says in one line whether Closedhand runs, and what it may use on this Mac", () => {
  const fs = require("node:fs"), path = require("node:path");
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const menu = read("desktop/Sources/ClosedHand/MenuView.swift");
  const shared = read("bridge-app/Sources/MenuBarView.swift");
  const mac = read("bridge-app/Sources/BridgeManager.swift");
  assert.doesNotMatch(menu, /Running here|row\("Database"/, "no list of parts");
  assert.match(menu, /let now = MenuStatus\.of\(database: stack\.database, bot: stack\.bot, web: stack\.web, agent: stack\.agent, macAccess: bridge\.isConnected\)/);
  // All well is a green dot and "Running" beside the name, and nothing more
  // to read; a line under them only when a part is not running (2026-12-04).
  assert.match(menu, /return MenuStatus\(word: "Running", line: nil, colour: \.green\)/);
  assert.match(menu, /Text\("Closedhand"\)\.font\(\.headline\)\n\s+Spacer\(\)\n[\s\S]{0,220}StatusDot\(colour: now\.colour\)\n\s+Text\(inMacLanguage\(now\.word\)\)\.font\(\.caption\)\.foregroundColor\(\.secondary\)/);
  assert.match(menu, /if let line = now\.line \{/);
  assert.ok(!menu.includes('"Closedhand is running'), 'no line to say all is well');
  assert.match(menu, /if case \.failed = database \{ return MenuStatus\(word: "Stopped", line: "Closedhand could not start\. Quit and open it again\.", colour: \.red\) \}/, "a database that could not start waits for Closedhand to be opened again");
  assert.match(menu, /case \.failed: return MenuStatus\(word: "Restarting", line: "\\\(name\) stopped and is starting again by itself\.", colour: \.orange\)/, "any other part restarts by itself (Supervisor launch)");
  assert.match(menu, /\("Closedhand", bot\), \("The dashboard", web\), \("The sandbox computer", agent\)/);
  // The dot rings out once as the menu opens and as it changes, never on a loop.
  assert.match(menu, /\.onAppear\(perform: pulse\)\n\s+\.onChange\(of: colour\) \{ pulse\(\) \}/);
  assert.doesNotMatch(menu, /repeatForever/);
  // Open Closedhand is the one action up there: bolder, with the arrow of a page that opens.
  assert.match(menu, /Text\("Open Closedhand"\)\.font\(\.system\(size: 13, weight: \.semibold\)\)\n\s+Spacer\(\)\n\s+Image\(systemName: "arrow\.up\.right"\)/);
  assert.match(shared, /SectionLabel\(text: "What Closedhand can use on this Mac"\)\n\s+GroupLabel\(text: "Mac apps"\)/, "this Mac, its apps: never a line naming the dashboard, which read as one on this Mac");
  assert.doesNotMatch(shared, /connected in the dashboard/);
  assert.match(shared, /GroupLabel\(text: "Mac apps"\)\n\s+macApp\("Calendar"[\s\S]*?GroupLabel\(text: "Control"\)\n\s+macApp\("See the screen"[\s\S]{0,120}control\("Use apps", icon: "hand\.tap\.fill", \.appControl\)/);
  // A Control switch goes on as the others do: turning it on is the yes, and
  // macOS asks next. A Cancel and Allow of the menu's own before macOS's was
  // one more press that said nothing new; an alert closed the menu with it.
  assert.doesNotMatch(shared, /\.alert\(/);
  assert.doesNotMatch(shared, /Button\("Allow"\)|Button\("Cancel"\)|asking == /);
  assert.match(shared, /AppToggleRow\(title: title, icon: icon, isOn: Binding\(get: \{ value\(kind\) \}, set: \{ on in\n\s+let files = bridge\.shareFiles\n\s+set\(kind, on\)\n\s+if on \{\n\s+askMacOS\(kind\)/);
  for (const f of [menu, shared]) {
    assert.match(f, /AppToggleRow\(title: "Keep Mac awake"/);
    assert.match(f, /AppToggleRow\(title: "Launch at login"/);
  }
  for (const [name, f] of [["MenuView", menu], ["MenuBarView", shared], ["BridgeManager", mac]]) {
    assert.doesNotMatch(f, /"(Screen Vision|App Control|What Closedhand can use|Keep Mac Awake|Launch at Login|Fix App Permissions)"/, name + " keeps no old name");
    assert.doesNotMatch(f, /needs App Control|Screen Vision is switched off|App Control is switched off/, name + " says the switch by its name");
  }
  // The web chat and setup name the switches as the menu does.
  for (const name of ['webapp/views/index.html', 'webapp/views/setup.html']) {
    const f = fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
    assert.doesNotMatch(f, /Screen Vision|App Control|Keep Mac Awake/, name + " keeps no old name");
  }
  assert.doesNotMatch(shared, /If Closedhand Bridge isn't listed/, "the hint names the app it is in");
});

// macOS's own permissions (2026-12-04, report 00de1366): the switches showed on
// while Accessibility and Screen Recording were off, nothing asked macOS when a
// switch went on, and a task that needed one opened System Settings with no
// word and waited 30 seconds, past the request's limit, so Closedhand only
// heard "timed out". Now turning a switch on asks macOS there and then, a
// switch macOS hasn't allowed says what to do under itself, and a task told no
// says so at once.
test("turning a Mac switch on asks macOS there and then, and a no is said in the menu and to the task, never a silent wait", () => {
  const fs = require("node:fs"), path = require("node:path");
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const perms = read("bridge-app/Sources/Bridges/MacPermissions.swift");
  const menu = read("bridge-app/Sources/MenuBarView.swift");
  const mac = read("bridge-app/Sources/BridgeManager.swift");
  // Both apps have it: the Mac app reads the Bridges folder through a link.
  assert.equal(fs.realpathSync(path.join(__dirname, "..", "desktop/Sources/ClosedHand/Bridge/Bridges/MacPermissions.swift")), fs.realpathSync(path.join(__dirname, "..", "bridge-app/Sources/Bridges/MacPermissions.swift")));
  // Read without a popup.
  assert.match(perms, /case \.screen: return CGPreflightScreenCaptureAccess\(\) \? \.allowed : \.off/);
  assert.match(perms, /case \.accessibility: return AXIsProcessTrusted\(\) \? \.allowed : \.off/);
  assert.match(perms, /case \.calendar: return MacPermission\.events\(EKEventStore\.authorizationStatus\(for: \.event\)\)/);
  // Asked: macOS's popup when never asked, else the right page; the screen and
  // app control put the app in macOS's list first, so it is there to turn on.
  assert.match(perms, /guard state == \.notAsked else \{ openSettings\(\); return \}/);
  assert.match(perms, /_ = CGRequestScreenCaptureAccess\(\)\n\s+openSettings\(\)/);
  assert.match(perms, /_ = AXIsProcessTrustedWithOptions\(\[kAXTrustedCheckOptionPrompt\.takeUnretainedValue\(\) as String: true\] as CFDictionary\)\n\s+openSettings\(\)/);
  assert.match(perms, /AEDeterminePermissionToAutomateTarget\(target\.aeDesc, AEEventClass\(typeWildCard\), AEEventID\(typeWildCard\), true\)/, "Notes and a browser: macOS's control popup, off the main thread");
  assert.match(perms, /for folder in \["Desktop", "Documents", "Downloads"\]/);
  // The menu: on asks, every switch alike; a line under a switch macOS hasn't allowed.
  assert.match(menu, /isOn\.wrappedValue = on\n\s+if on \{ permission\.ask\(\) \}/);
  // Notes and Terminal, the switch's own app: opened hidden to be asked about
  // when not open, and closed again; a command opening a Terminal window once
  // brought macOS's popup in the middle of the task.
  assert.match(menu, /if on \{ MacPermission\.askToControl\(\["com\.apple\.Notes"\], opening: true\) \}/);
  assert.match(menu, /case \.appControl: MacPermission\.accessibility\.ask\(\)\n\s+case \.files: MacPermission\.askForFolders\(\)\n\s+case \.browser: MacPermission\.askToControl\(\["com\.google\.Chrome", "com\.apple\.Safari"\]\)\n\s+case \.terminal:\n\s+MacPermission\.askToControl\(\["com\.apple\.Terminal"\], opening: true\)\n\s+MacPermission\.askForFolders\(\)/);
  // Terminal includes Files: a command reaches the same files, so Terminal
  // going on turns Files on, greyed while Terminal is on and left on after it;
  // turning Terminal on asks about the folders too, one macOS popup after
  // another.
  assert.match(mac, /@Published var shareFiles = false \{ didSet \{ keep\(\) \} \}/);
  assert.match(mac, /@Published var shareShell = false \{ didSet \{ if shareShell && !shareFiles \{ shareFiles = true \}; keep\(\) \} \}/);
  assert.ok((mac.match(/guard shareFiles else/g) || []).length >= 10);
  assert.match(mac, /"files": shareFiles,/);
  assert.doesNotMatch(menu, /filesAllowed|Included with Terminal/);
  assert.match(menu, /if kind == \.terminal && !files \{ say\("Turned on with Terminal\.", under: \.files\) \}/, "said under Files only when Terminal turned it on");
  assert.match(menu, /let greyed = kind == \.files && bridge\.shareShell\n/);
  assert.match(menu, /\}\)\)\n\s+\.disabled\(greyed\)\n\s+\.overlay \{\n\s+if greyed \{ Color\.clear\.contentShape\(Rectangle\(\)\)\.onTapGesture \{ say\("Terminal needs Files on\.", under: \.files\) \} \}/, "greyed, a press says why");
  assert.doesNotMatch(menu, /Turned off with Files/);
  assert.equal((perms.match(/inTurn\.async \{/g) || []).length, 2);
  assert.doesNotMatch(perms, /DispatchQueue\.global/);
  assert.match(perms, /let asking = opening \? bundleIDs : bundleIDs\.filter\(running\.contains\)/);
  assert.match(perms, /let opened = running\.contains\(id\) \? nil : openHidden\(id\)[\s\S]*AEDeterminePermissionToAutomateTarget[^\n]*\n\s+opened\?\.terminate\(\)/, "what was opened to ask is closed again");
  assert.match(perms, /config\.activates = false\n\s+config\.hides = true/);
  assert.match(menu, /if on, let state = states\[permission\], state != \.allowed \{/);
  assert.match(menu, /Button\(said\.button\) \{ permission\.ask\(\) \}/);
  assert.match(menu, /private let tick = Timer\.publish\(every: 1, on: \.main, in: \.common\)\.autoconnect\(\)/, "the line goes the moment macOS allows it");
  // As a Control switch goes on, a line under it says for a moment what
  // Closedhand can now do, in the menu's own type; a tooltip read as an old
  // web page, so the menus have none.
  const now = menu.match(/var now: String \{[\s\S]*?\n {8}\}/)[0];
  assert.equal((now.match(/return "Closedhand can now [^"]{1,24}\."/g) || []).length, 4, "one line each in the menu");
  assert.match(menu, /if kind != \.appControl \|\| states\[\.accessibility\] == \.allowed \{ say\(kind\.now, under: kind\) \}/, "Use apps keeps its Accessibility line while macOS hasn't allowed it");
  assert.match(menu, /DispatchQueue\.main\.asyncAfter\(deadline: \.now\(\) \+ 4\) \{\n\s+if said\[kind\] == line \{ said\[kind\] = nil \}/);
  for (const f of [menu, read("desktop/Sources/ClosedHand/MenuView.swift")]) assert.doesNotMatch(f, /\.help\(/);
  assert.match(perms, /If macOS offers Quit & Reopen, choose it\./);
  // A task told no hears at once what to do; nothing opens System Settings or waits.
  assert.match(mac, /if let permission = needs\(action\), permission\.state != \.allowed \{ return \["error": permission\.missing\] \}\n\s+switch action \{/);
  assert.match(mac, /if action\.hasPrefix\("ax\."\) \|\| action\.hasPrefix\("input\."\) \|\| action == "shell\.session_type_to" \{ return unrestrictedMode \? \.accessibility : nil \}/);
  assert.match(perms, /Nothing was tried\. The person can turn it on from \\\(app\)'s menu in the menu bar, where a button opens that page\./);
  for (const f of fs.readdirSync(path.join(__dirname, "..", "bridge-app/Sources/Bridges")).filter((f) => f !== "MacPermissions.swift")) {
    const src = read("bridge-app/Sources/Bridges/" + f);
    assert.doesNotMatch(src, /Privacy_(Accessibility|ScreenCapture|Reminders|Contacts|Calendars)|within 30 seconds/, f + ": no System Settings opened mid-task, no wait");
  }
  assert.match(read("bridge-app/Sources/Bridges/CalendarBridge.swift"), /guard let events = eventKitEvents\(daysBack: daysBack, daysAhead: daysAhead\) else \{ return \["error": MacPermission\.calendar\.missing\] \}/, "a no is never an empty calendar");
  // The web chat's list: on while macOS says no shows as not allowed.
  assert.match(mac, /"screen": shareScreen && macOS\(\.screen\), "appControl": unrestrictedMode && macOS\(\.accessibility\),/);
  // The old Fix row, never fed a permission, is gone.
  assert.doesNotMatch(menu, /PermissionState|handlePermissionFix/);
});

// Answering macOS's popup is a click in another app, which closed the menu, so
// the switch was seen taking the answer only on opening the menu again. Now a
// click on the popup leaves the menu open, and any other click outside still
// closes it, so a popup that slips out of sight never leaves it stuck open.
test("a click on macOS's popup leaves the menu open, and any other click closes it as before", () => {
  const fs = require("node:fs"), path = require("node:path");
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const panel = read("bridge-app/Sources/Bridges/MenuPanel.swift");
  const perms = read("bridge-app/Sources/Bridges/MacPermissions.swift");
  // Both apps have it, installed at launch, before the panel first opens.
  assert.equal(fs.realpathSync(path.join(__dirname, "..", "desktop/Sources/ClosedHand/Bridge/Bridges/MenuPanel.swift")), fs.realpathSync(path.join(__dirname, "..", "bridge-app/Sources/Bridges/MenuPanel.swift")));
  for (const f of ["desktop/Sources/ClosedHand/ClosedHandApp.swift", "bridge-app/Sources/ClosedHandBridgeApp.swift"])
    assert.match(read(f), /NSApp\.setActivationPolicy\(\.accessory\)\n\s+MenuPanel\.install\(\)/, f);
  // The panel's own click monitor, deaf only to a click on the popup: a window
  // of another app's, under the pointer, that came after the asking began.
  assert.match(panel, /method_exchangeImplementations\(global, held\)/);
  assert.match(panel, /if !MenuPanel\.onPopup\(\) \{ handler\(event\) \}/);
  assert.match(panel, /if waiting == 0 \{ before = Set\(windows\(\)\.compactMap \{ \$0\[kCGWindowNumber as String\] as\? Int \}\) \}/);
  assert.match(panel, /guard waiting > 0, let primary = NSScreen\.screens\.first else \{ return false \}/);
  assert.match(panel, /!before\.contains\(number\),\n\s+info\[kCGWindowOwnerPID as String\] as\? pid_t != mine,/);
  assert.match(panel, /return bounds\.contains\(point\)/);
  assert.match(panel, /static func release\(\) \{ DispatchQueue\.main\.async \{ waiting -= 1 \} \}/, "counted on the main thread, where the monitor runs");
  // Each popup ask holds it until macOS has the answer.
  assert.match(perms, /MenuPanel\.hold\(\)\n\s+Task \{[\s\S]*?requestAccess\(for: \.contacts\)\n\s+\}\n\s+MenuPanel\.release\(\)/, "Calendar, Reminders, Contacts");
  assert.match(perms, /guard !asking\.isEmpty else \{ return \}\n\s+MenuPanel\.hold\(\)[\s\S]*?for id in asking \{[\s\S]*?AEDeterminePermissionToAutomateTarget[\s\S]*?\}\n\s+MenuPanel\.release\(\)/, "Notes and browsers, one popup at a time");
  assert.match(perms, /MenuPanel\.hold\(\)\n\s+inTurn\.async \{[\s\S]*?contentsOfDirectory\(atPath: home\.appendingPathComponent\(folder\)\.path\)\n\s+\}\n\s+MenuPanel\.release\(\)/, "folders");
  // System Settings is not a popup: the person goes there, and the menu closes as usual.
  assert.equal((perms.match(/MenuPanel\.hold\(\)/g) || []).length, 3);
  assert.equal((perms.match(/MenuPanel\.release\(\)/g) || []).length, 3);
});

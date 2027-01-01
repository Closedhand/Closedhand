// A web chat message's record says what happened to it: complete once the
// turn answered it (or handed it to a background run), error only when the
// turn failed. It used to stay at processing, so the clean-up at every restart
// marked each answered message as an error.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ws = fs.readFileSync(path.join(__dirname, "../lib/web-chat-ws.js"), "utf8");

test("the message's status follows its turn", () => {
  assert.match(ws, /status: "processing",\n  \}\)\.select\("id"\)\.single\(\)/);
  assert.match(ws, /await userStore\.save\(\);\n\s*settle\("complete"\);/);
  assert.match(ws, /console\.error\("\[WebChat\] ask error:", err\.message\);\n\s*settle\("error"\);/);
});

test("the working spark is drawn, not swapped character by character: it grows points as the wait goes on, keeps in step across redraws, and its box never moves the line", () => {
  const page = require("fs").readFileSync(require("path").join(__dirname, "../webapp/views/index.html"), "utf8");
  // No character cycling left (a phone drew some of those symbols as emoji).
  assert.doesNotMatch(page, /_spinnerChars/);
  const start = page.indexOf("  var SPARK_LONG_MS");
  const box = { Date: { now: () => 10000 }, typingStartTime: 9000 };
  require("node:vm").runInNewContext(page.slice(start, page.indexOf("\n  }\n", page.indexOf("function sparkHtml", start)) + 4) + "\nthis.spark = sparkHtml;", box);
  const early = box.spark();
  assert.equal((early.match(/class="ray( minor)?"/g) || []).length, 8, "eight rays");
  assert.equal((early.match(/class="ray minor"/g) || []).length, 4, "four of them between, grown in later");
  assert.match(early, /class="spark"/, "not yet a long wait");
  assert.match(early, /--w:-400ms;--t:-10000ms/, "in step with the clock, not restarted by a redraw");
  assert.match(box.spark(true), /class="spark long"/, "a task's line has it whole from the start");
  box.typingStartTime = 5000;
  assert.match(box.spark(), /class="spark long"/, "past 2.5 s the points between grow in");
  assert.match(page, /\.spark\.long \.ray\.minor \{ opacity: 1; scale: 0\.72; \}/);
  assert.match(page, /\.tl-spinner \{\n    display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;\n    width: 1rem; height: 1\.125rem;/);
  assert.match(page, /@media \(prefers-reduced-motion: reduce\) \{ \.spark \.rays, \.spark \.ray \{ animation: none; \}/, "still for anyone who asks for less motion");
});

// The steps' timeline: one thread through the middle of every dot and of the
// spinner (it sat a few pixels right of them), the same step done again as
// one line with how many, no small-capital DONE, a dead end said quietly
// (in red, every "not found" looked like something broken).
test("the timeline's line runs through every dot and the spinner, and repeated steps are one line", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  const rem = (re) => Number(page.match(re)[1]);
  const pad = rem(/\.timeline \{\n\s*position: relative;\n\s*padding-left: ([\d.]+)rem;/);
  const line = rem(/\.timeline::before \{[^}]*left: calc\(([\d.]+)rem - 0\.5px\);/);
  const dot = page.match(/\.tl-dot \{\n\s*width: ([\d.]+)rem;[\s\S]*?margin-left: (-[\d.]+)rem;/);
  const spin = page.match(/\.tl-spinner \{[^}]*width: ([\d.]+)rem;[^}]*margin-left: (-[\d.]+)rem;/);
  assert.equal(pad + Number(dot[2]) + Number(dot[1]) / 2, line, "each dot's middle is on the line");
  assert.equal(pad + Number(spin[2]) + Number(spin[1]) / 2, line, "and the spinner's");
  assert.doesNotMatch(page, /tl-badge|'Done'<\/span>/, "no DONE badge");
  const start = page.indexOf("  function renderActivityFeed(events) {");
  const area = { innerHTML: "", querySelector: () => null };
  const box = { document: { getElementById: () => area }, window: { innerWidth: 1200 }, Date, Object, startSpinner() {}, sparkHtml: () => "*", _spinnerInterval: null, clearInterval() {} };
  require("node:vm").runInNewContext(page.slice(start, page.indexOf("\n  }\n", page.indexOf("    area.innerHTML = html;", start)) + 4)
    + page.slice(page.indexOf("  function formatElapsed(ms) {"), page.indexOf("  function escapeHtml(str) {"))
    + page.slice(page.indexOf("  function escapeHtml(str) {"), page.indexOf("\n  }\n", page.indexOf("  function escapeHtml(str) {")) + 4) + "\nthis.render = renderActivityFeed;", box);
  const step = (n, description, success = true, notFound = false) => [{ type: "tool_start", toolName: "t" + n, timestamp: n, description }, { type: "tool_end", toolName: "t" + n, timestamp: n + 1, description, success, notFound, elapsed: 1000 }];
  box.render([...step(1, "Searching data"), ...step(2, "Searching data"), ...step(3, "Searching data"), ...step(4, "Reading web pages", false), ...step(5, "Checking Google", false, true), { type: "thinking", timestamp: 9 }]);
  assert.equal((area.innerHTML.match(/class="tl-row"/g) || []).length, 3, "three of the same step are one line");
  assert.match(area.innerHTML, /Searching data <span class="tl-count">×3<\/span>/);
  assert.match(area.innerHTML, /<span class="tl-miss">Didn’t work<\/span>/);
  assert.match(area.innerHTML, /<div class="tl-dot missed"><\/div><div class="tl-body"><span class="tl-desc muted">Checking Google<\/span><span class="tl-miss">Not found<\/span>/);
  assert.doesNotMatch(page, /\.tl-miss \{[^}]*danger/, "a dead end is not red");
  const engine = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib", "engine.js"), "utf8");
  const NOT_FOUND = new RegExp(engine.match(/const NOT_FOUND = \/(.+)\/i;/)[1], "i");
  for (const e of ["Google API 404: Requested entity was not found.", "No completed run with that ID.", "Drive send failed: Google API 404", "Could not find attachment(s): x"]) assert.ok(NOT_FOUND.test(e), e);
  for (const e of ["Blocked: cannot make requests to private/internal addresses.", "Rate limit exceeded"]) assert.ok(!NOT_FOUND.test(e), e);
  // A step that went wrong for a reason the person can change says it.
  const { whyFailed } = require("../lib/status-feed");
  assert.equal(whyFailed("Terminal is switched off in the Closedhand menu in the menu bar."), "Terminal is off on the Mac");
  assert.equal(whyFailed("Typing into apps needs Use apps, which is switched off in the Closedhand menu in the menu bar."), "Use apps is off on the Mac");
  assert.equal(whyFailed('Sandbox exec failed: HTTP 503: {"error":"Free at least 5 GB of disk space to prepare the Workspace."}'), "Not enough disk space");
  assert.equal(whyFailed("Rate limit exceeded"), null);
  box.render([{ type: "tool_start", toolName: "t9", timestamp: 1, description: "Running a command" }, { type: "tool_end", toolName: "t9", timestamp: 2, description: "Running a command", success: false, why: "Terminal is off on the Mac", elapsed: 10 }, { type: "thinking", timestamp: 3 }]);
  assert.match(area.innerHTML, /Running a command<\/span><span class="tl-miss">Terminal is off on the Mac<\/span>/);
  assert.match(engine, /why: result\.error \? require\("\.\/status-feed"\)\.whyFailed\(result\.error\) : null/);
  assert.match(require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib", "status-feed.js"), "utf8"), /\.\.\.\(e\.why \? \{ why: e\.why \} : \{\}\),/);
});

// Scrolled up to read, the conversation stays put; what arrives shows on the
// arrow: a turning ring while Closedhand works, New message when a reply
// lands. Their own message, opening a conversation and the arrow go to the end.
test("reading above the end is never jolted down; the arrow says what is new below", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /function scrollToBottom\(force, smooth\) \{\n\s*if \(force !== true && !_atEnd\) return;/);
  assert.match(page, /_atEnd = messagesEl\.scrollHeight - messagesEl\.scrollTop - messagesEl\.clientHeight < 64;/);
  assert.match(page, /scrollToBottom\(role === 'user' && ts === undefined\);/, "their own message, just sent");
  assert.match(page, /setTimeout\(function \(\) \{ scrollToBottom\(true\); \}, ms\);/, "opening a conversation");
  assert.match(page, /id="scrollLatest" type="button" aria-label="Go to latest message"><span class="scroll-latest-text">New message<\/span>/);
  assert.match(page, /btn\.addEventListener\('click', function \(\) \{ scrollToBottom\(true, true\); \}\);/, "the arrow goes to the end");
  assert.match(page, /n\.classList\.contains\('message'\) && n\.classList\.contains\('bot'\) && !n\.classList\.contains\('writing'\)[^\n]*btn\.classList\.add\('fresh'\)/, "a reply landing while away");
  assert.match(page, /btn\.classList\.toggle\('working', away && !!messagesEl\.querySelector\('#typingIndicator\.visible, \.message\.bot\.writing, #statusArea \.timeline'\)\);/);
  assert.match(page, /\.scroll-latest\.working:not\(\.fresh\)::before \{[^}]*animation: latestTurn/);
  assert.match(page, /@media \(prefers-reduced-motion: reduce\) \{ \.scroll-latest, \.scroll-latest-text \{ transition: none; \}/);
});

// Only what is under the cursor scrolls: the empty page beside the conversation
// scrolls the conversation, while the chat box, the conversation and any other
// scroll area scroll alone (forwarding from them moved two things at once).
test("only what is under the cursor scrolls", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  const start = page.indexOf("function scrollsByItself(el)");
  assert.ok(start > 0);
  const end = page.indexOf("}, { passive: true });", start);
  const code = page.slice(start, end);
  assert.match(code, /if \(scrollsByItself\(e\.target\)\) return;\n\s*\/\/[^\n]*\n\s*messagesEl\.scrollTop \+=/);
  // Run the check on stand-ins for the page's pieces.
  const body = { tagName: "BODY" };
  const messagesEl = { tagName: "DIV", parentElement: body, oy: "auto" };
  const dockedInput = { tagName: "DIV", parentElement: body, oy: "visible" };
  const textarea = { tagName: "TEXTAREA", parentElement: { tagName: "DIV", parentElement: dockedInput, oy: "visible" }, oy: "auto" };
  const sendButton = { tagName: "BUTTON", parentElement: dockedInput, oy: "visible" };
  const bubble = { tagName: "DIV", parentElement: messagesEl, oy: "visible" };
  const sidebarRow = { tagName: "A", parentElement: { tagName: "NAV", parentElement: body, oy: "auto" }, oy: "visible" };
  const margin = { tagName: "MAIN", parentElement: body, oy: "visible" };
  const document = { body };
  const getComputedStyle = (el) => ({ overflowY: el.oy });
  const scrollsByItself = new Function("messagesEl", "dockedInput", "document", "getComputedStyle", code.slice(0, code.indexOf("\n  document.addEventListener")) + "\nreturn scrollsByItself;")(messagesEl, dockedInput, document, getComputedStyle);
  for (const [name, el] of Object.entries({ textarea, sendButton, bubble, sidebarRow })) assert.equal(scrollsByItself(el), true, name + " scrolls alone");
  assert.equal(scrollsByItself(margin), false, "the empty page scrolls the conversation");
});

// Something long, like a pasted page, opens the chat box further; its grip
// sizes it by hand; sending gives it back its own size.
test("the chat box opens for something long and sizes by hand", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /<button class="input-grip" id="inputGrip" type="button" aria-label="Resize the message box"/);
  assert.match(page, /\.docked-input textarea\.roomy \{ max-height: 45vh !important; \}/);
  assert.match(page, /@media \(max-width: 899px\) \{ \.docked-input textarea\.roomy \{ max-height: 30vh !important; \} \}/);
  assert.match(page, /\.docked-input textarea\.sized \{ max-height: none !important; \}/);
  assert.match(page, /input\.classList\.toggle\('roomy', docked && full > cap \+ 1\);/, "opens further only past its usual height");
  assert.match(page, /function fitInput\(\) \{\n\s*if \(userHeight\) return;/, "a size set by hand stays while typing");
  assert.match(page, /return \{ min: parseFloat\(getComputedStyle\(input\)\.minHeight\) \|\| 40, max: Math\.round\(vh \* 0\.75\) \};/);
  assert.match(page, /input\.value = '';\n\s*resetInputSize\(\);/, "sending resets it");
  assert.match(page, /grip\.addEventListener\('dblclick'/);
  assert.match(page, /new ResizeObserver\(function \(\) \{ if \(_atEnd && messagesEl\.clientHeight\) messagesEl\.scrollTop = messagesEl\.scrollHeight; update\(\); \}\)\.observe\(messagesEl\);/);
});

// A refresh comes back to where you were: the address keeps Chat, a project's
// conversation, Computers or File Search, and the dashboard at its tab, and
// the page opens it again on load before it starts writing the address.
test("a refresh comes back to the same conversation, tab and dashboard", () => {
  const fs = require("node:fs"), path = require("node:path");
  const page = fs.readFileSync(path.join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  const dash = fs.readFileSync(path.join(__dirname, "..", "webapp", "views", "dashboard.html"), "utf8");
  assert.match(page, /: b\.contains\('chat-active'\) \? \(_placeProject \? '#project\/' \+ _placeProject : '#chat'\) : '';/);
  assert.match(page, /_placeProject = projectId \|\| null;\n\s*rememberPlace\(\);/, "opening a conversation keeps it");
  assert.match(page, /function rememberPlace\(\) \{\n\s*if \(!_placeReady\) return;/, "nothing is written before the page has come back");
  assert.match(page, /if \(hash === '#chat'\) return function \(\) \{ window\.openConversation\(null\); \};\n\s*if \(m\) return function \(\) \{ window\.openConversation\(m\[1\]\); \};/);
  assert.match(page, /window\.addEventListener\('hashchange', function \(\) \{\n\s*if \(!_placeReady \|\| !isAuthenticated\) return;/, "the address changed by hand opens that place");
  assert.match(page, /\.then\(function\(conv\) \{\n\s*if \(mine !== _opening\) return;/, "only the latest conversation opened shows");
  assert.match(page, /dash = '\?dash=' \+ encodeURIComponent\(overlay\.classList\.contains\('account'\) \? '#account' : _dashTab \? '#' \+ _dashTab : '1'\);/);
  assert.match(dash, /window\.parent\.postMessage\(\{ type: 'dash-place', tab: tabName \}, location\.origin\)/, "the dashboard tells its tab");
  // The dashboard reopens from ?dash= as it does after a redirect, keeping the conversation after "#".
  assert.match(page, /\.replace\(\/\[\?&\]\$\/, ""\) \+ window\.location\.hash;/);
  assert.match(page, /var m = window\.location\.search\.match\(\/\[\?&\]dash=\(\[\^&\]\*\)\/\);/);
});

// One connection at a time: two calls close together each made one, both
// stayed open, and every reply showed twice.
test("the web chat keeps one connection, so nothing shows twice", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /if \(_connectingSince && Date\.now\(\) - _connectingSince < 10000\) return;\n\s*_connectingSince = Date\.now\(\);/);
  assert.match(page, /var ws = chatWs = new WebSocket\(chatUrl\.href\);/);
  assert.match(page, /ws\.onmessage = function\(event\) \{\n\s*if \(ws !== chatWs\) \{ try \{ ws\.close\(\); \} catch \(e\) \{\} return; \}/);
  assert.match(page, /ws\.onclose = function\(\) \{\n\s*if \(ws !== chatWs\) return;/);
  assert.doesNotMatch(page, /chatWs\.on(message|open|close) = function/);
});

// A turn's messages carry the conversation they belong to; a tab showing
// another conversation leaves them be (they showed in the open conversation,
// whichever it was).
test("a turn shows only in the conversation it belongs to", () => {
  const fs = require("node:fs"), path = require("node:path");
  const ws = fs.readFileSync(path.join(__dirname, "..", "lib", "web-chat-ws.js"), "utf8");
  const page = fs.readFileSync(path.join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  const turn = ws.slice(ws.indexOf("async function handleChatMessage("), ws.indexOf("// Send a message to all connected tabs"));
  assert.match(turn, /const toTurn = \(uid, data\) => sendToUser\(uid, \{ \.\.\.data, project: where \}\);/);
  assert.match(turn, /where = p\.id \|\| where;\n\s*sendToUser\(userId, \{ type: "in_project"/, "moving into a project moves the turn");
  assert.doesNotMatch(turn, /sendToUser\(userId, \{ type: "(typing|status|stream_start|stream_token|stream_reset|stream_end|message)"/, "every part of the turn is tagged");
  assert.match(page, /if \('project' in msg && \/\^\(typing\|status\|activity\|stream_start\|stream_token\|stream_reset\|stream_end\|message\)\$\/\.test\(msg\.type\) && \(msg\.project \|\| null\) !== \(_placeProject \|\| null\)\) \{/);
});

// The line saying the newer message comes first is saved before that message
// is, and after a reload it stood above it: it shows after the message.
test("'I'll answer your latest message first' shows after the message it answers", () => {
  const fs = require("node:fs"), path = require("node:path");
  const page = fs.readFileSync(path.join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib", "engine.js"), "utf8");
  assert.match(engine, /conversation\.push\(\{ role: "assistant", content: busyLine, busy: true \}\);/);
  const start = page.indexOf("function shownInThread(messages)");
  const end = page.indexOf("\n  }\n", start) + 4;
  const shownInThread = new Function(page.slice(start, end) + "\nreturn shownInThread;")();
  const line = "I'll answer your latest message first, then come back to the one before it.";
  const got = shownInThread([
    { role: "user", content: "first" },
    { role: "assistant", content: line, busy: true },
    { role: "user", content: "second" },
    { role: "assistant", content: "answer to second" },
    { role: "user", content: "third" },
    { role: "assistant", content: line },
    { role: "user", content: "fourth" },
  ]).map((m) => m.content);
  assert.deepEqual(got, ["first", "second", line, "answer to second", "third", "fourth", line]);
});

// The live line of work still running stays last: what arrives meanwhile
// goes above it, so it never reads as the finished result. A question asked
// while a task ran read as part of the task, and with the line at the foot of
// the conversation it still looked the same (2026-12-08): the line is kept
// just above the message box, apart from the conversation. Its words, and
// "Thinking" above it, are at reading strength: drawn faint under a glint,
// halved while a reply was worked on, and pulsing, they read as faded out
// behind a gradient (2026-12-08).
// Above the box it still read as part of the conversation; in the header,
// at the top of the page, it sat away from everything and a question looked
// unanswered (2026-12-08, 11:24 PM). It is drawn up from behind the message
// box: under the newest messages, and plainly work going on behind them.
test("a running live line is drawn up from behind the message box, apart from the conversation", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /function endOfThread\(\) \{ return typingEl; \}/);
  const before = [...page.matchAll(/messagesEl\.insertBefore\((\w+), (\w+)(?:\(\))?\)/g)].map((m) => m[1] + "->" + m[2]);
  assert.deepEqual(before.filter((x) => x.endsWith("->typingEl")), [], "nothing goes straight under the reply being worked on");
  assert.deepEqual([...page.matchAll(/messagesEl\.appendChild\((\w+)\)/g)], [], "nothing goes after the reply being worked on");
  assert.ok(before.filter((x) => x.endsWith("->endOfThread")).length >= 3, "messages, files and words being written go above it");
  assert.match(page, /var wasWriting = dropWriting\(\), lastBefore = endOfThread\(\)\.previousElementSibling;/);
  assert.match(page, /<div class="docked-input" id="dockedInput">\n[^\n]*\n\s*<div class="agent-lines" id="agentLines"><\/div>\n\s*<div class="input-box-wrap">/, "in the message box's place, just before the box");
  assert.match(page, /\.docked-input \.agent-lines \{ position: relative; z-index: 0;/);
  assert.match(page, /\.docked-input \.input-box-wrap \{ position: relative; z-index: 1; \}/, "the box in front of it");
  assert.match(page, /\.agent-lines \.agent-live \{ margin: 0 0 -0\.75rem;[^}]*border-bottom: 0;/, "tucked under the box's top edge");
  assert.match(page, /body:has\(#agentLines \.agent-live:not\(\.done\)\) \.agents-working \{ display: none !important; \}/, "the header's running count gives way to it, never both");
  assert.match(page, /'Ask anything while that runs…'/, "the box says the conversation goes on meanwhile");
  assert.match(page, /<button type="button" class="agent-live-open" onclick="openDashSlide\(\\'#agents\\'\)" title="Open Agents">/);
  assert.match(page, /agentLines\.appendChild\(line\);/);
  assert.match(page, /agentLines\.textContent = '';/, "a conversation switched to starts without another's line");
  assert.doesNotMatch(page, /\.agent-live[^{]*\{[^}]*opacity: 0\.5/, "the line is never dimmed");
  assert.match(page, /\.agent-live-text \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; color: rgba\(var\(--fg-rgb\), calc\(0\.86 \+ 0\.1204 \* var\(--ink-lift, 0\)\)\); \}/, "its words in solid ink, no gradient over them");
  // Read at the chat's small size, not a caption's: at 0.75rem it read as an aside, not as work going on (2026-12-09).
  assert.match(page, /\.agent-lines \.agent-live \{ margin: 0 0 -0\.75rem; padding: 0\.5rem 0\.5rem 1\.25rem 1rem; max-height: 4\.5rem; font-size: var\(--chat-text-sm\);/);
  assert.match(page, /\.tl-thinking-text \{ color: rgba\(var\(--fg-rgb\), calc\(0\.78 \+ 0\.1716 \* var\(--ink-lift, 0\)\)\); font-size: 0\.8125rem; \}/, "Thinking at reading strength, not pulsing");
  assert.doesNotMatch(page, /agentLiveGlint|tlShimmer/);
});

// Signing in on the sandbox computer meant leaving the conversation for the
// home page and finding the way back, and watching a task meant a second
// window (2026-12-08). A link to it, or Watch on a task's line while the task
// works there, opens it beside the conversation, as a page opens.
test("the sandbox computer opens beside the conversation, from a link or Watch", async () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  const block = page.slice(page.indexOf("  var _sandboxFor = null"), page.indexOf("  window.openSandbox = openSandbox;"));
  const still = page.slice(page.indexOf("  function besideStill()"), page.indexOf("\n", page.indexOf("  function besideStill()")) + 1);
  const run = (bodyClasses) => {
    const calls = [], cls = new Set(bodyClasses), timers = [], toggle = { pressed: null };
    const view = { addEventListener: () => {}, matches: () => false, contains: () => false };
    const box = {
      document: {
        body: { classList: { contains: (c) => cls.has(c), add: (...c) => c.forEach((x) => cls.add(x)), remove: (...c) => c.forEach((x) => cls.delete(x)) } },
        getElementById: (id) => id === "sandboxToggle" ? { setAttribute: (k, v) => { toggle.pressed = v; } } : id === "viewComputers" ? view : null,
        querySelector: () => box.working || null, querySelectorAll: (sel) => sel === ".agent-live-watch" ? (box.watches || []) : [], activeElement: null,
      },
      Date, setTimeout: (f) => timers.push(f), clearTimeout: () => calls.push("clear"),
      switchPageTab: (t) => calls.push("tab " + t), closePage: () => calls.push("closePage"), sandboxStart: () => calls.push("start"),
      sandboxStop: () => calls.push("stop"), adjustChatForPage: () => calls.push("narrow"),
      window: { matchMedia: () => ({ matches: false }), monCheckSandbox: (...args) => calls.push("check" + (args.length ? " " + args.join() : "")) },
    };
    require("node:vm").runInNewContext(still + block + "this.open = openSandbox; this.close = closeSandbox; this.toggle = toggleSandbox; this.done = sandboxDoneWith;", box);
    const tick = () => timers.splice(0).forEach((f) => f());
    return { box, calls, cls, toggle, tick, view };
  };
  {
    // Watch says Watching while it is open, and pressed again closes it.
    const { box } = run(["chat-active"]);
    const label = { textContent: "Watch" }, watch = { attrs: {}, title: "", setAttribute(k, v) { this.attrs[k] = v; }, querySelector: () => label };
    box.watches = [watch];
    box.window.watchToggle();
    assert.deepEqual([label.textContent, watch.attrs["aria-pressed"]], ["Watching", "true"]);
    box.window.watchToggle();
    assert.deepEqual([label.textContent, watch.attrs["aria-pressed"]], ["Watch", "false"]);
  }
  {
    const { box, calls, cls, toggle, tick } = run(["chat-active"]);
    box.open("task");
    assert.deepEqual(calls, ["clear", "closePage", "start", "narrow"], "a page open beside it gives way");
    assert.ok(cls.has("sandbox-beside"));
    assert.equal(toggle.pressed, "true", "the header's button shows it open");
    // Asked for again while open (a sign-in link, Watch), it looks at the
    // sandbox computer at once: a screen left on an old message connects.
    calls.length = 0;
    box.open("task");
    assert.deepEqual(calls, ["check"], "opened once, looked at again");
    // It slides away, then stops.
    calls.length = 0;
    box.close();
    assert.ok(cls.has("sandbox-leaving") && cls.has("sandbox-beside"), "sliding out, still drawn");
    assert.equal(toggle.pressed, "false");
    assert.deepEqual(calls, ["narrow"], "the conversation eases back as it goes");
    tick();
    assert.deepEqual(calls, ["narrow", "stop"]);
    assert.ok(!cls.has("sandbox-beside") && !cls.has("sandbox-leaving"));
  }
  {
    // Asked for again while sliding away, it comes back without starting over.
    const { box, calls, cls } = run(["chat-active"]);
    box.open("task");
    box.close();
    calls.length = 0;
    box.open("task");
    assert.deepEqual(calls, ["clear", "closePage", "narrow"]);
    assert.ok(cls.has("sandbox-beside") && !cls.has("sandbox-leaving"));
  }
  {
    // Opened for Closedhand's work, it slides away once the work is done and
    // they have left it alone; a reply sending them there keeps it.
    const { box, cls, tick, view } = run(["chat-active"]);
    box.open("task");
    box.done("You can sign in on the sandbox computer now.");
    tick();
    assert.ok(cls.has("sandbox-beside") && !cls.has("sandbox-leaving"), "kept for a sign-in");
    view.matches = () => true;
    box.done("It's 14 degrees and sunny.");
    tick();
    assert.ok(!cls.has("sandbox-leaving"), "kept while the pointer is over it");
    view.matches = () => false;
    tick();
    assert.ok(cls.has("sandbox-leaving"), "then slides away");
    // Kept on purpose: the pointer on it, or the focus a click left in its
    // screen, holds it however long (2026-12-10).
    assert.match(page, /return !!view && \(view\.matches\(':hover'\) \|\| view\.contains\(document\.activeElement\) \|\| Date\.now\(\) - _sandboxTouched < 20000\);/);
  }
  // It stays a few seconds after the work, so they see what it left there.
  assert.match(page, /var SANDBOX_LINGER_MS = 8000;/);
  assert.match(page, /closeSandbox\(\);\n\s*\}, SANDBOX_LINGER_MS\);/);
  {
    // Opened from the header's button it is theirs: it stays until they close it.
    const { box, cls, tick } = run(["chat-active"]);
    box.toggle();
    box.done("It's 14 degrees and sunny.");
    tick();
    assert.ok(cls.has("sandbox-beside") && !cls.has("sandbox-leaving"));
    box.toggle();
    assert.ok(cls.has("sandbox-leaving"), "the same button closes it");
  }
  {
    // While a task still works there, a reply in between leaves it open.
    const { box, cls, tick } = run(["chat-active"]);
    box.open("task");
    box.working = {};
    box.done("Still on it.");
    tick();
    assert.ok(!cls.has("sandbox-leaving"));
  }
  {
    // Away from a conversation it takes the whole page, and closed by the same
    // button it goes back to where it was opened from.
    for (const [from, back] of [[[], "chat"], [["library-active"], "library"], [["code-active"], "code"]]) {
      const { box, calls, cls } = run(from);
      box.toggle();
      assert.deepEqual(calls, ["tab computers"]);
      cls.clear(); cls.add("computers-active");
      box.window.sandboxToggleShows();
      box.open("task");
      box.toggle();
      assert.deepEqual(calls, ["tab computers", "tab computers", "tab " + back]);
    }
    const { box, toggle } = run(["computers-active"]);
    box.window.sandboxToggleShows();
    assert.equal(toggle.pressed, "true", "lit while it has the page");
    // A message that sends them there opens it; one that only names it does not.
    const { withSandboxLink } = require("../lib/signed-out");
    const words = { "Sign in on my sandbox computer, then say go.": true, "Open the sandbox computer and close the tab.": true, "It's on the sandbox computer: sign in there.": true,
      "I ran it on my sandbox computer.": false, "I opened it on the sandbox computer.": false, "You're signed in on the sandbox computer now.": false };
    for (const [said, sends] of Object.entries(words)) {
      assert.equal(box.window.sendsToSandbox(said), sends, said);
      assert.equal(await withSandboxLink(said, "https://amber-fox-42.closedhand.ai/#sandbox") !== said, sends, "its link goes with the same words: " + said);
    }
  }
  assert.match(page, /<button type="button" class="device-toggle sandbox-toggle" id="sandboxToggle"[^>]*onclick="toggleSandbox\(\)"/, "always reachable from the header");
  assert.doesNotMatch(page, /tabComputers|\.sandbox-toggle \{ display: none/, "no tab of its own, and its button shows everywhere");
  assert.match(page, /body\.chat-active\.sandbox-beside \.computers-view \{ display: flex !important;[^}]*position: fixed;/, "shown over the rule that hides the tab in a conversation");
  assert.match(page, /<button type="button" class="sandbox-close" onclick="closeSandbox\(\)" aria-label="Close sandbox computer"/);
  assert.match(page, /body\.appendChild\(frame\);\n\s*closeSandbox\(\);\n\s*clearTimeout\(panel\._leave\);\n\s*panel\.classList\.remove\('leaving'\);\n\s*panel\.classList\.add\('active'\);/, "a page opened gives the place beside the chat to the page");
  assert.match(page, /return sandboxOpen\(\) \? document\.getElementById\('viewComputers'\) : null;/, "the chat narrows for it as for a page");
  // The box, fixed to the window, ran under whatever was open beside the
  // conversation and stayed put when the sidebar was widened.
  assert.match(page, /body\.chat-active \.docked-input\.active \{\n\s*position: fixed;\n\s*bottom: 1\.25rem;\n\s*left: var\(--side-in\);\n\s*right: var\(--beside-w, 0px\);/);
  // The sidebar's room eases to none as the panel comes in, so the
  // conversation glides over rather than jumping (2026-12-08, 11:24 PM).
  // The room changes at once and each part keeping to it eases over: eased
  // itself, Safari left the parts reading it partway, the sidebar and the
  // logo off the left edge (WebKit bug 249640, 2026-12-10).
  assert.match(page, /:root \{ --beside-t: 0\.6s; \}\n\s*body \{ --side-in: var\(--sidebar-width\); \}\n\s*body\.page-open \{ --side-in: 0px; \}/);
  assert.doesNotMatch(page, /@property --(side-in|beside-w)\b|transition:[^;]*--(side-in|beside-w)/, "never eased as a value of its own");
  const ease = "var\\(--beside-t\\) cubic-bezier\\(0\\.16,1,0\\.3,1\\)";
  assert.match(page, new RegExp("\\.activity-sidebar \\{ translate: calc\\(var\\(--side-in\\) - var\\(--sidebar-width\\)\\) 0; transition: translate " + ease + "; \\}"));
  assert.match(page, new RegExp("body\\.page-open \\.activity-sidebar \\{ visibility: hidden; transition: translate " + ease + ", visibility 0s linear var\\(--beside-t\\); \\}"));
  assert.match(page, new RegExp("body\\.chat-active \\.activity-sidebar\\.active ~ \\.chat-messages\\.active \\{ transition: height 0\\.25s ease, max-height 0\\.25s ease, margin-left " + ease + ", padding-left " + ease + ", padding-right " + ease + "; \\}"));
  assert.match(page, new RegExp("padding: 0 1\\.25rem;\\n\\s*transition: opacity 0\\.4s ease 0\\.2s, transform 0\\.4s ease 0\\.2s, left " + ease + ", right " + ease + ";"));
  assert.match(page, /body\.beside-sizing \{ --beside-t: 0s; \}/);
  assert.match(page, /@media \(prefers-reduced-motion: reduce\) \{[^\n]*:root \{ --beside-t: 0s; \} \}/);
  assert.match(page, /animation: besideOut 0\.6s cubic-bezier\(0\.16,1,0\.3,1\) both;/, "it leaves in step with the conversation");
  assert.match(page, /document\.body\.style\.setProperty\('--beside-w', panelW \+ 'px'\);/);
  assert.match(page, /\.mon-area \{ display:flex; flex:1; min-height:0; width:100%;/, "it fills its side of the conversation, as it fills the page");
  // Watch shows while the task works on the sandbox computer, live or after a reload.
  assert.match(page, /<button type="button" class="deep btn-small agent-live-watch" hidden onclick="watchToggle\(\)" aria-pressed="false"[^>]*>'\n[^\n]*<\/svg><span class="watch-label">Watch<\/span><\/button>'\n\s*\+ '<button type="button" class="agent-live-stop" onclick="stopLive\(this\)" title="Stop task" aria-label="Stop task"><svg viewBox="0 0 16 16" aria-hidden="true"><rect class="stop-square" x="3\.5" y="3\.5" width="9" height="9" rx="2"\/><\/svg><\/button>';/, "a button that goes somewhere, not a text link, and Stop beside it, a square");
  // Watch says Watching while the sandbox computer is beside the chat, and closes it.
  assert.match(page, /function watchToggle\(\) \{ if \(sandboxOpen\(\)\) closeSandbox\(\); else openSandbox\('task'\); \}/);
  assert.match(page, /label\.textContent = open \? 'Watching' : 'Watch';/);
  // Stop halts the task as the dashboard's Stop does.
  assert.match(page, /fetch\('\/api\/agents\/' \+ encodeURIComponent\(line\.dataset\.task\) \+ '\/stop', \{ method: 'POST' \}\)/);
  // A message sending them to the sandbox computer opens it beside the chat.
  assert.match(page, /if \(role === 'bot' && ts === undefined && typeof text === 'string' && sendsToSandbox\(text\) && document\.getElementById\('viewChat'\)\.classList\.contains\('active'\)\) openSandbox\('task'\);/);
  assert.match(page, /if \(msg\.sandbox\) \{\n\s*line\.querySelector\('\.agent-live-watch'\)\.hidden = false;\n\s*if \(window\.monCheckSandbox\) window\.monCheckSandbox\(true\);/, "a task there means it runs: a screen still waiting looks again");
  assert.match(page, /\.agent-live\.done \.agent-live-watch, \.agent-live\.done \.agent-live-stop \{ display: none; \}/);
  // Over to them (a sign-in): the stroke draws once and stands still, never
  // the busy loop, and draws again once taken up; the poll says the same.
  assert.match(page, /line\.classList\.toggle\('waiting', !!msg\.waiting\);/);
  assert.ok(page.indexOf("line.classList.toggle('waiting'") < page.indexOf('if (msg.restore && line.querySelector'), 'a restored line takes it too');
  assert.match(page, /\.agent-live\.waiting \.spark \.rays, \.agent-live\.waiting \.spark \.ray \{ animation: none; \}/, "the spark stands still and whole");
  assert.ok(page.indexOf(".agent-live.waiting .spark .rays,") < page.indexOf(".agent-live.done .spark .ray {"), "and done still folds it, though it was waiting");
  // The task's mark is the reply's spark, at its one size: one mark for Closedhand at work.
  assert.match(page, /<span class="agent-live-mark" aria-hidden="true">' \+ sparkHtml\(true\) \+ '<\/span>/);
  assert.match(page, /\.agent-live-mark \{[^}]*width: 1\.375rem; height: 1\.375rem;/);
  assert.match(page, /\.spark \{ width: 1\.375rem; height: 1\.375rem; overflow: visible; \}/);
  assert.match(page, /html \+= '<span class="tl-spinner" aria-hidden="true">' \+ sparkHtml\(\) \+ '<\/span>';/, "and a step being worked on");
  assert.doesNotMatch(page, /agentLiveDraw|tlOrbit|writingSweep/, "no other mark of work, and no sheen on a loop");
  assert.match(page, /sandbox: !!t\.sandbox, waiting: !!t\.waiting, restore: true/);
  const agentsSrc = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'lib', 'agents.js'), 'utf8');
  // Watch only while it drives the visible browser, the screen Watch shows.
  assert.match(agentsSrc, /sandbox: watched, waiting, content:/);
  assert.match(agentsSrc, /if \(block\.name === "sandbox_browse" && result && !result\.error && require\("\.\/browse-engine"\)\.engineNow\(userId\) === "visible"\) watched = true;/);
  // Kept up to date while it is in view, beside the chat or as the tab.
  assert.match(page, /function sandboxInView\(\) \{\n\s*return document\.body\.classList\.contains\('computers-active'\) \|\| document\.body\.classList\.contains\('sandbox-beside'\);/);
  assert.doesNotMatch(page, /!document\.body\.classList\.contains\('computers-active'\)/, "nothing checks the tab alone");
});

// A reply still being written was squeezed to a sliver once the list
// scrolled, its words spilling out below: its min-height dropped the flex
// item's own, so every message keeps its height.
test("a reply being written keeps its bubble round its words", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /  \.message \{\n    max-width: 85%;[^}]*margin-bottom: 0\.5rem;\n    flex-shrink: 0;\n  \}/);
  assert.match(page, /\.message\.bot\.writing \{ min-height: 1\.5rem; overflow: hidden; border-color: rgba\(var\(--accent-rgb\),0\.3\);/);
  // Its brush breathes on the spark's beat; no sheen sweeps it on a loop.
  assert.match(page, /\.writing-mark \{[^}]*animation: writingBreathe 2\.4s /);
  assert.doesNotMatch(page, /\.message\.bot\.writing::after/);
});

// Documents made for a reply arrive before its words; they once ended the
// wait and hid the working line, and sat alone looking finished.
test("a file that comes while a reply is awaited keeps the working line", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /\(msg\.type === 'file' && !_awaitingReply\)\) \{ _awaitingReply = false; disarmResponseWatchdog\(\); \}/);
  assert.match(page, /else if \(msg\.type === 'file'\) \{ if \(_awaitingReply\) addFileMessage\(msg\); else \{ hideTyping\(\); addFileMessage\(msg\); \} \}/);
});

// A message landing while the reply is worked on (a quick answer: "opening
// that now") was taken for the reply: what showed the work went, and two
// minutes of work showed nothing. Sent then, it is aside, and goes above.
test("a message that lands while a reply is worked on goes above what shows the work, which stays", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  const ws = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib", "web-chat-ws.js"), "utf8");
  assert.match(ws, /const working = !!require\("\.\/context"\)\.currentAsk\?\.\[userId\];\n\s+sendToUser\(userId, \{ type: "message", content: text, \.\.\.\(working \? \{ aside: true \} : \{\}\) \}\);/);
  assert.match(page, /var meanwhile = msg\.type === 'message' && msg\.aside && \(_awaitingReply \|\| typingEl\.classList\.contains\('visible'\) \|\| !!document\.getElementById\('streamingMsg'\)\);/);
  assert.match(page, /if \(\(msg\.type === 'message' && !meanwhile\) \|\| msg\.type === 'stream_end'/, "the wait goes on");
  const branch = page.slice(page.indexOf("if (meanwhile) {"), page.indexOf("else if (msg.type === 'message') { if (msg.handedTo) handOver(msg.handedTo); hideTyping();"));
  assert.ok(branch.length > 0 && branch.length < 400);
  assert.doesNotMatch(branch, /hideTyping|dropWriting/, "what shows the work stays");
  assert.match(branch, /if \(still\) messagesEl\.insertBefore\(still, endOfThread\(\)\);/, "a reply being written stays last");
});

// Asked to go to a site in the web chat, Closedhand sent a screenshot of it
// into the conversation. A page shown to them there is the page itself, on
// the sandbox computer beside the chat, theirs until they close it; a chat
// app, with nothing beside it, still gets the picture.
test("a page shown to them in the web chat opens the sandbox computer beside it, not a picture", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  const handlers = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib", "tools", "handlers.js"), "utf8");
  assert.match(page, /if \(msg\.type === 'show_sandbox'\) \{ openSandbox\('person'\); return; \}/);
  assert.match(handlers, /if \(web\) \{ require\("\.\.\/web-chat-ws"\)\.sendToUser\(userId, \{ type: "show_sandbox" \}\); shownLive = true; \}\n\s+else await sendDocument\(ctx\.activeChatId, buffer, `screenshot_\$\{Date\.now\(\)\}\.png`, "image\/png"\);/);
  const { toolResultContent } = require("../lib/tool-result-content");
  const told = toolResultContent({ _contentType: "image", mediaType: "image/png", base64: "x", description: "Screenshot of news", shown: "The page is open for them now on Closedhand's sandbox computer, beside the chat, live: no picture was sent." });
  assert.ok(told.some((b) => b.type === "text" && /beside the chat, live: no picture was sent/.test(b.text)), "the LLM is told how they saw it");
});

// An inline handler runs in the page's global scope, so a function kept inside
// one of the page's closures is out of its reach: the arrow's click called one
// and did nothing. Every inline handler calls a function the page can reach.
test("every inline handler calls a function the page can reach", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const called = new Set([...page.matchAll(/\son[a-z]+="([A-Za-z_$][\w$]*)\(/g)].map((m) => m[1]));
  for (const name of called) {
    if (name === "if" || name === "open" || name === "event") continue;
    const reachable = new RegExp(`window\\.${name}\\s*=|^(async )?function ${name}\\b|^(var|let|const) ${name}\\b`, "m");
    assert.ok(scripts.some((s) => reachable.test(s)), `${name} is called from an inline handler but only defined inside a closure`);
  }
});

// A connection that looked open but had quietly died took the message and
// delivered nothing, and six minutes on the page said the request stalled.
// Each message now waits for the server's receipt and is sent again on a new
// connection without one; the server takes each one once.
test("a message is sent until the server has it, and taken once", () => {
  const ws = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib", "web-chat-ws.js"), "utf8");
  const box = { Map, Date };
  require("node:vm").runInNewContext(ws.slice(ws.indexOf("const recentlySent = new Map();"), ws.indexOf("\n}\n", ws.indexOf("function seenBefore(")) + 3) + "\nthis.seen = seenBefore;", box);
  assert.equal(box.seen("u1", "abc123def", 1000), false, "the first time it is taken");
  assert.equal(box.seen("u1", "abc123def", 2000), true, "sent again after a lost receipt: not answered twice");
  assert.equal(box.seen("u2", "abc123def", 2000), false, "per person");
  assert.equal(box.seen("u1", "abc123def", 1000 + 31 * 60 * 1000), false, "forgotten after half an hour");
  assert.match(ws, /ws\.send\(JSON\.stringify\(\{ type: "received", cid: msg\.cid \}\)\);\n\s*if \(seenBefore\(userId, msg\.cid\)\) return;/, "the receipt goes at once");
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /if \(msg\.type === 'received'\) \{ var got = _unreceived\[msg\.cid\]; if \(got\) \{ clearTimeout\(got\.timer\); delete _unreceived\[msg\.cid\]; \} return; \}/);
  assert.match(page, /if \(chatWs && chatWs\.readyState === 1 && chatWs\.bufferedAmount > 0\) \{ wait\(\); return; \}/, "a big file still going out is not a dead connection");
  assert.match(page, /var dead = chatWs;\n\s*chatWs = null;\n\s*if \(dead\) \{ dead\.onclose = null; dead\.onmessage = null; try \{ dead\.close\(\); \} catch \(e\) \{\} \}\n\s*connectChat\(\);/);
  assert.match(page, /if \(pm && pm\.type === 'chat' && pm\.cid\) sendChat\(pm\);/, "sent again on the new connection, still waiting for its receipt");
  assert.match(page, /\n\s*sendChat\(payload\);\n\s*_awaitingReply = true;/);
});

// After a picture made three times on an 8 GB Mac, the arrow kept turning
// under the last message: the lock timed out at 4 minutes under the running
// tool, the web chat's turn never heard it ended, and a step drawn after the
// reply had nothing to take it away.
test("a turn always ends on the page: the lock hears a working tool, and nothing working is left after the reply", () => {
  const fs = require("node:fs"), path = require("node:path");
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const engine = read("lib/engine.js");
  assert.match(engine, /const beat = setInterval\(\(\) => \{ if \(Date\.now\(\) - beatFrom < 15 \* 60000\) \{ try \{ require\("\.\/user-mutex"\)\.touchMutexProgress\(userId\); \} catch \(_\) \{\} \} \}, 30000\);/, "a working tool keeps the lock, for up to 15 minutes");
  assert.match(engine, /finally \{ clearInterval\(beat\); \}/);
  assert.match(read("lib/web-chat-ws.js"), /\.catch\(\(e\) => \{ console\.error\("\[WebChat\] turn did not finish:", e\.message\); toTurn\(userId, \{ type: "stream_end", content: "" \}\); \}\);/, "a lock timeout ends the turn on the page, never unhandled");
  const page = read("webapp/views/index.html");
  assert.match(page, /else if \(msg\.type === 'stream_end'\) \{\n[\s\S]{0,300}hideTyping\(\);/, "the reply's end takes away what showed it working");
  assert.match(page, /else if \(msg\.type === 'activity' && \(_awaitingReply \|\| typingEl\.classList\.contains\('visible'\)\)\) \{/, "a late step draws nothing");
});

// With the sandbox computer beside the chat (2026-12-08): the conversation had
// no room at its end, so the last message sat under the fade, and the arrow
// back to the latest sat behind the sandbox computer at the window's edge.
test("beside the sandbox computer the last message clears the fade and the arrow stays on the conversation's side", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /body\.page-open \.chat-messages \{ padding-top: 2\.25rem !important; padding-bottom: 3\.25rem !important; \}/);
  assert.match(page, /body\.chat-active \.chat-messages \{\n\s*padding-bottom: 3\.25rem;\n\s*padding-top: 2\.25rem;/, "the same room as without it, at both ends");
  assert.match(page, /body\.page-open \.scroll-latest \{ right: calc\(var\(--beside-w, 0px\) \+ 1\.75rem\); transition: [^}]*, right var\(--beside-t\) cubic-bezier\(0\.16,1,0\.3,1\); \}/);
});

// The sandbox computer worked on with nothing saying so (2026-12-09): a reply
// working in the browser they can see offers Watch as a task's line does (in
// the hidden one there is nothing to watch, 2026-12-21); a task handed over from
// such a reply offers it from the start; and a task waiting on the person
// keeps its line, saying what for, instead of reading Done while they sign in.
test("whenever Closedhand works where they can see it, something says so with Watch", () => {
  const fs = require("node:fs"), path = require("node:path");
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const page = read("webapp/views/index.html");
  assert.match(read("lib/web-chat-ws.js"), /const sandbox = \(toolNames \|\| \[\]\)\.some\(\(n, i\) => n === "sandbox_browse" && [^\n]*\.shows\([^\n]*\n\s+if \(statusText \|\| sandbox\) \{\n\s+toTurn\(userId, \{ type: "status", content: statusText, \.\.\.\(sandbox \? \{ sandbox: true \} : \{\}\) \}\);/);
  assert.match(page, /<button type="button" class="deep btn-small agent-live-watch turn-watch" id="turnWatch" hidden onclick="watchToggle\(\)"/);
  assert.match(page, /if \(msg\.sandbox\) \{ var tw = document\.getElementById\('turnWatch'\); if \(tw\) \{ tw\.hidden = false;/);
  assert.match(page, /function hideTyping\(\) \{\n[^\n]*\n[^\n]*\n\s+var tw = document\.getElementById\('turnWatch'\);\n\s+if \(tw\) tw\.hidden = true;/, "gone with the reply's working line");
  assert.match(read("lib/agents.js"), /for \(const m of messages \|\| \[\]\) for \(const b of Array\.isArray\(m\?\.content\) \? m\.content : \[\]\) if \(b\?\.type === "tool_use" && \/\^sandbox_\/\.test\(b\.name \|\| ""\)\) toolsUsed\.add\(b\.name\);/);
  const server = read("webapp/server.js");
  assert.match(server, /\.in\("status", \["running", "pending", "awaiting_confirmation"\]\)\.order\("created_at", \{ ascending: false \}\)\.limit\(10\);/);
  assert.match(server, /const action = asked \? waitingFor\(asked\) :/);
  assert.match(server, /sandbox: \(asked && asked\.kind === "sign_in"\) \|\|/);
  const waitingFor = new Function(server.slice(server.indexOf("function waitingFor("), server.indexOf("\n}\n", server.indexOf("function waitingFor(")) + 3) + "\nreturn waitingFor;")();
  assert.equal(waitingFor({ kind: "sign_in", site: "shop.example.com" }), "Waiting for you to sign in to shop.example.com");
  assert.equal(waitingFor({ kind: "send" }), "Waiting for your answer");
  assert.match(read("lib/agents.js"), /showLive\(`Waiting for you to sign in\$\{wait\.site \? ` to \$\{wait\.site\}` : ""\}`, \{ waiting: true \}\);/, "said as it pauses, the same words");
});

// A reply working for a minute on the sandbox computer had Watch but no
// Stop, while a task's line had both: Stop on a reply is taken at its next
// step, which uses no tool and says what it got done, and a press landing as
// one reply ends never stops the next.
test('Stop on a reply working through steps ends it at its next step, as on a task', () => {
  const read = (f) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', f), 'utf8');
  const ctx = require('../lib/context');
  const stop = require('../lib/turn-stop');
  if (!ctx.currentAsk) ctx.currentAsk = {};
  try {
    delete ctx.currentAsk.s1;
    assert.equal(stop.ask('s1'), false, 'no reply working, nothing to stop');
    ctx.currentAsk.s1 = 'find the cheapest flight to Faro';
    assert.equal(stop.ask('s1'), true);
    assert.equal(stop.take('s1'), true);
    assert.equal(stop.take('s1'), false, 'taken once');
    stop.ask('s1');
    ctx.currentAsk.s1 = 'and a hotel near the beach';
    assert.equal(stop.take('s1'), false, 'meant for the reply before, never this one');
  } finally { delete ctx.currentAsk.s1; }
  const engine = read('lib/engine.js');
  assert.match(engine, /if \(!stoppedByThem && require\("\.\/turn-stop"\)\.take\(userId\)\) \{\n\s+stoppedByThem = true;/);
  assert.match(engine, /if \(\(heldForWhere \|\| stoppedByThem\) && apiParams\.tools\) apiParams\.tool_choice = \{ type: "none" \};/, 'no tool after Stop');
  assert.match(engine, /if \(!handedOver && !stoppedByThem && /, 'never handed to a task once stopped');
  assert.match(read('lib/web-chat-ws.js'), /if \(msg\.type === "stop_turn"\) \{\n\s+ws\.send\(JSON\.stringify\(\{ type: "stop_turn", taken: require\("\.\/turn-stop"\)\.ask\(userId\) \}\)\);/);
  const page = read('webapp/views/index.html');
  // The reply's Stop is the Send button, as in every chat app: Stop while the
  // reply works and the box is empty, Send again once something is typed
  // (what is sent joins the reply). A lone square under the steps looked
  // misplaced, small and faint (2026-12-19).
  assert.doesNotMatch(page, /id="turnStop"/, "no lone square under the steps");
  assert.match(page, /<svg class="stop-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3\.5"\/><\/svg>\n\s+<span class="send-label">Send<\/span><span class="stop-label"><span class="stop-word">Stop<\/span><span class="stopping-word">Stopping<\/span><\/span>/);
  assert.match(page, /if \(_awaitingReply\) \{ revealTyping\(\); turnStopShows\(\); \}/);
  assert.match(page, /chatWs\.send\(JSON\.stringify\(\{ type: 'stop_turn' \}\)\);/);
  assert.match(page, /if \(sendBtn\.classList\.contains\('stop-mode'\)\) \{ stopTurn\(sendBtn\); return; \}/, "pressed in Stop mode, it stops");
  assert.match(page, /<div class="turn-actions"><button type="button" class="deep btn-small agent-live-watch turn-watch"/, 'Watch stays under the steps');
  assert.match(page, /\.typing-indicator \.turn-actions \{ display: flex; align-items: center; gap: 0\.5rem; margin: 0\.625rem 0 0\.125rem 1\.1875rem; \}/, "apart from the steps, lined up with their words");
  assert.match(page, /    _turnWorking = false;\n    sendBtn\.classList\.remove\('stopping'\);\n    sendSlot\(\);/, 'Send again once the reply is done');
  // The send slot: Stop only while a reply works and nothing is typed.
  const slotAt = page.indexOf("  function sendSlot() {");
  const slot = {};
  const classes = new Set(), labels = {};
  const sendBtn = { title: "", disabled: true, classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) }, setAttribute: (k, v) => { labels[k] = v; }, removeAttribute: (k) => { delete labels[k]; } };
  const field = { value: "" };
  require("node:vm").runInNewContext("var _turnWorking = false;" + page.slice(slotAt, page.indexOf("\n  }\n", slotAt) + 4) + "this.slot = sendSlot; this.working = function (w) { _turnWorking = w; };", Object.assign(slot, { input: field, pendingFiles: [], sendBtn }));
  slot.slot();
  assert.deepEqual([classes.has("stop-mode"), sendBtn.disabled], [false, true], "no reply working, nothing typed: Send, resting");
  slot.working(true); slot.slot();
  assert.deepEqual([classes.has("stop-mode"), sendBtn.disabled, labels["aria-label"]], [true, false, "Stop reply"], "a reply working: Stop");
  field.value = "and Kyoto"; slot.slot();
  assert.deepEqual([classes.has("stop-mode"), classes.has("active"), sendBtn.disabled], [false, true, false], "typed: Send, to join the reply");
  field.value = ""; classes.add("stopping"); slot.slot();
  assert.deepEqual([classes.has("stop-mode"), sendBtn.disabled, labels["aria-label"]], [true, true, "Stopping"], "pressed: Stopping until the reply ends");
  // Pressed, it turns while the work winds down, and is Stop again if nothing took it.
  const start = page.indexOf("  function stopShows(btn, stopping) {");
  const box = {};
  require("node:vm").runInNewContext(page.slice(start, page.indexOf("\n  }\n", start) + 4) + "this.shows = stopShows;", box);
  const cls = new Set(), attrs = {}, btn = { title: "Stop reply", disabled: false, classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)) }, setAttribute: (k, v) => { attrs[k] = v; } };
  box.shows(btn, true);
  assert.deepEqual([btn.disabled, cls.has("stopping"), attrs["aria-label"]], [true, true, "Stopping"]);
  box.shows(btn, false);
  assert.deepEqual([btn.disabled, cls.has("stopping"), attrs["aria-label"]], [false, false, "Stop reply"]);
  assert.match(page, /if \(msg\.type === 'stop_turn'\) \{ if \(!msg\.taken\) \{ stopShows\(sendBtn, false\); sendSlot\(\); \} return; \}/, "Stop again if nothing took it");
  assert.match(page, /\.catch\(function \(\) \{ stopShows\(btn, false\); \}\);/, "a task's Stop that did not go through");
});

// A reply's steps and a task's line read as two unrelated progress lines
// (2026-12-10). The task's line names the task over the step it is on, and a
// reply handing its work over moves its steps down into that line.
test("a task's line is named, and a reply handing over moves its steps into it", () => {
  const page = fs.readFileSync(path.join(__dirname, "../webapp/views/index.html"), "utf8");
  const agents = fs.readFileSync(path.join(__dirname, "../lib/agents.js"), "utf8");
  const engine = fs.readFileSync(path.join(__dirname, "../lib/engine.js"), "utf8");
  const server = fs.readFileSync(path.join(__dirname, "../webapp/server.js"), "utf8");
  // The name: sent live, and again by the poll after a reload.
  assert.match(agents, /const title = \(prepared\.title && !task\.runtime\?\.named \? prepared\.title : task\.title\) \|\| null;/);
  assert.match(agents, /type: "agent_progress", taskId, title: resumeState\?\.title \|\| null,/);
  assert.match(server, /\.select\("id, title, status, created_at, progress, runtime, tools_used"\)/);
  assert.match(server, /return \{ id: t\.id, title: t\.title \|\| null, action,/);
  assert.match(page, /agentLiveLine\(\{ taskId: t\.id, title: t\.title \|\| null,/);
  assert.match(page, /<span class="agent-live-words"><span class="agent-live-title" hidden><\/span><span class="agent-live-now"><span class="agent-live-text"><\/span><span class="agent-live-time"><\/span><\/span><\/span>/);
  assert.match(page, /if \(msg\.title && named\.textContent !== msg\.title\) \{ named\.setAttribute\('data-own', ''\); named\.textContent = msg\.title; named\.hidden = false; \}/);
  // The handover: the task it went to, with the reply, and the steps moved.
  assert.match(engine, /if \(started\?\.taskId\) _handedTo\.set\(userId, started\.taskId\);/);
  assert.match(ws, /const handedTo = require\("\.\/engine"\)\.handedOverTo\(userId, turnStartedAt\);\n\s*if \(handedTo\) drawn\.handedTo = handedTo;/);
  assert.match(ws, /toTurn\(userId, \{ type: "stream_end", content: "", \.\.\.\(handedTo \? \{ handedTo \} : \{\}\) \}\);/);
  assert.match(page, /else if \(msg\.type === 'message'\) \{ if \(msg\.handedTo\) handOver\(msg\.handedTo\); hideTyping\(\);/);
  assert.match(page, /if \(msg\.handedTo\) handOver\(msg\.handedTo\);\n\s*hideTyping\(\);/);
  assert.match(page, /tl\._handing = true;/, "hideTyping lets the move run rather than fading them up");
  assert.match(page, /var handing = !!tl\._handing;\n\s*if \(!handing\) tl\.classList\.add\('fade-out'\);/);
  assert.match(page, /@keyframes tlHandOver \{ 55% \{ opacity: 0\.55; \} to \{ opacity: 0; transform: translateY\(var\(--hand-dy, 1\.5rem\)\) scale\(0\.97\); \} \}/);
  assert.match(page, /@media \(prefers-reduced-motion: reduce\) \{ \.timeline\.handing \{ animation: none; opacity: 0; \} \}/);
});

// Two rows over every page took a third of a laptop's screen, and the tabs
// went away in a conversation, whose only way out reloaded the page.
test("one slim bar holds the tabs on every page, and a conversation waits behind the other tabs", () => {
  const page = fs.readFileSync(path.join(__dirname, "../webapp/views/index.html"), "utf8");
  const header = page.slice(page.indexOf('<div class="header">'), page.indexOf('<div class="page-view active" id="viewChat">'));
  for (const id of ["codeBack", "pageTabs", "sandboxToggle", "dashboardLink"]) assert.ok(header.includes(`id="${id}"`), id);
  assert.ok(header.indexOf('id="pageTabs"') < header.indexOf('<div class="header-right">'), "the tabs sit in its middle");
  const from = page.indexOf("function switchPageTab(tab) {"), src = page.slice(from, page.indexOf("\n}\n", from) + 2);
  const make = () => { const cls = new Set(); return { cls, classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c), toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)) } }; };
  const els = {}, body = make(), calls = [];
  const box = {
    document: { body, getElementById: (id) => (els[id] ||= Object.assign(make(), { scrollTop: 0 })) },
    window: { _chatModeActive: true, closePage: () => calls.push("page"), closeSandbox: () => calls.push("sandbox"), codeTab: { seen() {} }, sandboxToggleShows() {} },
    sandboxStart() {}, sandboxStop() {},
  };
  require("node:vm").runInNewContext(src + "this.go = switchPageTab;", box);
  box.go("chat");
  assert.ok(body.cls.has("chat-active"));
  const list = els.chatMessages;
  list.scrollTop = 300;
  box.go("code");
  assert.ok(!body.cls.has("chat-active") && body.cls.has("code-active"));
  assert.deepEqual(calls, ["page", "sandbox"], "what was open beside it closes");
  list.scrollTop = 0; // a hidden list loses its place
  box.go("library"); box.go("chat");
  assert.ok(body.cls.has("chat-active") && !body.cls.has("library-active"));
  assert.equal(list.scrollTop, 300, "back where they were reading");
  box.window._chatModeActive = false; body.cls.delete("chat-active");
  box.go("library"); box.go("chat");
  assert.ok(!body.cls.has("chat-active"), "no conversation started: Chat is the home page");
});

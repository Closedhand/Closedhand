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

test("the working star turns smoothly: no symbol a phone draws as an emoji, a calm pace, and a box that never moves the line", () => {
  const page = require("fs").readFileSync(require("path").join(__dirname, "../webapp/views/index.html"), "utf8");
  const chars = page.match(/var _spinnerChars = \[([^\]]+)\]/)[1].match(/\\u([0-9A-F]{4})/gi).map((u) => parseInt(u.slice(2), 16));
  // Symbols with an emoji form on phones (Unicode's Emoji list): never in the cycle.
  const EMOJI = [0x2733, 0x2734, 0x2747, 0x2728, 0x2721, 0x2B50, 0x274C, 0x2705, 0x2714, 0x2716];
  for (const c of chars) assert.ok(!EMOJI.includes(c), "U+" + c.toString(16).toUpperCase());
  assert.ok(Number(page.match(/var SPINNER_MS = (\d+);/)[1]) >= 100, "slow enough to read as turning");
  assert.doesNotMatch(page, /_spinnerChars\.length;[\s\S]{0,200}\}, 50\);/, "no 50 ms flicker left");
  assert.match(page, /\.tl-spinner \{\n    display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;\n    width: 1rem; height: 1.125rem; overflow: hidden;/);
  assert.match(page, /prefers-reduced-motion: reduce\)'\)\.matches\) return;/, "still for anyone who asks for less motion");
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
  const box = { document: { getElementById: () => area }, window: { innerWidth: 1200 }, Date, Object, startSpinner() {}, _spinnerChars: ["*"], _spinnerIdx: 0, _spinnerInterval: null, clearInterval() {} };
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
  assert.match(page, /id="scrollLatest" type="button" aria-label="Go to the latest message"><span class="scroll-latest-text">New message<\/span>/);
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
  assert.match(page, /new ResizeObserver\(function \(\) \{ if \(_atEnd\) messagesEl\.scrollTop = messagesEl\.scrollHeight; update\(\); \}\)\.observe\(messagesEl\);/);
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
// Above the box it still read as part of the conversation, not work going on
// in the background (2026-12-08): it is in the header, in the place of
// "1 task running", and opens Agents as that does.
test("a running live line sits in the header, apart from the conversation", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /function endOfThread\(\) \{ return typingEl; \}/);
  const before = [...page.matchAll(/messagesEl\.insertBefore\((\w+), (\w+)(?:\(\))?\)/g)].map((m) => m[1] + "->" + m[2]);
  assert.deepEqual(before.filter((x) => x.endsWith("->typingEl")), [], "nothing goes straight under the reply being worked on");
  assert.deepEqual([...page.matchAll(/messagesEl\.appendChild\((\w+)\)/g)], [], "nothing goes after the reply being worked on");
  assert.ok(before.filter((x) => x.endsWith("->endOfThread")).length >= 3, "messages, files and words being written go above it");
  assert.match(page, /var wasWriting = dropWriting\(\), lastBefore = endOfThread\(\)\.previousElementSibling;/);
  assert.match(page, /<div class="agent-lines" id="agentLines"><\/div>\n[^\n]*\n\s*<button type="button" class="agents-working" id="agentIndicator"/, "in the header, just before the running count");
  assert.match(page, /\.agent-lines:not\(:empty\) \+ \.agents-working \{ display: none !important; \}/, "in its place, never both");
  assert.match(page, /<button type="button" class="agent-live-open" onclick="openDashSlide\(\\'#agents\\'\)" title="Open Agents">/);
  assert.match(page, /agentLines\.appendChild\(line\);/);
  assert.match(page, /agentLines\.textContent = '';/, "a conversation switched to starts without another's line");
  assert.doesNotMatch(page, /\.agent-live[^{]*\{[^}]*opacity: 0\.5/, "the line is never dimmed");
  assert.match(page, /\.agent-live-text \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: rgba\(var\(--fg-rgb\), calc\(0\.86 \+ 0\.1204 \* var\(--ink-lift, 0\)\)\); \}/, "its words in solid ink, no gradient over them");
  assert.match(page, /\.tl-thinking-text \{ color: rgba\(var\(--fg-rgb\), calc\(0\.78 \+ 0\.1716 \* var\(--ink-lift, 0\)\)\); font-size: 0\.8125rem; \}/, "Thinking at reading strength, not pulsing");
  assert.doesNotMatch(page, /agentLiveGlint|tlShimmer/);
});

// Signing in on the sandbox computer meant leaving the conversation for the
// Sandbox tab and finding the way back, and watching a task meant a second
// window (2026-12-08). A link to it, or Watch on a task's line while the task
// works there, opens it beside the conversation, as a page opens.
test("the sandbox computer opens beside the conversation, from a link or Watch", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  const fn = (name) => page.slice(page.indexOf(`  function ${name}() {`), page.indexOf("\n  }\n", page.indexOf(`  function ${name}() {`)) + 4);
  const run = (bodyClasses) => {
    const calls = [], cls = new Set(bodyClasses);
    const box = {
      document: { body: { classList: { contains: (c) => cls.has(c), add: (c) => cls.add(c), remove: (c) => cls.delete(c) } } },
      switchPageTab: (t) => calls.push("tab " + t), closePage: () => calls.push("closePage"), sandboxStart: () => calls.push("start"),
      sandboxStop: () => calls.push("stop"), adjustChatForPage: () => calls.push("narrow"),
      window: { monCheckSandbox: (...args) => calls.push("check" + (args.length ? " " + args.join() : "")) },
    };
    require("node:vm").runInNewContext(fn("openSandbox") + fn("closeSandbox") + "this.open = openSandbox; this.close = closeSandbox;", box);
    return { box, calls, cls };
  };
  {
    const { box, calls, cls } = run(["chat-active"]);
    box.open();
    assert.deepEqual(calls, ["closePage", "start", "narrow"], "a page open beside it gives way");
    assert.ok(cls.has("sandbox-beside"));
    // Asked for again while open (a sign-in link, Watch), it looks at the
    // sandbox computer at once: a screen left on an old message connects.
    box.open();
    assert.deepEqual(calls.slice(3), ["check"], "opened once, looked at again");
    box.close();
    assert.deepEqual(calls.slice(4), ["stop", "narrow"]);
    assert.ok(!cls.has("sandbox-beside"));
  }
  {
    const { box, calls } = run([]);
    box.open();
    assert.deepEqual(calls, ["tab computers"], "away from a conversation it is the Sandbox tab");
  }
  assert.match(page, /body\.chat-active\.sandbox-beside \.computers-view \{ display: flex !important;[^}]*position: fixed;/, "shown over the rule that hides the tab in a conversation");
  assert.match(page, /<button type="button" class="sandbox-close" onclick="closeSandbox\(\)" aria-label="Close the sandbox computer"/);
  assert.match(page, /body\.appendChild\(frame\);\n\s*closeSandbox\(\);\n\s*panel\.classList\.add\('active'\);/, "a page opened gives the place beside the chat to the page");
  assert.match(page, /return document\.body\.classList\.contains\('sandbox-beside'\) \? document\.getElementById\('viewComputers'\) : null;/, "the chat narrows for it as for a page");
  // The box, fixed to the window, ran under whatever was open beside the
  // conversation and stayed put when the sidebar was widened.
  assert.match(page, /body\.chat-active \.docked-input\.active \{\n\s*position: fixed;\n\s*bottom: 1\.25rem;\n\s*left: var\(--sidebar-width\);/);
  assert.match(page, /body\.chat-active\.page-open \.docked-input\.active \{ left: 0; right: var\(--beside-w, 0px\); \}/);
  assert.match(page, /document\.body\.style\.setProperty\('--beside-w', panelW \+ 'px'\);/);
  assert.match(page, /body\.sandbox-beside \.computers-view \.mon-area \{ display: flex;/, "shown over the rule that hides the sandbox's screen in a conversation");
  // Watch shows while the task works on the sandbox computer, live or after a reload.
  assert.match(page, /<button type="button" class="agent-live-watch" hidden onclick="openSandbox\(\)"[^>]*>Watch<\/button>/);
  assert.match(page, /if \(msg\.sandbox\) \{\n\s*line\.querySelector\('\.agent-live-watch'\)\.hidden = false;\n\s*if \(window\.monCheckSandbox\) window\.monCheckSandbox\(true\);/, "a task there means it runs: a screen still waiting looks again");
  assert.match(page, /\.agent-live\.done \.agent-live-watch \{ display: none; \}/);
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
  assert.match(page, /\.message\.bot\.writing::after \{[^}]*animation: writingSweep/);
  assert.match(page, /\.message\.bot\.writing::after \{ animation: none; background: none; \}/, "still for anyone who asks for less motion");
});

// Documents made for a reply arrive before its words; they once ended the
// wait and hid the working line, and sat alone looking finished.
test("a file that comes while a reply is awaited keeps the working line", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /\(msg\.type === 'file' && !_awaitingReply\)\) \{ _awaitingReply = false; disarmResponseWatchdog\(\); \}/);
  assert.match(page, /else if \(msg\.type === 'file'\) \{ if \(_awaitingReply\) addFileMessage\(msg\); else \{ hideTyping\(\); addFileMessage\(msg\); \} \}/);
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
  assert.match(page, /else if \(msg\.type === 'stream_end'\) \{\n[\s\S]{0,200}hideTyping\(\);/, "the reply's end takes away what showed it working");
  assert.match(page, /else if \(msg\.type === 'activity' && \(_awaitingReply \|\| typingEl\.classList\.contains\('visible'\)\)\) \{/, "a late step draws nothing");
});

// With the sandbox computer beside the chat (2026-12-08): the conversation had
// no room at its end, so the last message sat under the fade, and the arrow
// back to the latest sat behind the sandbox computer at the window's edge.
test("beside the sandbox computer the last message clears the fade and the arrow stays on the conversation's side", () => {
  const page = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
  assert.match(page, /body\.page-open \.chat-messages \{\n\s*max-width: 100% !important;\n\s*margin: 0 !important;\n\s*padding: 2\.25rem 1\.5rem 3\.25rem 1\.5rem !important;/);
  assert.match(page, /body\.chat-active \.chat-messages \{\n\s*padding-bottom: 3\.25rem;\n\s*padding-top: 2\.25rem;/, "the same room as without it, at both ends");
  assert.match(page, /body\.page-open \.scroll-latest \{ right: calc\(var\(--beside-w, 0px\) \+ 1\.75rem\); \}/);
});

// Replies in the web chat show their formatting (bold, lists, headings, code)
// rather than raw asterisks and dashes, and nothing in a reply becomes markup.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const page = fs.readFileSync(path.join(__dirname, "..", "webapp", "views", "index.html"), "utf8");
const start = page.indexOf("  function formatReply(text) {");
const end = page.indexOf("\n  }\n", start) + 4;
const box = {};
vm.runInNewContext(page.slice(start, end) + "\nthis.formatReply = formatReply;", box);
const { formatReply } = box;

test("bold, lists and line breaks render", () => {
  const reply = "**Friday 9 October, 14:20** Lisbon time.\n\n- QZ417, LIS → OPO\n- Ref KQ7P2X, seat 12A\n\nThree days from now.";
  assert.equal(formatReply(reply),
    "<strong>Friday 9 October, 14:20</strong> Lisbon time.<br><ul class=\"reply-list\"><li>QZ417, LIS → OPO</li><li>Ref KQ7P2X, seat 12A</li></ul>Three days from now.",
    "a list's own margins space it, so the blank lines around it go");
  assert.equal(formatReply("1. First\n2. Second"), "<ol class=\"reply-list\"><li>First</li><li>Second</li></ol>");
  assert.equal(formatReply("### Today\nNothing urgent"), "<strong class=\"reply-head\">Today</strong><br>Nothing urgent");
  assert.equal(formatReply("Run `docker compose up`"), "Run <code>docker compose up</code>");
  assert.equal(formatReply("It's *probably* fine (*not* certain)."), "It's <em>probably</em> fine (<em>not</em> certain).");
  assert.equal(formatReply("2 * 3 * 4 = 24"), "2 * 3 * 4 = 24", "a lone asterisk is left alone");
});

test("a table shows as a table, not pipes", () => {
  const reply = "**Private rooms**\n\n| Hotel | Per night |\n|---|---:|\n| Random Alley | £9.14 |\n| **Bohemia** | £17.43 |\n\nMy pick: Bohemia.";
  assert.equal(formatReply(reply),
    "<strong>Private rooms</strong><br><div class=\"reply-table\"><table><thead><tr><th>Hotel</th><th>Per night</th></tr></thead>"
    + "<tbody><tr><td>Random Alley</td><td>£9.14</td></tr><tr><td><strong>Bohemia</strong></td><td>£17.43</td></tr></tbody></table></div>My pick: Bohemia.");
  assert.equal(formatReply("a | b | c"), "a | b | c", "pipes in a sentence are left alone");
  assert.equal(formatReply("| just one row |"), "| just one row |", "no rule line, no table");
  assert.doesNotMatch(formatReply("| <b>x</b> |\n|---|\n| y |"), /<b>/, "cells are escaped too");
});

// The Sandbox and File Search tabs are the web chat's own: a link to one
// opens it here, never the dashboard, which has no such tab (report ea276567).
// The sandbox computer opens beside the conversation (openSandbox). Each
// becomes a link to its place (data-place), which the click opens here when
// the address is one of the dashboard's own (openPlace, below).
test("a link to the web chat's own tab opens that tab here", () => {
  const style = 'style="color:var(--accent);text-decoration:underline;text-underline-offset:0.1875rem"';
  box.location = { origin: "https://amber-fox-42.closedhand.ai", port: "" };
  assert.equal(formatReply("Sign in on the [sandbox computer](/dashboard#sandbox)."), `Sign in on the <a href="/dashboard#sandbox" data-place="#sandbox" ${style}>sandbox computer</a>.`);
  assert.equal(formatReply("Sign in on the [sandbox computer](/#sandbox)."), `Sign in on the <a href="/#sandbox" data-place="#sandbox" ${style}>sandbox computer</a>.`);
  assert.equal(formatReply("Sign in on the [sandbox computer](https://amber-fox-42.closedhand.ai/#sandbox)."),
    `Sign in on the <a href="https://amber-fox-42.closedhand.ai/#sandbox" data-place="#sandbox" target="_blank" rel="noopener" ${style}>sandbox computer</a>.`, "a new tab only if the click is not handled here");
  assert.match(formatReply("[File Search](/#library)"), /<a href="\/#library" data-place="#library" /);
  assert.match(formatReply("[the conversation](/#project/4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07)"), /data-place="#project\/4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07"/);
  assert.match(formatReply("[sandbox computer](https://other.closedhand.ai/#sandbox)"), /href="https:\/\/other\.closedhand\.ai\/#sandbox" data-place="#sandbox" target="_blank"/, "another address opens as a page");
  assert.match(formatReply("https://example.com/"), /<a href="https:\/\/example\.com\/" title="https:\/\/example\.com\/" target="_blank"/, "the root of an address names no place");
});

// What ends a sentence, or closes a quote or bracket, after an address is not
// part of it: "…/#sandbox." linked to "#sandbox.", which no place is, and the
// sandbox computer opened in a new tab (2026-12-08).
test("punctuation after a bare address stays outside its link", () => {
  const style = 'style="color:var(--accent);text-decoration:underline;text-underline-offset:0.1875rem"';
  box.location = { origin: "http://localhost:3000", port: "3000" };
  // Named by its site, the whole address on hover: a sign-in address ran
  // three lines of a reply (2026-12-08).
  const ext = (u) => `<a href="${u}" title="${u}" target="_blank" rel="noopener" ${style}>${u.match(/^https?:\/\/(?:www\.)?([^/?#:]+)/)[1]}</a>`;
  assert.equal(formatReply("See https://example.com/x."), `See ${ext("https://example.com/x")}.`);
  assert.equal(formatReply("Open it (https://example.com/x), then reply."), `Open it (${ext("https://example.com/x")}), then reply.`);
  assert.equal(formatReply("Is it https://example.com/x?"), `Is it ${ext("https://example.com/x")}?`);
  assert.equal(formatReply('It said "https://example.com/x".'), `It said &quot;${ext("https://example.com/x")}&quot;.`);
  assert.equal(formatReply("<https://example.com/x>"), `&lt;${ext("https://example.com/x")}&gt;`);
  assert.equal(formatReply("https://en.wikipedia.org/wiki/Bath_(Somerset)."), `${ext("https://en.wikipedia.org/wiki/Bath_(Somerset)")}.`, "a bracket the address opened stays in it");
  assert.equal(formatReply("https://example.com/a.b/c"), ext("https://example.com/a.b/c"), "a full stop inside stays");
});

// The sign-in question a task asks (lib/sign-in-wall.js), as the web chat
// shows it: its link to the sandbox computer is to the place itself, whatever
// follows it in the sentence.
test("a task's sign-in question links to the sandbox computer itself", async () => {
  const cfgPath = require.resolve("../lib/config");
  const kept = require.cache[cfgPath];
  require.cache[cfgPath] = { id: cfgPath, filename: cfgPath, loaded: true, exports: { dashboardBase: async () => "https://bright-river-12.closedhand.ai" } };
  const wallPath = require.resolve("../lib/sign-in-wall");
  delete require.cache[wallPath];
  try {
    const wall = require("../lib/sign-in-wall");
    box.location = { origin: "http://localhost:3000", port: "3000" };
    for (const said of [await wall.signInQuestion("shop.example.com"), await wall.signInQuestion("shop.example.com", { url: "https://shop.example.com/login", opened: false }), await wall.reopenedReply(true, "https://shop.example.com/login")]) {
      const out = formatReply(said);
      const links = out.match(/<a [^>]*bright-river-12[^>]*>[^<]*<\/a>./g) || [];
      assert.ok(links.length > 0, said);
      for (const a of links) {
        assert.match(a, /^<a href="https:\/\/bright-river-12\.closedhand\.ai\/#sandbox" data-place="#sandbox" /, "the place, without the punctuation after it");
        assert.match(a, /<\/a>[.,;:)]$/, "what follows stays as text");
      }
    }
  } finally {
    delete require.cache[wallPath];
    if (kept) require.cache[cfgPath] = kept; else delete require.cache[cfgPath];
  }
});

// The dashboard's own addresses: this page's, this computer's on its port and
// the personal URL, learnt once from /api/phone. From this computer's address
// the personal URL's link opened a second tab (2026-12-08).
test("the dashboard knows its own addresses, the personal URL among them", async () => {
  const start = page.indexOf("  var _ownOrigins = [], _ownLearning = false;");
  const end = page.indexOf("\n  }\n", page.indexOf("  function learnOwnAddresses() {")) + 4;
  assert.ok(start > 0 && end > start);
  let asked = 0;
  const own = { location: { origin: "http://localhost:3000", port: "3000" }, URL,
    fetch: async (u) => { asked++; assert.equal(u, "/api/phone"); return { ok: true, json: async () => ({ savedUrl: "https://bright-river-12.closedhand.ai" }) }; } };
  vm.runInNewContext(page.slice(start, end) + "\nthis.ownAddress = ownAddress; this.learn = learnOwnAddresses;", own);
  assert.equal(own.ownAddress("http://localhost:3000"), true);
  assert.equal(own.ownAddress("http://127.0.0.1:3000"), true);
  assert.equal(own.ownAddress("http://localhost:4000"), false, "another port is another app");
  assert.equal(own.ownAddress("https://bright-river-12.closedhand.ai"), false, "not before it is learnt");
  own.learn(); own.learn();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(asked, 1, "learnt once");
  assert.equal(own.ownAddress("https://bright-river-12.closedhand.ai"), true);
  assert.equal(own.ownAddress("https://other.closedhand.ai"), false);
  assert.match(page, /if \(own\[1\] && own\[1\] !== location\.origin && typeof learnOwnAddresses === 'function'\) learnOwnAddresses\(\);/, "learnt when a reply links to another address");
});

// One list of places (placeIn) opens the address at load, the address changed
// by hand and a reply's link; the click opens it here only for the
// dashboard's own addresses, and never one opened in a new tab on purpose.
test("a link to a place opens it here from any of the dashboard's addresses", () => {
  const start = page.indexOf("  // The place in the web chat an address names");
  const end = page.indexOf("  // The address changed by hand");
  assert.ok(start > 0 && end > start);
  const calls = [];
  let onClick = null;
  const place = {
    document: { addEventListener: (type, fn) => { if (type === "click") onClick = fn; } },
    window: { openConversation: (id) => calls.push("conversation " + id), openDashSlide: (h) => calls.push("dashboard " + h), codeTab: { show: () => calls.push("code") } },
    openSandbox: () => calls.push("sandbox"), switchPageTab: (t) => calls.push("tab " + t),
    ownAddress: (origin) => ["https://bright-river-12.closedhand.ai", "http://localhost:3000"].includes(origin),
  };
  vm.runInNewContext(page.slice(start, end) + "\nthis.placeIn = placeIn;", place);
  for (const hash of ["#sandbox", "#computers", "#library", "#code", "#chat", "#project/4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07"]) place.placeIn(hash)();
  assert.deepEqual(calls.splice(0), ["sandbox", "sandbox", "tab library", "code", "conversation null", "conversation 4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07"]);
  assert.equal(place.placeIn("#agents"), null);
  const click = (origin, hash, extra = {}) => {
    let prevented = false;
    const a = { origin, getAttribute: (n) => (n === "data-place" ? hash : null) };
    onClick({ target: { closest: () => a }, button: 0, preventDefault: () => { prevented = true; }, ...extra });
    return prevented;
  };
  assert.equal(click("https://bright-river-12.closedhand.ai", "#sandbox"), true);
  assert.deepEqual(calls.splice(0), ["sandbox"], "the personal URL's link, from this computer's page");
  assert.equal(click("http://localhost:3000", "#agents"), true);
  assert.deepEqual(calls.splice(0), ["dashboard #agents"], "anything else opens the dashboard at its tab");
  assert.equal(click("https://other.closedhand.ai", "#sandbox"), false, "another address goes as links go");
  assert.equal(click("https://bright-river-12.closedhand.ai", "#sandbox", { metaKey: true }), false, "a new tab on purpose");
  assert.equal(click("https://bright-river-12.closedhand.ai", "#sandbox", { button: 1 }), false);
  assert.deepEqual(calls, []);
  // The address at load and the address changed by hand open through it too.
  assert.match(page, /\(function comeBack\(\) \{\n\s*var go = placeIn\(_cameFor\);/);
  assert.match(page, /window\.addEventListener\('hashchange', function \(\) \{\n\s*if \(!_placeReady \|\| !isAuthenticated\) return;\n\s*var go = placeIn\(location\.hash\);/);
  assert.doesNotMatch(page, /if \(window\.location\.hash === '#sandbox'/, "no second way to open it at load");
});

test("nothing in a reply becomes markup of its own", () => {
  const out = formatReply("<img src=x onerror=alert(1)> **<b>hi</b>**\n- <script>x</script>");
  assert.doesNotMatch(out, /<img|<b>|<script/);
  assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(out, /<strong>&lt;b&gt;hi&lt;\/b&gt;<\/strong>/);
});

test("links go on their words; dashboard links open the dashboard panel", () => {
  const style = 'style="color:var(--accent);text-decoration:underline;text-underline-offset:0.1875rem"';
  assert.equal(formatReply("It's under [Agents](/dashboard#agents)."),
    `It's under <a href="/dashboard#agents" data-place="#agents" ${style}>Agents</a>.`);
  assert.equal(formatReply("See [the **listing**](https://example.com/a?b=1&c=2)"),
    `See <a href="https://example.com/a?b=1&amp;c=2" title="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener" ${style}>the <strong>listing</strong></a>`);
  assert.equal(formatReply("Open https://example.com/x or /dashboard#agents"),
    `Open <a href="https://example.com/x" title="https://example.com/x" target="_blank" rel="noopener" ${style}>example.com</a> or <a href="/dashboard#agents" data-place="#agents" ${style}>Agents</a>`);
  assert.equal(formatReply("It's on https://brisk-falcon-92.closedhand.ai/#sandbox now"),
    `It's on <a href="https://brisk-falcon-92.closedhand.ai/#sandbox" data-place="#sandbox" target="_blank" rel="noopener" ${style}>Sandbox computer</a> now`, "a place of this dashboard by what it is");
  assert.match(formatReply("[the plan](/page/4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07)"), /<a href="\/page\/4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07" data-page onclick="event\.preventDefault\(\);openPage\('\/page\/4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07'\)"/, "a page opens beside the chat");
  assert.match(formatReply("[the plan](https://amber-fox-42.closedhand.com/page/4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07)"), /data-page onclick="event\.preventDefault\(\);openPage\('\/page\/4f0c9a2e/, "from its full address too");
  assert.equal(formatReply("[Review it here](/draft/69d7caaf-1332-42d6-8d54-f80e07d76f04), or say send."),
    `<a href="/draft/69d7caaf-1332-42d6-8d54-f80e07d76f04" target="_blank" rel="noopener" ${style}>Review it here</a>, or say send.`, "a draft's review page, in a new tab");
  assert.equal(formatReply("[Review it here](/draft/...)"), "[Review it here](/draft/...)", "only a real review page");
  assert.equal(formatReply("[chart](/canvas/abc)"), "[chart](/canvas/abc)", "there is no canvas");
  assert.equal(formatReply("[x](javascript:alert(1))"), "[x](javascript:alert(1))", "only web and ClosedHand addresses become links");
});

test("an address cannot break out of its link", () => {
  for (const reply of ['https://a.example/"onmouseover="alert(1)', '[x](https://a.example/"onmouseover="alert(1))']) {
    const out = formatReply(reply);
    assert.doesNotMatch(out, /"onmouseover/, reply);
    assert.match(out, /&quot;onmouseover=&quot;/);
  }
});

test("the chat page formats bot replies through it", () => {
  assert.match(page, /div\.innerHTML = formatReply\(text\);/);
});

test("message times stay current instead of saying just now for ever", () => {
  assert.match(page, /when\.setAttribute\('data-ts', ts\)/);
  assert.match(page, /querySelectorAll\('\.msg-time\[data-ts\]'\)[\s\S]{0,200}msgTime\(el\.getAttribute\('data-ts'\)\)/);
});

test("the web chat prompt puts dashboard links on words and names memory as the dashboard does", () => {
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib", "engine.js"), "utf8");
  assert.match(engine, /A link goes on its words, written \[words\]\(\/dashboard#section\)/);
  assert.doesNotMatch(engine, /Check it out here: \/dashboard|make them curious|want to explore it/, "no bare path, no pitch");
  assert.match(engine, /"Pinned Facts" and "Context Notes" \(past conversations, condensed\) in Memory, "projects" and their goals on the Projects tab, and "preferences" \(what save_rule stores\) in Settings\./);
  const dashboard = fs.readFileSync(path.join(__dirname, "..", "webapp", "views", "dashboard.html"), "utf8");
  for (const name of ["Pinned Facts", "Context Notes", "<h2>Preferences</h2>", ">Projects</button>"]) assert.ok(dashboard.includes(name), `the dashboard still says ${name}`);
});

test("a reopened conversation shows what was said, not Closedhand's bookkeeping", () => {
  const start = page.indexOf("  function shownInThread(messages) {");
  const box = {};
  vm.runInNewContext(page.slice(start, page.indexOf("\n  }\n", start) + 4) + "\nthis.f = shownInThread;", box);
  const shown = box.f([
    { role: "assistant", content: "Just to confirm: send email?" },
    { role: "user", content: "[User moved on, action cancelled]" },
    { role: "assistant", content: "OK, cancelled." },
    { role: "user", content: "no, just pin the address here" },
    { role: "assistant", content: [{ type: "tool_use" }] },
    { role: "assistant", content: "Harbour House, 14 Quay Street" },
    { role: "user", content: "[The question lapsed unanswered, action cancelled]" },
    { role: "assistant", content: "OK, cancelled." },
  ]);
  assert.deepEqual([...shown].map((m) => m.content), ["Just to confirm: send email?", "no, just pin the address here", "Harbour House, 14 Quay Street"]);
  assert.equal((page.match(/shownInThread\(conv\.messages\)\.forEach/g) || []).length, 1, "one way of opening a conversation, Chat or a project's");
  assert.doesNotMatch(page, /thread\.messages\.forEach/, "nothing draws a thread unfiltered");
});

test("coming back to the tab, or a connection coming back, shows what arrived meanwhile, from every app", () => {
  const prefix = page.match(/  var REPLY_PREFIX = .*;\n/)[0] + page.match(/  var UPLOAD_LABEL = .*;\n  function theirOwn\(m\) \{[\s\S]*?\n  \}\n/)[0];
  const start = page.indexOf("  function sameWords(t) {");
  const box = {};
  vm.runInNewContext(prefix + page.slice(start, page.indexOf("\n  }\n", page.indexOf("  function missedSince(stored, shown) {", start)) + 4) + "\nthis.f = missedSince;", box);
  const stored = [
    { role: "user", content: "find me a hotel" },
    { role: "assistant", content: "On it, back in about ten minutes." },
    { role: "user", content: "[replying to Closedhand's message: \"On it\"] make it near the station", via: "whatsapp_linked" },
    { role: "assistant", content: "Three good ones: …", via: "whatsapp_linked" },
    { role: "assistant", content: "Reminder: iCloud storage" },
  ];
  const f = (shown) => [...box.f(stored, shown)].map((m) => m.content);
  assert.deepEqual(f(["find me a hotel", "On it, back in about ten minutes."]), [stored[2].content, "Three good ones: …", "Reminder: iCloud storage"], "a WhatsApp turn comes in too, the person's words with it");
  assert.deepEqual(f(["On it, back in about ten minutes.", "make it near the station"]), ["Three good ones: …", "Reminder: iCloud storage"], "their words shown live without the quoted reply still count as shown");
  assert.deepEqual(f(["Three good ones: …", "Reminder: iCloud storage"]), [], "nothing new");
  assert.deepEqual(f([]), [], "an empty page has nothing to anchor on");
  // A picture sent to an LLM that cannot see is kept with what was read from
  // it, for the LLM; the person's own words beside it are what was shown. The
  // description once came back as a "missed" message of theirs.
  const picture = [
    { role: "user", content: "[User uploaded file: att_1. Based on the image provided, here is a detailed description: a blue notice box [i] reading £9,870.] does this look right?", said: "does this look right?", files: [{ id: "att_1", name: "shot.jpg", mime: "image/jpeg" }] },
    { role: "assistant", content: "No - it's about £3,180 too high." },
  ];
  assert.deepEqual([...box.f(picture, ["does this look right?"])].map((m) => m.content), ["No - it's about £3,180 too high."], "their message as typed counts as shown");
  const before = [{ role: "user", content: "[User uploaded file: att_2. A receipt for £12.] is this the right total?" }, { role: "assistant", content: "Yes." }];
  assert.deepEqual([...box.f(before, ["is this the right total?"])].map((m) => m.content), ["Yes."], "and an older one with only the label");
  assert.match(page, /addMessage\(theirOwn\(m\), 'user', files\.map\(function \(f\) \{ return \{ name: f\.name, type: f\.mime \|\| '', size: f\.size \|\| 0, url: url\(f\) \}; \}\), m\.ts \|\| null, m\.via \|\| null\), m\.mark\);/, "shown as their words with the picture, never the description");
  assert.match(page, /var src = f\.url \|\| 'data:' \+ f\.type \+ ';base64,' \+ f\.data, el = null;\s*if \(f\.type && f\.type\.startsWith\('image\/'\)\) el = attPic\(src, f\.name\)/);
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib", "engine.js"), "utf8");
  assert.match(engine, /const sentTurn = \{ role: "user", content: `\$\{uploadLabel\} \$\{told\}`, said: userMessage \|\| "", \.\.\.\(sent\.length \|\| alsoSent\.length \? \{ files: \[\.\.\.sent, \.\.\.alsoSent\] \} : \{\}\) \};[\s\S]*?return \{ content: firstAttachmentContent, turn: sentTurn, settle \};[\s\S]{0,200}conversation\.push\(read\.turn\);/, "their words as typed, every file they sent");
  // Several files in one message: every one is kept and named for the LLM,
  // never "not sent to you" in the person's own message.
  const ws = fs.readFileSync(path.join(__dirname, "..", "lib", "web-chat-ws.js"), "utf8");
  assert.doesNotMatch(ws, /\[Also attached but not sent to you/);
  assert.match(ws, /await handleChatMessage\(userId, text, ws, fileData, project, msg\.spoken === true, more\.map\(\(o\) => \(\{ data: o\.data, name: o\.name \|\| "file", type: o\.type \|\| "" \}\)\), hello, [^\n]*msg\.cid : null, about && about\.where\);/);
  assert.match(engine, /for \(const f of Array\.isArray\(more\) \? more : \[\]\) \{[\s\S]{0,500}const id = saveAttachment\(userId, \{ \.\.\.fd, buffer: fd\.buffer \|\| buffer \}, `Sent in the chat: \$\{fd\.fileName \|\| f\.name\}`\);/);
  assert.match(engine, /\[Also sent with this message: \$\{alsoSent\.map\(\(f\) => `\$\{f\.name\} \(attachment_id \$\{f\.id\}\)`\)\.join\(", "\)\}\. Read each with view_attachment\.\]/);
  assert.equal((page.match(/var REPLY_PREFIX = /g) || []).length, 1, "one reading of a quoted reply");
  // A quote cut short opens whole, from the message it quotes when on the page.
  assert.match(page, /unfurlable\(quote, replied\[1\]\);/);
  assert.match(page, /more\.textContent = open \? 'Show less' : 'Show all';/);
  const finder = {};
  vm.runInNewContext(prefix + page.slice(start, page.indexOf("  function shownText(m)")) + page.slice(page.indexOf("  function quotedOriginal(kept) {"), page.indexOf("\n  }\n", page.indexOf("  function quotedOriginal(kept) {")) + 4) + "\nthis.f = quotedOriginal;",
    Object.assign(finder, { messagesEl: { querySelectorAll: () => [{ _raw: "Is there a reason the parcel is booked to go to:\n\n1 Fixture Mah. Sample Cad. No 4, Kat 2, 34000 Fixture" }] } }));
  assert.equal(finder.f("Is there a reason the parcel is booked to go to: 1 Fixture Mah. Sample Cad...."), "Is there a reason the parcel is booked to go to:\n\n1 Fixture Mah. Sample Cad. No 4, Kat 2, 34000 Fixture", "the whole message, not the copy kept with the reply");
  // Bubbles, times and icons read clearly (they all but vanished at 3 and 6 per cent).
  assert.match(page, /\.message\.bot \{\n\s*background: var\(--raised\);\n\s*color: var\(--fg\) !important;\n\s*border: 1px solid rgba\(var\(--fg-rgb\),0\.13\);/);
  assert.match(page, /\.conv-heading \{[^}]*font-weight: 600; color: rgba\(var\(--fg-rgb\), calc\(0\.7 \+ 0\.21 \* var\(--ink-lift, 0\)\)\); \}/);
  assert.doesNotMatch(page, /\.conv-heading \{[^}]*uppercase/, "no small capitals");
  assert.match(page, /div\._raw = raw;/, "each message keeps the text as sent");
  assert.match(page, /fetch\('\/api\/conversation' \+ \(projectId \? '\?project=' \+ encodeURIComponent\(projectId\) : ''\)\)[\s\S]{0,450}missedSince\(shownInThread\(conv\.messages\), shown\)/, "read from the conversation open here, Chat or a project's");
  assert.match(page, /if \(document\.visibilityState === 'visible' && isAuthenticated\) \{\n\s*connectChat\(\);\n\s*pollAgentStatus\(\);\n\s*catchUp\(\);/, "when the tab comes back");
  assert.match(page, /if \(_chatWasOpen\) catchUp\(\);\n\s*_chatWasOpen = true;/, "and when its connection comes back by itself");
});

test("the conversation uses the app's scale, set once, larger on touch screens", () => {
  const root = page.slice(page.indexOf("  :root {"), page.indexOf("  * { margin: 0; padding: 0; box-sizing: border-box; }"));
  for (const token of ["--chat-text: 1rem;", "--chat-input-min: 3rem;"]) assert.ok(root.includes(token), `touch default ${token}`);
  assert.match(root, /@media \(hover: hover\) and \(pointer: fine\) \{\n\s*:root \{\n\s*--chat-text: 0.9375rem;\n\s*--chat-text-sm: 0.8125rem;\n\s*--chat-meta: 0.6875rem;/, "computers get the dashboard's scale");
  assert.doesNotMatch(page, /font-size: 1.0625rem !important/, "no hero-sized messages");
  assert.doesNotMatch(page, /div\.style\.fontSize = '1rem'/, "no inline sizes overriding the scale");
  assert.match(page, /\.message \{\n\s*max-width: 85%;\n\s*padding: var\(--chat-pad\);\n\s*border-radius: 1.125rem;\n\s*font-size: var\(--chat-text\);/);
  assert.match(page, /\.docked-input \.input-textarea-wrap textarea \{\n\s*font-size: var\(--chat-text\);/);
  assert.match(page, /\.docked-input \.input-box-wrap:focus-within, \.docked-input \.input-box-wrap\.composing \{ transform: none; \}/, "the chat input does not zoom on focus");
  assert.match(page, /\.docked-input \.toolbar-btn \{ width: var\(--chat-control\); height: var\(--chat-control\);/);
  assert.match(page, /docked-input textarea \{[^}]*font-size: 1rem !important/, "phones keep 1rem in the input so the page does not zoom");
});

test("only a tab waiting for its own reply can call it stalled", () => {
  assert.match(page, /else if \(_awaitingReply\) armResponseWatchdog\(\);/);
  assert.match(page, /_awaitingReply = false; disarmResponseWatchdog\(\);/);
  assert.match(page, /_awaitingReply = true;\n\s*armResponseWatchdog\(\);/);
});

test("a line of dashes in a reply is a divider", () => {
  assert.equal(formatReply("Above\n---\nBelow"), 'Above<hr class="reply-rule">Below');
});

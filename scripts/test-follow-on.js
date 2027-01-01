// A long reply goes as two or three messages that follow on, on every chat;
// an email, a report or a PDF shows the break as a paragraph. Background work
// shows its progress as one live line on the web and one message elsewhere.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { parts, joined, sendParts, splitTelegram } = require("../lib/follow-on");

const reply = "Three good ones for 7 to 14 Oct:\n- Harbour House, £14\n\n[[next]]\n\n| Hotel | Per night |\n|---|---|\n| Harbour House | £14 |\n[[next]]\nPrices move; check Agoda too.";

test("a reply splits at each break line, and only there", () => {
  assert.deepEqual(parts(reply), ["Three good ones for 7 to 14 Oct:\n- Harbour House, £14", "| Hotel | Per night |\n|---|---|\n| Harbour House | £14 |", "Prices move; check Agoda too."]);
  assert.deepEqual(parts("Just one line."), ["Just one line."]);
  assert.deepEqual(parts("Talking about [[next]] inline stays whole."), ["Talking about [[next]] inline stays whole."]);
  assert.equal(joined(reply).includes("[[next]]"), false);
  assert.match(joined(reply), /£14\n\n\| Hotel/);
});

test("parts are sent in order, one at a time", async () => {
  const sent = [];
  const first = await sendParts(reply, async (p) => { sent.push(p); return { id: sent.length }; }, 0);
  assert.equal(sent.length, 3);
  assert.deepEqual(first, { id: 1 }, "callers tracking the reply get the first message");
});

test("a part refused after others went out is never sent again from the start", async () => {
  const offline = () => Object.assign(new Error("not connected"), { notSent: true });
  await assert.rejects(sendParts(reply, async () => { throw offline(); }, 0), (e) => e.notSent === true, "nothing went out, so it may go again");
  let n = 0;
  await assert.rejects(sendParts(reply, async () => { if (++n === 2) throw offline(); }, 0), (e) => e.notSent === false);
});

test("Telegram's sender splits too, wherever it is called from", async () => {
  const sent = [];
  const bot = splitTelegram({ sendMessage: async (chat, text) => { sent.push([chat, text]); return { message_id: sent.length }; } });
  await bot.sendMessage(7, "Hello [[next]] stays whole");
  await bot.sendMessage(7, "A\n[[next]]\nB");
  assert.deepEqual(sent.map((s) => s[1]), ["Hello [[next]] stays whole", "A", "B"]);
  assert.equal(splitTelegram(bot), bot, "wrapped once");
  assert.equal((read("index.js").match(/splitTelegram\(require\("\.\/lib\/telegram-in-app"\)\.telegramInApp\(new TelegramBot\(/g) || []).length, 1, "the one place the bot is made");
});

test("every chat app sender and every non-chat output handles breaks", () => {
  assert.match(read("lib/platforms/whatsapp-linked.js"), /sendParts\(message, \(part\) => sendLinkedMessage\(chatId, part, messageId\)\)/);
  assert.match(read("lib/platforms/telegram.js"), /follow\.parts\(reply\)\.map\(\(text\) => \(\{ text \}\)\)/, "a Telegram reply goes in its parts");
  assert.match(read("lib/assistant-email.js"), /text = require\('\.\/follow-on'\)\.joined\(text\);/, "an email is one message");
  assert.match(read("lib/services/tts.js"), /speechText\(require\("\.\.\/follow-on"\)\.joined\(text\)\)/, "read aloud as paragraphs");
  assert.match(read("webapp/views/dashboard.html"), /md = String\(md\)\.replace\(\/\^\[ \\t\]\*\\\[\\\[next\\\]\\\]\[ \\t\]\*\$\/gm, ''\);/);
});

test("the web chat shows the parts as separate messages", () => {
  const page = read("webapp/views/index.html");
  const start = page.indexOf("  function followOnParts(text) {");
  const box = {};
  vm.runInNewContext(page.slice(start, page.indexOf("\n  }\n", start) + 4) + "\nthis.f = followOnParts;", box);
  assert.deepEqual([...box.f(reply)], parts(reply), "the same split as the server");
  assert.match(page, /if \(!live \|\| i === 0\) \{ var el = addOneMessage\(part, role, null, ts, text, via, i === 0 \? visuals : null\); if \(i === 0\) first = el; \}/);
  assert.match(page, /else setTimeout\(function \(\) \{ addOneMessage\(part, role, null, ts, text, via\); \}, i \* 900\);/, "a beat apart when live");
});

test("the model is told: the answer in chat at the question's size, answer first, parts past a screen, pages only as an extra", () => {
  const { responsePresentation } = require("../lib/response-presentation");
  const guide = responsePresentation("web");
  assert.match(guide, /Answer in chat, at the question's size: the reply itself carries the answer, so they never have to open something else to get it\./);
  assert.match(guide, /Lead with the answer \(the decision, the picks, the yes or no, the time\), then give only what they need to act on it or trust it/);
  assert.match(guide, /when they ask for depth, give it/);
  assert.match(guide, /the answer in the first, and each one a whole thought\. Put a line holding only \[\[next\]\] between them\. Never split a short reply, and never more than three parts\./);
  assert.doesNotMatch(guide, /caveat or next step/, "no set part for a caveat, which the model filled every time");
  const engine = read("lib/engine.js");
  assert.doesNotMatch(engine, /ANSWER AT THE QUESTION'S SIZE/, "the length rule lives in one place, RESPONSE PRESENTATION");
  // Said again where the model writes: a length to be right at, what may go
  // past it, what is never left out, asking what only they know and offering
  // the next step.
  const usual = engine.match(/const USUAL = "([^"]*)";/)[1];
  const turn = engine.match(/const ANSWER_SIZE_TURN = "(\[[^"]*)" \+ USUAL \+ "\]";/)[1] + usual + "]";
  for (const said of ["Most replies are right at 40 to 100 words", "Go past that only for what they asked to have in full: detail, an explanation, a list, a comparison, steps, wording to use, everything they need to sort out or think about", "Never leave out something important they would not think to ask", "any deadline", "in whole sentences, the way you would explain it to a friend out loud", "If the best answer turns on something only they know, ask it.", "offer it in one line", "split it with [[next]]"]) assert.ok(turn.includes(said), said);
  assert.doesNotMatch(engine, /as briefly as it can be/, "never brevity first: it cut what mattered");
  assert.match(guide, /A page is its own piece of work, made whenever one serves the person better than a chat reply can/);
  assert.match(guide, /not as a copy of the chat reply/);
  assert.match(guide, /Call it a page, never a report or a document: documents are the files the person keeps in Memory\./);
  assert.match(guide, /No throat-clearing \("Here's…", "Great question"\) and no stock filler phrases/, "the one stop-slop rule that showed an effect, in place of the whole skill");
  assert.match(guide, /A name or term in a language other than the one they write to you in \(a shop, a form, a procedure\) goes as it is written there, since that is what they will see and say, with it in their language in brackets the first time/, "local names stay usable and readable");
  const fs2 = require("node:fs"), path2 = require("node:path");
  assert.equal(fs2.existsSync(path2.join(__dirname, "../skills/stop-slop")), false, "the always-on skill cost about 600 uncached tokens a call for little change");
});

test("research goes to the background at the start, with a note written from the request", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /UP-FRONT HANDOFF: When a request plainly needs several sites or many steps/);
  assert.match(engine, /purpose: "handover", timeoutMs: 6000/);
  assert.doesNotMatch(engine, /I'm continuing this in the background\. I'll bring the result back here when it finishes\./, "no stock sentence");
  assert.match(read("lib/tools/definitions.js"), /name: "agent_start",\n(.*\n){0,3}\s*core: true,/, "always loaded");
});

test("background progress: a live line on the web and in chat apps, and elsewhere a line at three minutes and one more five after", () => {
  const agents = read("lib/agents.js");
  const start = agents.indexOf("function progressParts");
  const box = {};
  vm.runInNewContext(agents.slice(start, agents.indexOf("// --- Build agent system prompt ---")) + "\nthis.live = liveLine; this.still = stillWorking;", box);
  assert.equal(box.live("Searching the web... (8m so far)", 8 * 60000), "Searching the web · 8 min");
  assert.equal(box.still("Searching the web... (8m so far)", 8 * 60000), "Still on it, about 8 minutes in: searching the web. I'll send the answer here when it's done.");
  assert.match(agents, /if \(!hasWebChatConnection\(userId\)\) return;/, "the web chat's line follows every task, whichever app it came from (2026-12-10)");
  assert.match(agents, /sendToUser\(userId, \{ type: "agent_progress", taskId, title: resumeState\?\.title \|\| null, action: progressParts\(status, 0\)\.action, startedAt, project: projectId \|\| null, inPlace: !!resumeState\?\.runtime\?\.inPlace, sandbox: watched, waiting, content: liveLine\(status, Date\.now\(\) - startTime\) \}\);/);
  // By time, not by steps: a task of a few slow steps went ten minutes
  // without a word (2026-12-01). At the start of every step.
  assert.match(agents, /const CHAT_STILL_FIRST_MS = 3 \* 60 \* 1000;\nconst CHAT_STILL_EVERY_MS = 5 \* 60 \* 1000;\nconst CHAT_STILL_MOST = 2;/);
  assert.match(agents, /if \(now - lastChatPingAt < \(chatPings \? CHAT_STILL_EVERY_MS : CHAT_STILL_FIRST_MS\)\) return;/);
  assert.match(agents, /iteration\+\+;\n[^\n]*\n[^\n]*\n\s+await stillOnIt\(\);/);
  assert.match(agents, /if \(platform !== "web" && deliveredNow && !require\("\.\/task-line"\)\.has\(taskId\)\) await sendToPlatform\(platform, chatId, friendlyStatus\);/, "a file sent is still said at once where no line shows it (lib/task-line.js)");
  // The web line from the start and after every step, never after ten steps
  // and two minutes as the chat apps' message is.
  assert.match(agents, /showLive\(resumedFrom \? describeAgentProgress\(resumedFrom\.name, 0, \[\], model, 0, resumedFrom\.input\) : "Getting started"\);/, "taken up again, the step it is on, never starting over (2026-12-08)");
  assert.match(agents, /if \(!require\("\.\/status-feed"\)\.isHidden\(block\.name\)\) \{\n\s*lastStatus = describeAgentProgress\(block\.name, toolCallCount, \[\.\.\.toolsUsed\], model, Date\.now\(\) - startTime, block\.input\);\n\s*showLive\(lastStatus\);\n\s*\}\n\s*let result = await withinAllowance\(/, "each step as it starts (scripts/test-progress-text.js)");
  assert.match(agents, /const progressEntry = \{ text: friendlyStatus, action: progressParts\(friendlyStatus, 0\)\.action,/, "kept, for the line after a reload");
  const server = read("webapp/server.js");
  assert.match(server, /return \{ id: t\.id, title: t\.title \|\| null, action, startedAt: t\.created_at, project: \(t\.runtime && t\.runtime\.projectId\) \|\| null, inPlace: !!\(t\.runtime && t\.runtime\.inPlace\), sandbox: \(asked && asked\.kind === "sign_in"\) \|\| !!\(t\.runtime && t\.runtime\.watched\), waiting: !!asked \};/);
  assert.match(server, /res\.json\(\{ active, completedToday, completedTotal, failed, avgDuration, running \}\);/);
  assert.match(read("lib/task-delivery.js"), /sendToUser\(String\(row\.user_id\), \{ type: "agent_progress", taskId: row\.id, done: true \}\)/, "the line goes when the result lands, wherever it lands");
  const page = read("webapp/views/index.html");
  assert.match(page, /if \(msg\.type === 'agent_progress'\) \{ agentLiveLine\(msg\); return; \}/);
  assert.ok(page.indexOf("if (msg.type === 'agent_progress')") < page.indexOf("armResponseWatchdog();\n"), "progress never arms the reply watchdog");
  // The clock ticks on the page; the line comes back after a reload, in its
  // own conversation, and a line whose task ended finishes.
  const clock = {};
  vm.runInNewContext(page.slice(page.indexOf("  function liveAge(ms) {"), page.indexOf("  function tickLive() {")) + "\nthis.age = liveAge;", clock);
  assert.deepEqual([0, 42e3, 12 * 60e3 + 5e3, 63 * 60e3].map(clock.age), ["0:00", "0:42", "12:05", "1 h 3 min"]);
  assert.match(page, /if \(!lineShowsHere\(msg\)\) \{ if \(line\) line\.remove\(\); return; \}/);
  // Asked in Chat about a project, the line is in Chat, and in the project's
  // conversation; a task of the project's own stays out of Chat (2026-12-21).
  const where = (open, msg) => {
    const box = { _openProject: open ? { id: open } : null };
    vm.runInNewContext(page.slice(page.indexOf("  function lineShowsHere(msg) {"), page.indexOf("  function agentLiveLine(msg) {")) + "\nthis.shows = lineShowsHere;", box);
    return box.shows(msg);
  };
  assert.equal(where(null, { project: "p1", inPlace: true }), true, "asked in Chat about the project");
  assert.equal(where("p1", { project: "p1", inPlace: true }), true, "and with the project open");
  assert.equal(where("p2", { project: "p1", inPlace: true }), false);
  assert.equal(where(null, { project: "p1" }), false, "the project's own work");
  assert.equal(where(null, { project: null }), true);
  assert.equal(where("p1", { project: null }), false);
  assert.equal(where("p1", { done: true }), true, "no project said: wherever it is");
  assert.match(page, /if \(hasMessages\) running\.forEach\(function \(t\) \{ agentLiveLine\(\{ taskId: t\.id, title: t\.title \|\| null, action: t\.action, startedAt: t\.startedAt, project: t\.project \|\| null, inPlace: !!t\.inPlace, sandbox: !!t\.sandbox, waiting: !!t\.waiting, restore: true \}\); \}\);/);
  assert.match(page, /if \(msg\.restore && line\.querySelector\('\.agent-live-text'\)\.textContent\) \{ tickLive\(\); return; \}/, "the poll brings a line back, never overwrites the live step");
  assert.match(page, /if \(!running\.some\(function \(t\) \{ return agentLiveId\(t\.id\) === el\.id; \}\)\) finishLive\(el\);/);
  assert.match(page, /line\.querySelector\('\.agent-live-text'\)\.textContent = said \|\| 'Done';/);
  assert.match(page, /@media \(prefers-reduced-motion: reduce\) \{\n\s*\.agent-live, \.agent-live-text/, "still for reduced motion");
});

test("a long reply without marks is split anyway: the answer, then the rest in one or two parts", () => {
  const { withBreaks } = require("../lib/follow-on");
  const answer = "**A taxi is the answer.** About £20 to £28 and 30 to 50 minutes door to door, less at your 13:25 landing.";
  const table = "| Option | Cost |\n|---|---|\n" + Array.from({ length: 8 }, (_, i) => `| Option ${i} with a fairly long description of what it is | £${i} |`).join("\n");
  const tips = "**Two things that catch people out.** " + "Terminal 3 has its own pickup zone for app cars, away from the taxi rank. ".repeat(5);
  const close = "Ignore anyone offering a taxi inside the terminal.";
  const long = [answer, table, tips, close].join("\n\n");
  const split = parts(withBreaks(long));
  assert.equal(split.length, 3);
  assert.equal(split[0], answer, "the answer stands alone first");
  assert.ok(split[1].startsWith("| Option"));
  assert.ok(split[2].startsWith("**Two things"), "the rest splits at the paragraph nearest the middle");

  assert.equal(withBreaks("Short reply."), "Short reply.");
  const marked = "A long one.\n[[next]]\n" + "x".repeat(1200);
  assert.equal(withBreaks(marked), marked, "the model's own breaks are kept");
  const leadIn = ["Here is what I found:", table, tips, close].join("\n\n");
  assert.equal(withBreaks(leadIn), leadIn, "a lead-in is not an answer to stand alone");
  const headed = [answer, "### Options", table, tips].join("\n\n");
  assert.ok(!parts(withBreaks(headed)).some((p) => /^### Options$/.test(p.trim())), "a heading never ends a part");
});

test("replies and delivered results get the fallback before they are saved or sent", () => {
  assert.match(read("lib/engine.js"), /finalText = require\("\.\/follow-on"\)\.withBreaks\(finalText\);\n[\s\S]{0,300}?finalText = await require\("\.\/draft-review"\)\.withReview\(finalText, madeDraft, [^\n]+\n[\s\S]{0,300}?finalText = require\("\.\/signed-out"\)\.withSignInLine\(finalText, [^\n]+\n[\s\S]{0,160}?finalText = await require\("\.\/signed-out"\)\.withSandboxLink\(finalText\);\n[^\n]*\n\s*finalText = require\("\.\/mac-read"\)\.withMacLine\(finalText, messages\);\n(?:[^\n]*\n){2}\s*\/\/ A reply in a project starts with its emoji \(lib\/projects\.js\)\.\n\s*const marked = await projects\.markReply\(userId, finalText\);\n[\s\S]{0,200}?finalText = require\("\.\/plain-dashes"\)\.noEmDashes\(marked\.text\);\n\s*conversation\.push/);
  // A delivered result gets the breaks first; a draft the task changed follows as its own part (lib/draft-review.js).
  assert.match(read("lib/task-delivery.js"), /: require\("\.\/follow-on"\)\.withBreaks\(t\)\);\n\s*const shown = marked && report \? await require\("\.\/draft-review"\)\.withReview\(inParts\(marked\), row\.runtime\?\.shownDraft \|\| null, [^\n]+\) : inParts\(marked\);/);
});

test("web research in the foreground moves to the background after 40 seconds, other work after 100, once three rounds of tools have run", () => {
  const engine = read("lib/engine.js");
  // A slow LLM passed the clock in two rounds and a third of replies went to a task.
  assert.match(engine, /const HANDOVER_ROUNDS = 3;/);
  assert.match(engine, /&& \(waitMet \|\| \(toolsUsed\.size > 0 && toolRounds >= HANDOVER_ROUNDS && !onTheMac\(\)\n/);
  assert.match(engine, /if \(response\.stop_reason === "tool_use"\) \{\n\s*toolRounds\+\+;/);
  assert.match(engine, /const RESEARCH_HANDOVER_MS = 40 \* 1000;/);
  assert.match(engine, /const RESEARCH_TOOLS = \/\^\(web_search\|web_fetch\|watch_video\|sandbox_browse\)\$\/;/);
  // Research time counts from the first research step, the whole reply from its start.
  assert.match(engine, /Date\.now\(\) - responseStartTime > HANDOVER_MS\n\s*\|\| \(firstResearchAt !== null && Date\.now\(\) - firstResearchAt > RESEARCH_HANDOVER_MS\)/);
  assert.match(engine, /if \(firstResearchAt === null && RESEARCH_TOOLS\.test\(block\.name\)\) firstResearchAt = Date\.now\(\);/);
});

// A progress line was fixed and installed, and an open page went on without
// it: nothing told the page there was a newer one (2026-12-21).
test("a page left open through an update loads the new one by itself, never over something unsent, and once", () => {
  const page = read("webapp/views/index.html");
  const code = page.slice(page.indexOf("  var _pageVersion = "), page.indexOf("  // Stall watchdog"));
  const open = (over = {}) => {
    const kept = {}, box = { reloads: 0, _awaitingReply: false, pendingMessages: [], pendingFiles: [], input: { value: "" }, window: {},
      document: { documentElement: { getAttribute: () => "old" }, getElementById: () => null },
      sessionStorage: { getItem: (k) => kept[k] || null, setItem: (k, v) => { kept[k] = v; } }, ...over };
    box.location = { reload() { box.reloads++; } };
    vm.runInNewContext(code + "\nthis.fresh = freshPage; this.newer = () => _newerPage;", box);
    return box;
  };
  const idle = open();
  assert.equal(idle.fresh("old"), false); assert.equal(idle.fresh(undefined), false); assert.equal(idle.reloads, 0);
  assert.equal(idle.fresh("new"), true); assert.equal(idle.fresh("new"), false); assert.equal(idle.reloads, 1, "once for each new page");
  for (const busy of [{ input: { value: "half a mess" } }, { pendingFiles: [1] }, { pendingMessages: [1] }, { _awaitingReply: true }, { window: { _conversation: { state: () => "listening" } } },
    { document: { documentElement: { getAttribute: () => "old" }, getElementById: () => ({ classList: { contains: () => true } }) } }]) {
    const b = open(busy);
    assert.equal(b.fresh("new"), false); assert.equal(b.reloads, 0); assert.equal(b.newer(), "new", "kept for when the tab is out of sight");
  }
  assert.match(page, /if \(freshPage\(data\.page\)\) return;/, "asked each time it connects, as after an update");
  assert.match(page, /if \(document\.hidden && _newerPage\) freshPage\(_newerPage\);/);
  assert.match(page, /_connectingSince = 0;\n\s*setTimeout\(connectChat, 5000\);/, "and it keeps trying while Closedhand starts again");
  assert.match(read("webapp/server.js"), /res\.json\(\{ token, wsUrl: "\/chat", page: assets\.pageVersion\("index\.html"\) \}\);/);
  const assets = require("../webapp/assets");
  let sent = ""; assets.sendPage({ req: { headers: {}, query: {} }, vary() { return this; }, set() {}, type() { return this; }, send(h) { sent = h; } }, "index.html");
  assert.ok(sent.includes(`<html data-page-version="${assets.pageVersion("index.html")}"`), "the page says which it is, as the server does");
  assert.notEqual(assets.pageVersion("index.html"), assets.pageVersion("login.html"));
});

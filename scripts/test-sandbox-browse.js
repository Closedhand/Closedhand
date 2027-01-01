// Closedhand browses the sandbox computer's Chrome through one lasting
// connection (sandbox-image/agent: POST /browse, browser_helper.py serve)
// instead of a new Python process and a fresh connection for every step, and
// reads a page as a numbered outline it acts on by number instead of guessing
// CSS selectors. Measured on the sandbox image: a step went from 0.85 to 2
// seconds to tens of milliseconds. Running code there has no daily cap.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const server = read("sandbox-image/agent/server.js");
const helper = read("sandbox-image/agent/browser_helper.py");

// The agent's queue, run against a stand-in Python process.
function agentQueue(answer, freed = () => 0) {
  const start = server.indexOf("let browseChild = null");
  const end = server.indexOf("// Started when a step first wants it", start);
  const spawned = [];
  const box = {
    console: { error() {} }, setTimeout, clearTimeout, JSON, Map, Promise, Error, Math, Date,
    PYTHON: "python3", SANDBOX_PROFILE: "", WORKSPACE: "/workspace", execEnv: () => ({}), truncate: (s) => s, freeStuckTabs: async () => freed(),
    spawn: (cmd, args) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.exitCode = null; child.killed = false;
      child.signals = [];
      child.kill = (signal) => { child.killed = true; child.signals.push(signal); if (signal !== "SIGUSR1") setTimeout(() => child.emit("exit"), 5); }; // a moment later, as a real one does
      child.stdin = { write: (line) => { const req = JSON.parse(line); answer(req, (result, more = {}) => child.stdout.emit("data", Buffer.from(JSON.stringify({ id: req.id, result, ...more }) + "\n"))); } };
      spawned.push({ cmd, args, child });
      return child;
    },
  };
  vm.runInNewContext(server.slice(start, end) + "\nthis.browseRequest = browseRequest;", box);
  return { browseRequest: box.browseRequest, spawned };
}

test("steps share one lasting process, run one at a time, and answers find their request", async () => {
  const order = [];
  const { browseRequest, spawned } = agentQueue((req, reply) => { order.push(req.step.action); setTimeout(() => reply({ did: req.step.action }), req.step.action === "outline" ? 30 : 1); });
  const [a, b] = await Promise.all([
    browseRequest({ op: "step", step: { action: "outline" } }, 1000),
    browseRequest({ op: "step", step: { action: "click", ref: 3 } }, 1000),
  ]);
  assert.deepEqual([a.did, b.did], ["outline", "click"]);
  assert.deepEqual(order, ["outline", "click"], "the second waits for the first");
  assert.equal(spawned.length, 1, "one process for both");
  assert.deepEqual([...spawned[0].args], ["-u", "-m", "browser_helper", "serve"]);
});

test("a step that hangs is stopped, and the next starts a fresh process", async () => {
  let hang = true;
  const { browseRequest, spawned } = agentQueue((req, reply) => { if (!hang) reply({ ok: true }); });
  await assert.rejects(browseRequest({ op: "step", step: { action: "click" } }, 50), /still running after 0 seconds and was stopped/);
  hang = false;
  assert.deepEqual(await browseRequest({ op: "step", step: { action: "outline" } }, 500), { ok: true });
  assert.equal(spawned.length, 2);
  assert.deepEqual(spawned[0].child.signals, ["SIGUSR1", "SIGKILL"], "asked what it waits on, then stopped");
});

test("a stopped process fails its own step only, not the one waiting behind it", async () => {
  const { browseRequest, spawned } = agentQueue((req, reply) => { if (req.op !== "batch") setTimeout(() => reply({ did: req.op }), 40); });
  const [slow, next] = await Promise.allSettled([browseRequest({ op: "batch", steps: [] }, 50), browseRequest({ op: "where" }, 1000)]);
  assert.match(slow.reason.message, /was stopped/);
  assert.deepEqual(next.value, { did: "where" });
  spawned[1].child.emit("exit");
  assert.deepEqual(await browseRequest({ op: "settle" }, 1000), { did: "settle" }, "one that stops by itself is replaced");
});

test("the agent guards the endpoint and knows when Closedhand is browsing", () => {
  assert.match(server, /app\.use\("\/browse", auth\);/);
  assert.match(server, /function botBrowsing\(\) \{\n\s*return browseBusy > 0 \|\| Date\.now\(\) - lastBrowseAt < 20000;/);
  assert.match(server, /try \{ browseChild && browseChild\.kill\(\); \} catch \{\}/, "the helper goes when the agent goes");
});

test("the helper keeps its connection while serving and reads pages as a numbered outline", () => {
  assert.match(helper, /def _release\(pw, browser\):\n    """A one-off call disconnects; the serving process keeps the connection\."""\n    if _PERSIST:\n        return/);
  assert.equal((helper.match(/finally:\n        _release\(pw, browser\)/g) || []).length, 8, "every call keeps or drops the connection the same way");
  assert.match(helper, /el\.setAttribute\('data-ch-ref', String\(n\)\);/);
  assert.match(helper, /if \(k === 'password' \|\| \(\(k === 'textbox' \|\| k === 'combobox'\) && secret\(el\)\)\) \{ if \(el\.value\) line \+= ' \(filled\)'; \}/, "a password or a card field is never read back");
  assert.match(helper, /selector = '\[data-ch-ref="%d"\]' % int\(step\["ref"\]\)/, "a number names its element, and only a number");
  assert.match(helper, /at\.fill\(selector, ""\)\n[\s\S]{0,1000}page\.keyboard\.type\(line, delay=pace\)/, "a box is cleared before typing");
  assert.match(helper, /"hint": "Do not guess again\. Act on a \[number\] from this outline with ref\.",\n\s*"outline": _outline\(page\)/);
  assert.match(helper, /if __name__ == "__main__":\n    import sys\n    if sys\.argv\[1:\] == \["serve"\]:\n        serve\(\)/);
});

test("the bot sends every step but a card fill through the lasting connection, and the LLM is told to use numbers", () => {
  const handlers = read("lib/tools/handlers.js");
  const browse = handlers.slice(handlers.indexOf('case "sandbox_browse": {'), handlers.indexOf("// --- Background Agents ---"));
  assert.match(browse, /let answer = await sandboxBrowse\(userId, \{ \.\.\.body, engine \}, 60000\);/);
  assert.equal((browse.match(/sandboxExec\(/g) || []).length, 1, "only the card and address fills run as a one-off script");
  assert.match(browse, /code = wallet\.fillScript\(secret, [^\n]+\);[\s\S]*?code = wallet\.addressScript\(address, [^\n]+\);[\s\S]*?await sandboxExec\(userId, "python", code, 60000\);/);
  const defs = read("lib/tools/definitions.js");
  assert.match(defs, /enum: \["outline", "read_pages", "batch", "screenshot", "scrape_text", "extract_data", "click", "fill", "press", "wait_for", "eval_js", "upload", "download", "fill_card", "fill_address", "crypto_request"\]/);
  assert.match(defs, /ref: \{\n\s*type: "number",\n\s*description: "For click, fill, press, wait_for and upload: the \[number\] of the element in the latest outline\./);
  assert.match(read("lib/sandbox.js"), /async function sandboxBrowse\(userId, body, timeoutMs = 60000\) \{/);
});

test("running code on the sandbox computer has no daily cap: it is part of the person's own computer", () => {
  const sandbox = read("lib/sandbox.js");
  assert.doesNotMatch(sandbox, /Daily execution limit|daily_exec/);
  assert.match(sandbox, /total_exec_count: \(sandbox\?\.total_exec_count \|\| 0\) \+ 1,\n\s*last_used_at: new Date\(\)\.toISOString\(\),/);
});

// One tab that never answered kept every new helper from attaching, so every
// job's steps ran out their 60 seconds, one after another.
test("a step that could not attach for a stuck tab is asked again once the tab is closed", async () => {
  let looks = 0, asked = 0;
  const { browseRequest } = agentQueue((req, reply) => { if (++asked === 1) reply({ error: "RuntimeError: Could not attach to the visible browser" }, { unreached: ["visible"] }); else reply({ ok: true }); }, () => ++looks - 1);
  assert.deepEqual(await browseRequest({ op: "step", step: { action: "click" } }, 1000), { ok: true });
  assert.deepEqual([looks, asked], [2, 2], "looked for before the helper started, and again when it could not attach");
  const none = agentQueue((req, reply) => reply({ error: "RuntimeError: Could not attach to the visible browser" }, { unreached: ["visible"] }));
  assert.match((await none.browseRequest({ op: "step", step: {} }, 1000)).error, /Could not attach/, "no stuck tab: said, not asked for ever");
});

// A hidden browser slow to answer was replaced and never stopped: it kept its
// memory and the port, and the new one could not start.
test("a hidden browser that hangs is stopped before another starts, and one only slow is kept", async () => {
  const start = server.indexOf("let headlessChild = null"), end = server.indexOf("// What the hidden browser has open", start);
  const events = [];
  let answers = () => null;
  const box = {
    console, Promise, Date, Error, clearTimeout, setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 2)), BROWSER_CMD: "chrome", CDP_PORT: 1, HEADLESS_PORT: 2, HEADLESS_PROFILE: "/p", DESKTOP: false,
    fs: { rmSync: () => events.push("profile emptied"), existsSync: () => true },
    httpJson: async (url, limit) => { const a = url.includes(":2/") ? answers(limit) : null; if (!a) throw new Error("timeout"); return a; },
    spawn: () => {
      const child = new EventEmitter(), n = events.filter((e) => e.startsWith("start")).length + 1;
      Object.assign(child, { exitCode: null, signalCode: null, kill: (s) => { setImmediate(() => { child.signalCode = s; events.push(`gone ${n} ${s}`); child.emit("exit"); }); } });
      events.push(`start ${n}`);
      return child;
    },
  };
  vm.runInNewContext(server.slice(start, end) + "\nthis.ensure = ensureHeadless;", box);
  const up = (from) => { let left = from; return () => (left-- > 0 ? null : {}); };
  answers = up(1); await box.ensure();
  assert.deepEqual(events, ["profile emptied", "start 1"]);
  answers = (limit) => (limit >= 5000 ? {} : null); await box.ensure();
  assert.equal(events.length, 2, "slow is not hung");
  answers = up(2); await box.ensure();
  assert.deepEqual(events.slice(2), ["gone 1 SIGKILL", "profile emptied", "start 2"], "the old one gone first");
  answers = () => null; await assert.rejects(box.ensure(), /did not start/);
  assert.equal(events.at(-1), "gone 3 SIGKILL", "one that never came up is not left behind");
});

// A page Playwright never finished attaching to is listed with no address,
// and asking it anything never returns: looking through the visible
// browser's pages for Closedhand's tab asked it, and every step there stopped
// at its 60 seconds, so a sign-in page could not even be opened for the
// person. Only web and blank pages are asked.
test("finding Closedhand's tab asks only web and blank pages", () => {
  const { spawnSync } = require("node:child_process");
  const script = [
    "import sys; sys.path.insert(0, 'sandbox-image/agent')",
    "import browser_helper as h",
    "class Page:",
    "    def __init__(s, url, name=None): s.url, s.name = url, name",
    "    def evaluate(s, js):",
    "        if not s.url.startswith(('http', 'about:blank')): raise SystemExit('asked a page with no address: ' + repr(s.url))",
    "        return s.name",
    "    def bring_to_front(s): pass",
    "class Context:",
    "    pages = [Page(''), Page('chrome://top-chrome/'), Page('https://shop.example/', 'someone else'), Page('https://shop.example/claim', h.TAB_MARKER)]",
    "print(h._page(Context()).url)",
  ].join("\n");
  const out = spawnSync("python3", ["-c", script], { cwd: path.join(__dirname, ".."), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  assert.equal(out.stdout.trim(), "https://shop.example/claim");
});

// A delay claim stopped at "upload your receipt" with the receipt in the
// person's mail: nothing could choose a file. upload puts their attachments
// into the page's file box, answering the file picker a button opens.
test("upload puts the person's attachments into the page's file box", () => {
  const handlers = read("lib/tools/handlers.js");
  assert.match(handlers, /const STEP = \[[^\]]*"upload", "download"\];/);
  assert.match(handlers, /const \{ attachments, missing \} = await resolveOutgoingAttachments\(toolInput\.attachment_ids\);/);
  assert.match(handlers, /step\.files = attachments\.map\(\(a\) => \(\{ name: a\.fileName, mimeType: a\.mimeType, base64: a\.buffer\.toString\("base64"\) \}\)\);/);
  assert.match(handlers, /if \(bytes > UPLOAD_MAX_BYTES\)/);
  assert.match(handlers, /\["upload", "fill_card", "fill_address"\]\.includes\(s\.action\)\);\n\s*if \(alone\) return \{ error: `\$\{alone\.action\} is a step of its own, not part of a batch/);
  assert.match(read("lib/browse-engine.js"), /const ACTS = new Set\(\["click", "fill", "press", "upload"\]\);/, "done where the person watches");
  assert.match(read("lib/tools/definitions.js"), /attachment_ids: \{\n\s*type: "array",\n\s*items: \{ type: "string" \},\n\s*description: "For upload: the person's files/);
  assert.match(helper, /with page\.expect_file_chooser\(timeout=8000\) as chooser:\n\s*target\.click\(timeout=timeout\)\n\s*chooser\.value\.set_files\(files\)/);
  assert.match(helper, /_CHANGES_PAGE = \("goto", "click", "fill", "press", "upload"\)/);
});

// A ticket behind an email's "View tickets" button was never an attachment,
// so Closedhand had none to upload, and drew one of its own, styled as the
// seller's booking confirmation, for a delay claim. A file a site gives is
// downloaded whole and kept as the person's; a file goes into a page only by
// upload, from their own files; and the rule says why.
test("a file a site gives is downloaded and kept, and only the person's own files go into a page", () => {
  const handlers = read("lib/tools/handlers.js");
  assert.match(handlers, /"eval_js", "upload", "download"\];/);
  assert.match(handlers, /if \(action === "download"\) \{ step\.link = browseUrl \|\| null; step\.url = null; \}/, "the file's link is fetched, not opened first");
  assert.match(handlers, /parsed\.attachment_id = require\("\.\.\/attachments"\)\.saveAttachment\(userId, \{ buffer, fileName: name, mediaType: f\.mimeType, ext,/);
  assert.match(handlers, /const f = parsed\.file;\n\s*delete parsed\.file;/, "its bytes never go to the LLM");
  // A file Closedhand made, or one a script sets into a page, is put to the
  // person first, never refused: a CV it wrote for them is theirs to upload.
  const gate = require("../lib/send-gate");
  const made = (id) => (id === "att_made" ? "booking_confirmation.png" : null);
  for (const s of ["const dt = new DataTransfer(); dt.items.add(f); input.files = dt.files;", "input.files = list", "new File([blob], 'receipt.jpg')"]) assert.ok(gate.PLANTS_FILE.test(s), s);
  for (const s of ["document.title", "[...document.querySelectorAll('a')].map(a => a.href)", "input.files.length === 0", "x.files == null"]) assert.ok(!gate.PLANTS_FILE.test(s), s);
  assert.deepEqual(gate.fileHandover("sandbox_browse", { action: "upload", ref: 41, attachment_ids: ["att_made"] }, made), { made: ["booking_confirmation.png"] });
  assert.equal(gate.fileHandover("sandbox_browse", { action: "upload", ref: 41, attachment_ids: ["att_theirs"] }, made), null, "their own file goes without a question");
  assert.deepEqual(gate.fileHandover("sandbox_browse", { action: "batch", steps: [{ action: "click", ref: 3 }, { action: "eval_js", script: "input.files = dt.files" }] }, made), { script: true });
  assert.equal(gate.fileHandover("sandbox_browse", { action: "eval_js", script: "document.title" }, made), null);
  assert.equal(gate.fileHandoverCard({ made: ["booking_confirmation.png"] }, "delayrepay.example"),
    '**Upload booking_confirmation.png on delayrepay.example**\nI made this file myself, so it is not a document anyone else issued.\n\nReply "yes" to upload it, or "no" to leave it.');
  assert.match(gate.fileHandoverCard({ script: true }, null), /^\*\*Put a file into the page with a script\*\*\nIt is not one of your own files\./);
  assert.doesNotMatch(handlers, /PLANTS_FILE|a\.direction === "chat"/, "nothing is refused in the tool itself");
  assert.match(read("lib/engine.js"), /const fileHandover = !needsConfirmation\n\s*\? require\("\.\/send-gate"\)\.fileHandover\(block\.name, block\.input, \(id\) => require\("\.\/attachments"\)\.madeName\(userId, id\)\) : null;\n\s*if \(fileHandover\) needsConfirmation = true;/, "asked in the chat, tick box or not");
  assert.match(read("lib/engine.js"), /\} else if \(fileHandover\) \{\n\s*confirmSummary = require\("\.\/send-gate"\)\.fileHandoverCard\(/);
  const agents = read("lib/agents.js");
  assert.match(agents, /if \(sendGate\.fileHandover\(block\.name, block\.input, \(id\) => require\("\.\/attachments"\)\.madeName\(userId, id\)\)\) return \{ error: HAND_BACK \};/, "a job nobody is watching hands it back");
  assert.match(agents, /: sendAt \? \(preview && preview\.question \? preview\.question\(false\) : sendGate\.browserSendCard\(sendAt\)\) : handover \? sendGate\.fileHandoverCard\(handover, sendGate\.siteNow\(userId\)\) : null;/, "a job asks in the chat");
  assert.match(read("lib/send-gate.js"), /const handover = fileHandover\(toolName, input, \(id\) => require\("\.\/attachments"\)\.madeName\(userId, id\)\);\n\s*if \(handover\) return \{ card: fileHandoverCard\(handover, siteNow\(userId\)\), isInternal: true \};/, "and so do schedules and automations");
  assert.match(read("lib/attachments.js"), /return a && a\.direction === "chat" \? a\.fileName \|\| attachmentId : null;/);
  assert.match(read("lib/attachments.js"), /direction: att\.direction \|\| "in" \};/);
  assert.match(read("lib/attachments.js"), /direction: fileData\.direction \|\| "in",/);
  assert.match(helper, /if action == "download":/);
  assert.match(helper, /resp = context\.request\.get\(link, timeout=30000\)/, "a link to the file is fetched with the browser's own sign-ins");
  assert.match(helper, /with page\.expect_download\(timeout=20000\) as dl:/);
  assert.match(helper, /"hint": "The link opens a page, not a file\. Download with ref: the \[number\] of its download button or link\."/);
  assert.match(read("lib/agents.js"), /- A document someone else issued \(a ticket, receipt, invoice, statement, letter, ID\) is only ever the real one: an attachment, the file a link in their mail leads to \(sandbox_browse download, then upload\), or one the person sends you when asked\. Never make, draw, edit or piece one together, however true its details: handed to a company, a stand-in is a forgery\./);
  assert.match(read("lib/engine.js"), /never invent a fact, a figure, a detail or a document \(a ticket, receipt or letter someone else issued is only ever the one they sent\)/);
});

// A form's dropdown and date box could not be set at all, and the outline gave
// neither a field's label nor a list's choices, so the only way through a form
// was a script the person watching saw nothing of (2026-12-22).
test("a field is called by its label, a list shows its choices, and a list and a date can be set", () => {
  assert.match(helper, /if \(FIELD\.test\(el\.tagName\) && !el\.getAttribute\('aria-label'\) && labelsOf\(el\)\.length\)/);
  assert.match(helper, /line \+= ' \(choices: ' \+ all\.slice\(0, 25\)\.join\(' \| '\)/);
  assert.match(helper, /if \(el\.tagName === 'SELECT' && !secret\(el\)\) \{/, "a card's month and year are not read back");
  assert.match(helper, /at\.select_option\(selector, index=choice, timeout=timeout\)/);
  const js = /_CHOICE_JS = r"""\n([\s\S]*?)\n"""/.exec(helper)[1];
  const choice = vm.runInNewContext(js);
  const list = (...texts) => ({ options: texts.map((t, index) => ({ text: t, value: String(index), index, disabled: false })) });
  assert.equal(choice(list("Select", "Harbour Road", "Harbour Central"), "harbour central"), 2);
  assert.equal(choice(list("Select", "Harbour Road", "Harbour Central"), "Harbour"), null, "two are like it: none is picked");
  assert.equal(choice(list("1 guest", "2 guests", "4 guests"), "4"), 2, "the only one that says it");
  assert.equal(choice(list("1 guest", "2 guests", "4 guests"), "2"), 1, "the words people see, not the site's value 2 for 4 guests");
  assert.equal(choice(list("Daily", "Weekly"), "Monthly"), null);
  assert.equal(choice(list("Daily", "Weekly"), ""), null);
});

// Pressing a dropdown and then its arrows and Enter sent the form behind it,
// empty: its list opens outside the page, where no key reaches it. A date the
// box refused was called filled (2026-12-22).
test("a dropdown is never pressed open, a refused value is said, and a switch says how it stands", () => {
  assert.match(helper, /if elements\[index\]\.evaluate\("el => el\.tagName === 'SELECT'"\):\n\s+return dict\(\{"clicked": False, "error": "This is a dropdown, which is not opened: choose with fill/);
  assert.ok(helper.indexOf("This is a dropdown, which is not opened") < helper.indexOf("elements[index].click(timeout=timeout)"), "before anything is pressed");
  assert.match(helper, /if said and not at\.input_value\(selector, timeout=timeout\):\n\s+raise ValueError/);
  assert.match(helper, /k === 'switch' \? \(aria\('checked'\) === 'true' \? ' \(on\)' : ' \(off\)'\)/);
  assert.match(helper, /page\.evaluate\(f"void \{form\}"\)/, "how a script is written is read, never found out by running it twice");
});

// A press that could not land held the screen still: 30 seconds behind a
// site's dialog, 6 for a number no longer on the page (2026-12-22).
test("a press that cannot land is said at once", () => {
  const js = /_STOPPED_JS = r"""\n([\s\S]*?)\n"""/.exec(helper)[1];
  const button = {}, inDialog = {};
  const dialog = { matches: (q) => q === ":modal", contains: (el) => el === inDialog };
  const stopped = (found, open, numbered = true) => vm.runInNewContext(js, { document: { querySelectorAll: (q) => (q === "dialog[open]" ? open : found) } })(["x", numbered]);
  assert.match(stopped([], []), /no longer on the page/);
  assert.equal(stopped([], [], false), null, "a selector may still turn up");
  assert.equal(stopped([button], []), null);
  assert.match(stopped([button], [dialog]), /A dialog is open over the page/);
  assert.equal(stopped([inDialog], [dialog]), null);
  assert.ok(helper.indexOf("at.evaluate(_STOPPED_JS") > 0 && helper.indexOf("at.evaluate(_STOPPED_JS") < helper.indexOf('at.wait_for_selector(selector + (" >> visible=true" if action == "click" else ""), timeout=timeout, state="visible")'));
  assert.match(helper, /elements\[index\]\.click\(timeout=timeout\)/, "never Playwright's own 30 seconds");
  assert.match(helper, /at\.click\(selector, timeout=timeout\)/);
});

// Told to work by script, the LLM pressed and typed where nobody watching
// could see. A few presses are by hand, the same one many times over by script,
// which the browser now holds to the page's own checks (2026-12-26,
// test-browser-scripts.js).
test("the LLM is told to work a page by hand, and to script what takes many steps", () => {
  const defs = read("lib/tools/definitions.js");
  assert.match(defs, /Work a page as a person would, since the user may be watching: click, fill and press what the outline numbers/);
  assert.match(defs, /A few presses are quicker as clicks, and never work out a site's requests/);
  assert.doesNotMatch(defs, /do not navigate the way a person does/);
  assert.match(defs, /What only appears part-way, such as a day in a calendar that opens, has no number yet: name it with selector/);
});

// Numbered afresh each time, a calendar's days lost their numbers as it closed
// and half the steps of a booking pressed numbers that were gone (2026-12-22).
// The checks before paying and sending are told what each closed thing says.
test("an element keeps its number, and the checks know the ones not listed", () => {
  const js = /_OUTLINE_JS = r"""\n([\s\S]*?)\n"""/.exec(helper)[1];
  assert.match(js, /const n = Number\(el\.getAttribute\('data-ch-ref'\)\) \|\| \+\+last;/);
  assert.match(js, /if \(!its \|\| its <= from \|\| has\.has\(its\)\) \{ el\.removeAttribute\('data-ch-ref'\); continue; \}/, "a copied element gets a number of its own");
  assert.match(js, /all = all\.filter\(inside\)\.concat/, "an open dialog comes first, what is behind it after");
  assert.match(helper, /out\["others"\] = "\\n"\.join\(page\.evaluate\("\(\) => window\.__chOthers \|\| \[\]"\) \+ _others\)/);
  const guard = require("../lib/spend-guard"), gate = require("../lib/send-gate");
  guard.noteOutline("u-menu", '[1] button "Options" (closed)', '[7] menuitem "Pay now"\n[8] menuitem "Send"');
  const open = (ref) => ({ _userId: "u-menu", action: "batch", steps: [{ action: "click", ref: 1 }, { action: "click", ref }] });
  assert.equal(guard.spendIntent("sandbox_browse", open(7)).kind, "click", "Pay in a closed menu is still paying");
  assert.equal(gate.browserSend("sandbox_browse", open(8), (r) => guard.refLabel("u-menu", r)), "sandbox", "and Send still sending");
  guard.noteOutline("u-menu", '[7] button "Search"', '[7] menuitem "Pay now"');
  assert.equal(guard.refLabel("u-menu", 7), 'button "Search"', "what is listed wins");
  assert.equal(guard.refLabel("u-menu", 8), "", "nothing is carried over from the page before");
  const handlers = read("lib/tools/handlers.js");
  assert.match(handlers, /noteOutline\(userId, parsed\.outline, parsed\.others\);\n\s+delete parsed\.others;/, "and never reaches the LLM");
  assert.match(handlers, /noteOutline\(userId, page\.outline, page\.others\);\n\s+delete page\.probe;\n\s+delete page\.others;/);
});

test("a number written into a selector or a script is looked up like any other", () => {
  const guard = require("../lib/spend-guard"), gate = require("../lib/send-gate");
  guard.noteOutline("u-written", '[7] button "Pay now"\n[8] button "Send"\n[9] button "Delete"\n[10] button "Next"');
  const label = (ref) => guard.refLabel("u-written", ref);
  const ways = (n) => [{ action: "click", ref: n }, { action: "click", selector: `[data-ch-ref="${n}"]` }, { action: "click", selector: `[data-ch-ref='${n}'] span` },
    { action: "eval_js", script: `document.querySelector('[data-ch-ref="${n}"]').click()` }];
  for (const step of [7, 8, 9, 10].flatMap(ways)) for (const call of [step, { action: "batch", steps: [step] }]) {
    const said = JSON.stringify(call), n = Number(/(\d+)/.exec(said)[1]);
    assert.equal(!!guard.spendIntent("sandbox_browse", { ...call, _userId: "u-written" }), n === 7, said);
    assert.equal(gate.browserSend("sandbox_browse", call, label), n === 8 ? "sandbox" : null, said);
    assert.equal(gate.browserAction("sandbox_browse", call, label)?.word || null, n === 9 ? "Delete" : null, said);
  }
});

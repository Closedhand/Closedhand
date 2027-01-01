// A slow computer is given time, and nothing on it is done twice or in the
// wrong place: one ask each (webapp/bridge-ask.js), a command's own time, an
// app's window waited for, and keys that go only to the app they are for.
require("./without-packages");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ask, LOOKS, WAIT_MS } = require("../webapp/bridge-ask");

const FAST = { waitMs: 40, backMs: 5 };
// A computer's connection: answers each ask with answer(message), or never.
function computer(answer) {
  const ws = { readyState: 1, sent: [], send(text) {
    const m = JSON.parse(text); ws.sent.push(m);
    const said = answer(m, ws); if (said !== undefined) setTimeout(() => ws._pendingCallbacks.get(m.id)?.resolve(said), 2);
  } };
  ws.drop = () => { for (const [, p] of ws._pendingCallbacks) { clearTimeout(p.timer); p.reject(new Error("Bridge disconnected while request was pending")); } ws._pendingCallbacks.clear(); };
  return ws;
}

test("a computer that has not answered yet is never asked again", async () => {
  for (const action of ["shell.run", "input.key_type", "files.move", "files.list"]) {
    const pc = computer(() => undefined);
    await assert.rejects(ask(() => pc, action, {}, FAST), action === "files.list" ? /did not answer in time/ : /may still be doing it/);
    assert.equal(pc.sent.length, 1, action);
  }
});

test("a dropped connection: a look is asked again, anything else is not", async () => {
  const dropping = () => computer((m, ws) => { setTimeout(ws.drop, 1); });
  let first = dropping(); const next = computer(() => ({ items: [] })); let now = first;
  first.send = ((was) => (t) => { was(t); now = next; })(first.send);
  assert.deepEqual(await ask(() => now, "files.list", {}, FAST), { items: [] });
  first = dropping();
  await assert.rejects(ask(() => first, "shell.run", { command: "x" }, FAST), /may have been done/);
  assert.equal(first.sent.length, 1);
});

test("an app that is reconnecting is waited for, and one that is away says so", async () => {
  const pc = computer(() => "hi"); let n = 0;
  assert.equal(await ask(() => (n++ ? pc : null), "shell.run", {}, FAST), "hi");
  await assert.rejects(ask(() => null, "shell.run", {}, FAST), (e) => e.away && /not connected/.test(e.message));
});

test("nothing that changes anything counts as a look", () => {
  for (const a of ["files.write", "files.edit", "files.move", "files.delete", "shell.run", "shell.session_send", "shell.session_read", "input.key_type", "input.mouse_click", "ax.click", "ax.set_value", "browser.open_url", "browser.click", "browser.execute_js", "calendar.create", "system.launch_app", "system.clipboard_write"]) assert.ok(!LOOKS.test(a), a);
  assert.ok(WAIT_MS < 45000, "answers before the bot gives a lookup up");
});

// The bot's side, with the web server's answers made up.
const { handleInternalTool } = require("../lib/tools/handlers");
async function run(tool, input, answers) {
  const asked = []; const was = global.fetch;
  global.fetch = async (url, o) => { const b = JSON.parse(o.body); asked.push(b); return { ok: true, json: async () => ({ success: true, data: answers(b.action, b.params, asked) }) }; };
  try { return { said: await handleInternalTool(tool, { ...input, _userId: "u" }), asked: asked.map((a) => a.action), params: asked.map((a) => a.params) }; }
  finally { global.fetch = was; }
}

test("opening an app is done once its window is in front", async () => {
  const slow = await run("bridge_launch_app", { app: "Notepad" }, (action, p, all) =>
    action === "system.launch_app" ? { status: "launched", app: "Notepad" }
      : action === "ax.list_windows" ? { windows: [{ app: "Notepad", title: "*Boiler man: Tuesday 9am - Notepad" }], count: 1 }
      : all.length < 4 ? { error: "App not running: Notepad" } : { status: "focused" });
  assert.equal(slow.asked.length, 5);
  assert.equal(slow.said.status, "open, in front");
  assert.deepEqual(slow.said.windows, ["*Boiler man: Tuesday 9am - Notepad"], "and says what it opened on");
});

test("keys for an app go to it, or nowhere", async () => {
  const typed = await run("bridge_input_key_type", { text: "hello", app: "Notepad" }, (a) => (a === "ax.focus_window" ? { status: "focused" } : { status: "typed", length: 5 }));
  assert.deepEqual(typed.asked, ["ax.focus_window", "input.key_type"]);
  const locked = await run("bridge_input_key_combo", { combo: "ctrl+s", app: "Notepad" }, () => ({ error: "Windows did not bring that window to the front." }));
  assert.deepEqual(locked.asked, ["ax.focus_window"]);
  assert.match(locked.said.error, /Nothing was typed or pressed/);
  assert.deepEqual((await run("bridge_input_key_type", { text: "hello" }, () => ({ status: "typed" }))).asked, ["input.key_type"], "with no app named, the one in front, as before");
});

test("the progress line and what comes after it know the app the keys are for", () => {
  const { computerLine, appInFront } = require("../lib/computer-lines");
  assert.equal(computerLine("bridge_input_key_type", { text: "x", app: "Notepad" }, "Excel"), "Typing in Notepad");
  assert.equal(appInFront("bridge_input_key_type", { app: "Notepad" }, "Excel"), "Notepad");
  assert.equal(appInFront("bridge_input_key_type", {}, "Excel"), "Excel");
});

test("a command has time to start, less than is waited for it", async () => {
  const { params } = await run("bridge_shell_run", { command: "Get-Date" }, () => ({ exitCode: 0, stdout: "" }));
  assert.ok(params[0].timeout >= 30 && params[0].timeout * 1000 < WAIT_MS - 5000);
});

test("a folder refused says how to write it", async () => {
  for (const error of ["Access denied: the path must be within the person's own folder.", "Access denied: path must be within your home directory"])
    assert.match((await run("bridge_files_list", { path: "/Users/robin/Downloads" }, () => ({ error }))).said.error, /~\/Downloads/);
});

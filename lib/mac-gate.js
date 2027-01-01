// lib/mac-gate.js: what Closedhand does on the person's own Mac (Closedhand
// for Mac or Closedhand Bridge).
//
// Each switch in the Closedhand menu (Terminal, Files, Browser and the rest)
// is the person's yes for what it covers: with it on, nothing asks again,
// in the chat or in a run nobody is watching. Only sending asks, under "Ask
// before sending" (lib/send-gate.js). A step whose switch is off answers
// that it is off, and Closedhand asks for the switch (switchedOff).
//
// A page or an email Closedhand read can be written to ask for a change on
// the Mac, so a change (a command that does more than read, a file written,
// moved, edited or binned, a terminal session, a script in their browser)
// runs only when what the person said asked for it: the asked-for check
// (lib/asked-for-change.js), the person's words in the chat and a routine's
// own instruction in a run nobody watches. One nobody asked for is held
// back, never put to them. Reading stays free: listing and reading files,
// and a command that only reads (MAC_READS), which Closedhand runs often to
// find a file they mean.

const { onPc, theirs } = require("./pc-words");

// Commands that only read, and the flags that would make one write or run
// something else: find -delete or -exec, sort -o, rg --pre, tree -o, file -C.
const MAC_READS = new Set(["cd", "ls", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "find", "mdfind", "mdls",
  "stat", "file", "du", "df", "pwd", "which", "whoami", "date", "uname", "sw_vers", "basename", "dirname", "realpath",
  "readlink", "tree", "cut", "sort", "uniq", "tr", "echo", "printf", "diff", "cmp", "jq", "strings", "od", "shasum",
  "md5", "pbpaste", "ps", "uptime", "id", "printenv"]);
const WRITES = {
  find: /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/,
  sort: /^(-o.*|--output.*)$/,
  rg: /^--pre(=.*)?$/,
  tree: /^-o.*$/,
  file: /^-[a-zA-Z]*C/,
};

// The words of a command line, quote-aware, split into its commands: those
// piped into each other and those run one after another (; && ||). Output
// thrown away (2>/dev/null, 2>&1) is no write: "whoami; sw_vers; which
// python3 2>/dev/null" was asked about as if it changed something. Null when
// the line does more: a command in the background (&), any other
// redirection, a command substituted in ($( ) or backticks), a second line.
function pipeline(command) {
  const parts = [[]];
  let word = null, quote = null;
  const s = String(command || "");
  const end = () => { if (word !== null) parts[parts.length - 1].push(word); word = null; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") { if (c === "'") quote = null; else word += c; continue; }
    if (quote === '"') {
      if (c === '"') { quote = null; continue; }
      if (c === "`" || (c === "$" && s[i + 1] === "(")) return null;
      if (c === "\\" && i + 1 < s.length) { word += s[++i]; continue; }
      word += c; continue;
    }
    if (c === "'" || c === '"') { quote = c; if (word === null) word = ""; continue; }
    if (c === "\\" && i + 1 < s.length && s[i + 1] !== "\n") { word = (word || "") + s[++i]; continue; }
    if (c === ";" || (c === "&" && s[i + 1] === "&") || (c === "|" && s[i + 1] === "|")) {
      end(); parts.push([]); if (c !== ";") i++; continue;
    }
    if (c === ">") {
      // Only to nowhere: >/dev/null, 2>/dev/null, 2>&1, 1>&2.
      if (word !== null && /^[12]?$/.test(word)) word = null; else end();
      const rest = s.slice(i + 1).match(/^>?\s*(\/dev\/null(?![^\s;|&])|&[12](?![^\s;|&]))/);
      if (!rest) return null;
      i += rest[0].length;
      continue;
    }
    if (/[&<`\n\r]/.test(c) || (c === "$" && s[i + 1] === "(")) return null;
    if (c === "|") { end(); parts.push([]); continue; }
    if (/\s/.test(c)) { end(); continue; }
    word = (word || "") + c;
  }
  if (quote) return null;
  end();
  return parts.every((p) => p.length) ? parts : null;
}

// Whether a shell command only reads: every command in it is one that reads,
// with none of the flags that write.
function shellReadsOnly(command) {
  if (onPc()) return require("./pc-reads").readsOnly(command);
  const parts = pipeline(command);
  if (!parts) return false;
  return parts.every((words) => {
    const name = words[0].split("/").pop();
    if (!MAC_READS.has(name)) return false;
    const args = words.slice(1);
    if (WRITES[name] && args.some((a) => WRITES[name].test(a))) return false;
    // uniq's second name is a file it writes.
    if (name === "uniq" && args.filter((a) => !a.startsWith("-")).length > 1) return false;
    return true;
  });
}

// The Mac tools that change something, held back when nobody asked for it.
const MAC_CHANGES = new Set(["bridge_files_write", "bridge_files_move", "bridge_files_delete", "bridge_files_edit",
  "bridge_browser_execute_js", "bridge_session_start", "bridge_session_send", "bridge_session_type_to"]);
function macChange(toolName, input) {
  if (toolName === "bridge_shell_run") return !shellReadsOnly(input && input.command) && !opensPage(input && input.command);
  return MAC_CHANGES.has(toolName);
}

// A command that only opens a web page on the Mac ("open https://...", in a
// browser named or not): opening a page, so it is the Browser switch's to
// allow, as bridge_browser_open_url is, never the Terminal's. With Browser
// off, "open bbc news" went round it by the terminal (2026-12-10). The
// address, or null.
const OPEN_PAGE = /^\s*open\s+(?:-(?:a\s+(?:"[^"]+"|'[^']+'|[\w.]+)|[gn]+)\s+)*["']?(https?:\/\/[^\s"';|&<>`$]+)["']?\s*$/i;
const OPEN_PAGE_PC = /^\s*(?:start-process|start|saps|explorer(?:\.exe)?|cmd(?:\.exe)?\s+\/c\s+start(?:\s+"")?)\s+(?:(?:-filepath\s+)?["']?(?:msedge|chrome|firefox|brave)(?:\.exe)?["']?\s+(?:-argumentlist\s+)?|-filepath\s+)?["']?(https?:\/\/[^\s"';|&<>`$]+)["']?\s*$/i;
function opensPage(command) {
  const m = (onPc() ? OPEN_PAGE_PC : OPEN_PAGE).exec(String(command || ""));
  return m ? m[1] : null;
}

// A step that opens, reads or drives a web browser on the Mac, by whichever
// tool: the browser tools, the mouse and keyboard, a browser started or
// worked by name, a page opened or a browser scripted from the terminal.
// Files, notes and the rest of the Mac are not this.
const BROWSER_APP = /\b(safari|chrome|chromium|firefox|edge|msedge|brave|arc|opera|vivaldi)\b/i;
function usesMacBrowser(toolName, input) {
  if (/^bridge_(browser|input)_/.test(toolName)) return true;
  if (/^bridge_(launch_app|ax_\w+)$/.test(toolName)) return BROWSER_APP.test(String((input && input.app) || ""));
  if (toolName !== "bridge_shell_run") return false;
  const command = String((input && input.command) || "");
  return !!opensPage(command) || ((onPc() ? /\b(start-process|start|saps|explorer|sendkeys|appactivate)\b/i : /\b(osascript|open)\b/).test(command) && BROWSER_APP.test(command));
}

// Whether the request being answered has been in the sandbox computer's
// browser, from the messages of a reply carrying on after a yes: back to what
// the person last said, and no further.
function sandboxBrowsed(messages) {
  for (let i = (messages || []).length - 1; i >= 0; i--) {
    const blocks = Array.isArray(messages[i].content) ? messages[i].content : [];
    if (blocks.some((b) => b && b.type === "tool_use" && b.name === "sandbox_browse")) return true;
    if (messages[i].role === "user" && !blocks.some((b) => b && b.type === "tool_result")) return false;
  }
  return false;
}

const STAY_IN_SANDBOX = theirs("Not run. This job is in the sandbox computer's browser, and nothing they said asked for their own Mac, so its browsers are not to be opened, listed or read for it. Carry on in the sandbox computer's browser or with your other tools. If a site there needs them signed in, tell them which one and that they sign in once on the sandbox computer. If only their Mac could do it, finish what you can, say so and ask.");

// A step on the Mac whose switch is off in the Closedhand menu: Closedhand
// asks for the switch and does the step itself once it is on. Told only that
// it was off, it gave the person Terminal commands to run for a job they had
// asked it to do (2026-12-10). Null for any other answer.
function switchedOff(error) {
  const said = String(error || "");
  if (!/switched off in the Closedhand menu/.test(said)) return null;
  return `${said} Ask the person to switch it on there, saying in a few words what it lets you do for them, and do this yourself once it is on. Never give them commands or steps to do it themselves instead.`;
}

// The switches in the Closedhand menu by the names it shows (the web chat's
// list has the same ones, webapp/views/index.html DEVICE_ALLOWS).
const SWITCHES = { calendar: "Calendar", reminders: "Reminders", contacts: "Contacts", notes: "Notes", messages: "Messages",
  screen: "See the screen", appControl: "Use apps", browser: "Browser", files: "Files", terminal: "Terminal" };

// What each switch covers: its tools, and what nothing else on their computer
// can do instead. Named only by its switch, a tool that was off was still tried
// first in 9 goes of 12.
const COVERS = {
  screen: ["bridge_screenshot", "a picture of the screen"],
  appControl: ["any bridge_ax_, bridge_input_ or bridge_clipboard_ tool, or bridge_launch_app", "opening an app, or typing or clicking in one"],
  browser: ["any bridge_browser_ tool", "opening a page or working in it"],
  files: ["any bridge_files_ tool", "what is in a folder or a file"],
  terminal: ["bridge_shell_run or any bridge_session_ tool", "running a command"],
};

// Which switches are off, told with a message about their computer. It learned
// that only by trying: asked which tab was open with only See the screen on, it
// tried the browser, was refused, and then took the screenshot. "" when none is
// off, or when their computer has not said.
function switchesLine(allowed) {
  const has = Object.keys(SWITCHES).filter((k) => typeof allowed?.[k] === "boolean");
  const names = (on) => has.filter((k) => allowed[k] === on).map((k) => SWITCHES[k]).join(", ");
  if (!names(false)) return "";
  const off = has.filter((k) => allowed[k] === false && COVERS[k]);
  const covers = off.length ? `\n${off.map((k) => `- ${SWITCHES[k]} is off: do not call ${COVERS[k][0]}. It is for: ${COVERS[k][1]}.`).join("\n")}\n` : " ";
  return theirs(`THEIR SWITCHES NOW, in the Closedhand menu in the menu bar of their Mac. On: ${names(true) || "none"}. Off: ${names(false)}.${covers}A tool whose switch is off is always refused, so calling one only keeps them waiting. First see whether a switch that is on can do the job (what is open or showing can be read from the screen, a list of files from Files or Terminal): if so go straight to it and answer from it, with no word about the switches. If the job is what a switch that is off is for and none that is on does it, call nothing: reply at once asking them to switch that one on, by its name, saying in a few words what it lets you do for them.`);
}

// The same, as their computer has it this moment. Never holds a reply up.
async function switchesNow(userId) {
  const said = await require("./dashboard-call").dashboardCall("POST", "/api/bridge/request", { userId, action: "access" }, { timeoutMs: 1500 });
  return switchesLine(said?.data?.allowed);
}

module.exports = { switchesLine, switchesNow, SWITCHES, macChange, usesMacBrowser, sandboxBrowsed, STAY_IN_SANDBOX, shellReadsOnly, opensPage, switchedOff, MAC_CHANGES };

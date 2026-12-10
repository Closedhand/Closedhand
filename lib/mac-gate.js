// lib/mac-gate.js: what Closedhand does on the person's own Mac (Closedhand
// Bridge) that waits for their yes, and the question it puts.
//
// A shell command, a terminal session, a file written, moved, edited or
// deleted, and a script run in their browser all change things on the
// machine they are sitting at, and a page or an email Closedhand read can be
// written to ask for any of them. So in the chat each is put to the person
// first, with the command, the file or the script shown whole. Reading stays
// free: listing and reading files, and a shell command that only reads
// (MAC_READS), which Closedhand runs often to find a file they mean.
// A run nobody is watching (a routine, a schedule) asks about every Mac tool
// (lib/send-gate.js unattended). "always" on a command's card lets commands
// run without it from then on, in replies that read nothing from outside
// (runsWithoutAsking).

// Commands that only read, and the flags that would make one write or run
// something else: find -delete or -exec, sort -o, rg --pre, tree -o, file -C.
const MAC_READS = new Set(["ls", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "find", "mdfind", "mdls",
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

// Commands and terminal sessions: what "always" on their card covers.
// Files changed and scripts in their browser still ask every time.
const MAC_COMMANDS = new Set(["bridge_shell_run", "bridge_session_start", "bridge_session_send", "bridge_session_read", "bridge_session_end"]);
// After "always" on a command's card (settings.ask_before_mac_commands
// false), a command runs without its card in a reply to the person's own
// message, unless that reply has read something from outside: any tool's
// result but the terminal's own (a page, an email opened). A planted
// instruction gets a command run that way, so then it still asks. Mail and
// messages recall brings are not counted, as they came with every reply; a
// command freed this way still runs only once the asked-for check
// (lib/asked-for-change.js) says their own words asked for it.
function runsWithoutAsking(toolName, store, { fromPerson = false, readOutside = true } = {}) {
  return MAC_COMMANDS.has(toolName) && fromPerson && !readOutside && store?.profile?.settings?.ask_before_mac_commands === false;
}

// The Mac tools that change something, asked about in the chat.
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
function opensPage(command) {
  const m = OPEN_PAGE.exec(String(command || ""));
  return m ? m[1] : null;
}

const ASK = `Reply "yes" to go ahead, or "no" to leave it.`;
const ASK_ALWAYS = `Reply "yes" to go ahead, "always" to run your commands without asking from now on, or "no" to leave it.`;
const str = (v) => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));
// What a Mac tool would do, in a line, for one this card has no words of its own for.
function macWhat(toolName, input = {}) {
  const at = (p) => (p ? ` ${str(p)}` : "");
  if (/^bridge_files_(list|glob)$/.test(toolName)) return `list the files in${at(input.path) || " a folder"}`;
  if (/^bridge_files_(search|grep)$/.test(toolName)) return `search the files in${at(input.path) || " your home folder"}`;
  if (toolName === "bridge_files_read") return `read${at(input.path) || " a file"}`;
  if (/^bridge_session_/.test(toolName)) return toolName === "bridge_session_end" ? "end a terminal session" : "check its terminal sessions";
  if (/^bridge_browser_/.test(toolName)) return `use ${str(input.browser) || "Safari"}${input.url ? ` (${str(input.url)})` : ""}`;
  if (/^bridge_input_/.test(toolName)) return "use the mouse and keyboard";
  if (/^bridge_ax_/.test(toolName)) return `work in ${str(input.app) || "an app"}`;
  if (toolName === "bridge_screenshot") return "take a screenshot";
  if (toolName === "bridge_clipboard_read") return "read the clipboard";
  if (toolName === "bridge_clipboard_write") return "copy text to the clipboard";
  if (toolName === "bridge_launch_app") return `open ${str(input.app) || "an app"}`;
  if (toolName === "bridge_calendar_create") return `add "${str(input.title)}" to the calendar`;
  if (toolName === "bridge_keep_awake") return input.enable === false ? "let the Mac sleep" : "keep the Mac awake";
  return "use the Mac";
}

// When a file came into its folder, as Finder says it: "today at 00:00",
// "yesterday at 21:57", "3 Dec at 09:54".
function addedWords(iso, tz, now = new Date()) {
  const d = new Date(iso);
  if (isNaN(d)) return null;
  const day = (x) => x.toLocaleDateString("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const time = d.toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
  if (day(d) === day(now)) return `today at ${time}`;
  if (day(d) === day(new Date(now.getTime() - 86400000))) return `yesterday at ${time}`;
  return `${d.toLocaleDateString("en-GB", { timeZone: tz, day: "numeric", month: "short" })} at ${time}`;
}

// The Bin's question: each file by name, the folder they are in, and when
// each came into it where the Mac said (added: path -> ISO date), so the
// person sees at a glance whether these are the ones they meant. A shell
// loop of names was once all they had to go on, and they were the wrong 8.
function binCard(input = {}, { added = {}, tz, now } = {}) {
  const { shape } = require("./confirm-card");
  const paths = [].concat(input.paths || []).map(str).filter(Boolean);
  const name = (p) => p.split("/").pop();
  const dirs = [...new Set(paths.map((p) => p.split("/").slice(0, -1).join("/")))];
  const folder = dirs.length === 1 ? name(dirs[0]) || dirs[0] : null;
  const when = (p) => (added[p] ? addedWords(added[p], tz, now) : null);
  const line = (p) => `${folder ? name(p) : p}${when(p) ? `, added ${when(p)}` : ""}`;
  if (paths.length === 1) {
    return shape({ title: `Move ${name(paths[0])} to the Bin on your Mac`, lead: [folder ? `In ${folder}` : paths[0], when(paths[0]) ? `added ${when(paths[0])}` : null].filter(Boolean).join(", ") + ". Put Back in the Bin brings it back.", reply: ASK });
  }
  return shape({ title: `Move ${paths.length} files${folder ? ` in ${folder}` : ""} to the Bin on your Mac`, lead: "Put Back in the Bin brings any of them back.", bullets: paths.map(line), reply: ASK });
}

// The question: the command, the file or the script, shown whole in a
// monospace block (lib/confirm-card.js shape). A command's card in the chat
// offers "always"; a run nobody watches asks every time whatever they said,
// so its card never offers it (lib/send-gate.js unattended).
function macCard(toolName, input = {}, { unattended = false } = {}) {
  const i = input || {};
  const { shape } = require("./confirm-card");
  const about = (what, code) => shape({ title: `${what.charAt(0).toUpperCase()}${what.slice(1)} on your Mac`, code: code == null ? null : str(code), reply: MAC_COMMANDS.has(toolName) && !unattended ? ASK_ALWAYS : ASK });
  switch (toolName) {
    case "bridge_shell_run": return about("run this command", i.command);
    case "bridge_session_start": return about(`start this in a terminal session${i.name ? ` ("${str(i.name)}")` : ""}`, [str(i.command), ...(Array.isArray(i.args) ? i.args.map(str) : [])].filter(Boolean).join(" "));
    case "bridge_session_send": return about(`type this into the terminal session${i.name ? ` "${str(i.name)}"` : ""}`, i.input);
    case "bridge_session_type_to": return about(`type this into ${str(i.app) || "an app"}`, i.text);
    case "bridge_files_write": return about(`save this as ${str(i.path)}`, i.content ?? "");
    case "bridge_files_edit": return shape({ title: `Change ${str(i.path)} on your Mac`, extra: [`**Replacing${i.replace_all ? " everywhere" : ""}:**\n${fenced(i.old_string)}`, `**With:**\n${fenced(i.new_string)}`], reply: ASK });
    case "bridge_files_move": return about(`move ${str(i.from)} to ${str(i.to)}`);
    case "bridge_files_delete": return binCard(i);
    case "bridge_browser_execute_js": return about(`run this script in ${str(i.browser) || "Safari"}`, i.javascript);
    default: return about(macWhat(toolName, i));
  }
}
const fenced = (v) => require("./confirm-card").fence(str(v));

// A step on the Mac whose switch is off in the Closedhand menu: Closedhand
// asks for the switch and does the step itself once it is on. Told only that
// it was off, it gave the person Terminal commands to run for a job they had
// asked it to do (2026-12-10). Null for any other answer.
function switchedOff(error) {
  const said = String(error || "");
  if (!/switched off in the Closedhand menu/.test(said)) return null;
  return `${said} Ask the person to switch it on there, saying in a few words what it lets you do for them, and do this yourself once it is on. Never give them commands or steps to do it themselves instead.`;
}

module.exports = { macChange, macCard, binCard, addedWords, shellReadsOnly, opensPage, runsWithoutAsking, switchedOff, MAC_CHANGES, MAC_COMMANDS };

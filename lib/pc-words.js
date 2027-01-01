// lib/pc-words.js: Closedhand for Windows, told apart from a Mac.
//
// The person's own computer is a Mac in everything Closedhand is told and
// says about it, or, where Closedhand came with the Windows app, the PC it
// runs on. The switches, the tools and the rules are the same ones
// (windows/src/Link.cs answers what BridgeManager.swift does), so the words
// are written once, for a Mac, and turned here. On anything but the Windows
// app every line comes back as it was given.

const onPc = () => !!process.env.CLOSEDHAND_WINDOWS_APP;

// What differs in more than its name, whole lines first.
const LINES = [
  ["The user has the Closedhand Bridge app running on their Mac", "Closedhand runs as an app on the user's Windows PC, with no separate Bridge app, and this is that PC"],
  [/- Browser tools default to Safari\.[^\n]*\n/, "- Browser tools use the browser that opens links on the PC (Edge, Chrome, Firefox). Every one of them takes a browser param and they must all agree: reading one browser after opening a page in another shows different sessions, which looks like the user is signed out when they are not. Use bridge_browser_list_tabs to find which browser actually has the site open before you act.\n"],
  [/- Chrome cannot always run page scripts\.[^\n]*\n/, "- No script runs in a page there. bridge_browser_click and bridge_browser_type find a link, button or box by the words on it, as bridge_browser_page_content shows them. What they can't do, bridge_ax_click and bridge_ax_set_value may. Never tell the user to change a browser setting or visit a menu, that is your problem to route around, not theirs.\n"],
  ["bridge_browser_*, bridge_files_*, bridge_calendar_create, bridge_clipboard_*", "bridge_browser_*, bridge_files_*, bridge_clipboard_*"],
  ["For Electron apps (Teams, Slack, Discord, VS Code) skip straight here (no AppleScript support). Use depth", "Use depth"],
  ["bridge_shell_run - terminal commands, file operations, scripts.", "bridge_shell_run - Windows PowerShell commands, file operations, scripts. Never bash or zsh."],
  ["search_cache and search_calendar already check all sources automatically. No need to call both the Google tools and the Mac's separately.", "search_cache and search_calendar already check all sources automatically."],
  ["If one of the Mac's tools fails or times out, try the equivalent Google tool immediately. Only mention it if ALL routes fail.\n", ""],
  ["The Mac does NOT give you email: never claim you can see Apple Mail or Exchange through it.", "The PC does NOT give you email: never claim you can see the Outlook or Mail app through it."],
  ["the Mac's own browser: tabs, open, read, run a script, click, type, navigate", "the PC's own browser: tabs, open, read, click, type, navigate"],
  ["clipboard, keep awake, add a calendar event", "clipboard, keep awake"],
  ["The Mac's Closedhand needs updating before it can hand over this kind of file.", "Closedhand on this PC needs updating before it can hand over this kind of file."],
];
const NAMES = [
  [/\bin the menu bar\b/g, "by the clock"], [/\bmenu bar\b/g, "menu by the clock"],
  [/\bto the Bin\b/g, "to the Recycle Bin"], [/\bPut Back\b/g, "Restore"],
  [/\bMAC\b/g, "PC"], [/\bMac\b/g, "PC"],
  [/\bSafari and Chrome\b/g, "Edge, Chrome and Firefox"], [/\bSafari or Chrome\b/g, "Edge or Chrome"], [/\bSafari\b/g, "Edge"], [/\bFinder\b/g, "File Explorer"],
];

// Their computer can't be reached. Closedhand Bridge is a separate app only with
// Docker on a Mac: the Mac app and the Windows app connect by themselves.
const AWAY = "The Mac is not connected";
const away = () => onPc() ? "Closedhand's app on this PC is still connecting. Try again in a moment."
  : process.env.CLOSEDHAND_DESKTOP ? "Closedhand's app on this Mac is still connecting. Try again in a moment."
    : "The Mac is not connected. Closedhand Bridge has to be open on it.";

/** A line about the person's Mac, said of their PC where that is what it is. */
function theirs(text) {
  if (text === AWAY) return away();
  if (!onPc() || typeof text !== "string") return text;
  let out = text;
  for (const [from, to] of LINES) out = out.replace(from, () => to);
  for (const [from, to] of NAMES) out = out.replace(from, to);
  return out;
}

// Whether the computer it is connected to is a Mac, whose Calendar, Contacts,
// Reminders, Notes and Messages can be read. A PC has none of them: there they
// come from the accounts connected.
const macConnected = (ctx) => !!ctx.bridgeConnected && !onPc();

// Nothing on a PC does these.
const NOT_ON_PC = new Set(["bridge_calendar_create", "bridge_browser_execute_js"]);
const BY_WORDS = "The words on it, as page_content shows them (e.g. 'Sign in'), or #id. Not CSS";
const WHICH = "'edge', 'chrome', 'firefox'... or omit for the one that opens links. Must match where the page is open, and where the user is signed in.";
const KEYS_FOR = "The app it is for, e.g. 'Notepad': brought to the front first, so the keys go nowhere else";
// What a tool says of itself on a PC, where turning its words is not enough.
const TOOLS = {
  bridge_files_list: { description: "List files in a directory on the user's PC, newest first, with sizes and dates, and how many more there are. Paths may start with ~, and ~/Desktop, ~/Documents and ~/Downloads are where Windows keeps them, OneDrive included." },
  bridge_files_search: { description: "Search for files by name on the user's PC, in their own folders or a specific one." },
  bridge_files_grep: { description: "Search file contents on the user's PC using regex. Returns matching lines with file paths and line numbers." },
  bridge_shell_run: { description: "Run a Windows PowerShell command on the user's PC. Returns stdout, stderr, and exit code. Use for any terminal operation not covered by other tools. PowerShell 5.1: no bash, no && between commands.", fields: { command: "PowerShell command to execute" } },
  bridge_browser_active_tab: { description: "Get the URL and title of the active browser tab on the user's PC." },
  bridge_browser_open_url: { description: "Open a URL in the user's browser on their PC. Whichever browser you open it in, pass that same browser to the follow-up tools (page_content, click, type), otherwise you will be reading a different browser with a different session and it may look signed out." },
  bridge_browser_click: { description: "Click a link, button or other element on the active browser page by the words on it.", fields: { selector: BY_WORDS } },
  bridge_browser_type: { description: "Put text into a box on the active browser page, in place of what it holds: by the words beside it, or the box already chosen.", fields: { selector: "The words beside or in the box, or #id (optional, uses the chosen box if omitted). Not CSS" } },
  bridge_screenshot: { description: "Take a screenshot of the user's PC screen. For what only a picture shows, or what is on their screen when they ask. To check what was typed or pressed in an app, bridge_ax_read_ui instead: it reads the words themselves, and quicker." },
  bridge_launch_app: { description: "Launch an application on the user's PC by its name in the Start menu.", fields: { app: "Application name (e.g. 'Notepad', 'Excel', 'Spotify')" } },
  bridge_ax_focus_window: { fields: { app: "App name to focus (e.g. 'Excel', 'File Explorer')" } },
  bridge_ax_read_ui: { fields: { app: "App name to read (e.g. 'Excel', 'File Explorer', 'Photoshop')", depth: "How deep to traverse the UI tree (default 3; 6 or more for complex apps)" } },
  bridge_ax_click: { description: "Click a button or UI element in any running app on the user's PC, identified by its title or description text. Works without moving the mouse where the app allows it." },
  bridge_ax_set_value: { description: "Set the value of a text field or other input in any running app on the user's PC." },
  bridge_session_start: { fields: { command: "Program to run (default: Windows PowerShell)" } },
  bridge_session_type_to: { description: "Type text into a terminal window the user already has open. Brings the app forward, types the text, and optionally presses Enter. Only for terminals: any other app takes bridge_input_key_type. VISIBLE to user.", fields: { app: "The terminal app to type into (e.g. 'Terminal', 'Windows PowerShell')" } },
  bridge_input_key_type: { fields: { app: KEYS_FOR } },
  bridge_input_key_press: { fields: { app: KEYS_FOR, modifiers: "Modifier keys: ctrl, shift, alt, win" } },
  bridge_input_key_combo: { description: "Press a keyboard shortcut (e.g. ctrl+c, ctrl+shift+a). VISIBLE to user.", fields: { app: KEYS_FOR, combo: "Key combo like 'ctrl+c', 'ctrl+shift+a', 'alt+f4'" } },
};

/** The tools, as they are on the computer Closedhand runs on. */
function tools(list) {
  if (!onPc()) return list;
  return list.filter((t) => !NOT_ON_PC.has(t.name)).map((t) => {
    const own = TOOLS[t.name] || {}, schema = t.input_schema;
    const properties = schema && schema.properties && Object.fromEntries(Object.entries(schema.properties).map(([name, field]) => {
      const said = (own.fields && own.fields[name]) || (/^bridge_browser_/.test(t.name) && name === "browser" ? WHICH : theirs(field.description));
      return [name, said === undefined ? field : { ...field, description: said }];
    }));
    return { ...t, description: own.description || theirs(t.description), ...(properties ? { input_schema: { ...schema, properties } } : {}) };
  });
}

module.exports = { onPc, theirs, macConnected, tools, NOT_ON_PC };

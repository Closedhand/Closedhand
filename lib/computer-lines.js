// lib/computer-lines.js: what the progress line says for each tool that works
// on the person's own computer or the sandbox computer. Each says what is being
// done, with the file, app or site by name where there is one, never how: four
// lines once stood for 25 tools ("Using the mouse and keyboard on your Mac"),
// so typing hello into Notepad read as something going on with their mouse.
const { theirs } = require("./pc-words");

const clip = (text, n = 40) => { const t = String(text || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t; };
// The last part of a path, a Mac's, a PC's or the sandbox computer's.
const nameOf = (path) => { const n = String(path || "").split(/[\\/]/).filter(Boolean).pop() || ""; return /^[~.]?$|^[A-Za-z]:$/.test(n) ? "" : clip(n); };
const siteOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
const appOf = (app) => clip(String(app || "").replace(/\.(exe|app)$/i, ""), 30);

const named = (verb, name, without) => (name ? `${verb} ${name}` : without);
const inApp = (verb, app) => (app ? `${verb} in ${app}` : theirs(`${verb} on your Mac`));

// Each takes the tool's input and the app last in front, if one was named.
const LINES = {
  bridge_files_list: (i) => named("Looking in", nameOf(i.path), "Looking through your files"),
  bridge_files_read: (i) => named("Reading", nameOf(i.path), "Reading a file"),
  bridge_files_write: (i) => named("Writing", nameOf(i.path), "Writing a file"),
  bridge_files_edit: (i) => named("Changing", nameOf(i.path), "Changing a file"),
  bridge_files_move: (i) => named("Moving", nameOf(i.from), "Moving a file"),
  bridge_files_delete: (i) => { const p = [].concat(i.paths || []); return p.length > 1 ? `Deleting ${p.length} files` : named("Deleting", nameOf(p[0]), "Deleting a file"); },
  bridge_files_grep: (i) => named("Searching inside the files in", nameOf(i.path), "Searching inside your files"),
  bridge_files_glob: (i) => named("Looking for files in", nameOf(i.path), "Looking for files"),
  bridge_browser_list_tabs: () => "Checking your open tabs",
  bridge_browser_active_tab: () => "Checking your open tabs",
  bridge_browser_switch_tab: () => "Switching tabs",
  bridge_browser_close_tab: () => "Closing a tab",
  bridge_browser_open_url: (i) => named("Opening", siteOf(i.url), "Opening a page"),
  bridge_browser_navigate: (i) => named("Opening", siteOf(i.url), "Opening a page"),
  bridge_browser_page_content: () => "Reading the page",
  bridge_browser_click: () => "Working on the page",
  bridge_browser_type: () => "Filling in the page",
  bridge_browser_execute_js: () => "Working on the page",
  bridge_system_info: () => theirs("Checking your Mac"),
  bridge_screenshot: () => "Looking at your screen",
  bridge_launch_app: (i) => named("Opening", appOf(i.app), "Opening an app"),
  bridge_ax_focus_window: (i) => named("Switching to", appOf(i.app), "Switching windows"),
  bridge_ax_list_windows: (i) => named("Looking at", appOf(i.app), "Checking which windows are open"),
  bridge_ax_read_ui: (i, app) => named("Looking at", appOf(i.app) || app, "Looking at the app"),
  bridge_ax_click: (i, app) => inApp("Clicking", appOf(i.app) || app),
  bridge_ax_set_value: (i, app) => inApp("Typing", appOf(i.app) || app),
  bridge_input_key_type: (i, app) => inApp("Typing", appOf(i.app) || app),
  bridge_input_key_press: (i, app) => inApp("Pressing keys", appOf(i.app) || app),
  bridge_input_key_combo: (i, app) => inApp("Pressing keys", appOf(i.app) || app),
  bridge_input_scroll: (i, app) => inApp("Scrolling", app),
  bridge_input_mouse_click: (i, app) => inApp("Clicking", app),
  bridge_input_mouse_move: (i, app) => inApp("Clicking", app),
  bridge_input_mouse_drag: (i, app) => inApp("Dragging", app),
  sandbox_file_read: (i) => named("Reading", nameOf(i.path), "Reading a file"),
  sandbox_file_write: (i) => named("Writing", nameOf(i.path), "Writing a file"),
  sandbox_file_list: () => "Looking through files on the sandbox computer",
  sandbox_file_download: (i) => named(i.send_to_user ? "Sending you" : "Fetching", nameOf(i.path), i.send_to_user ? "Sending you a file" : "Fetching a file"),
  sandbox_upload: (i) => (nameOf(i.mac_path) ? `Copying ${nameOf(i.mac_path)} to the sandbox computer` : "Copying a file to the sandbox computer"),
  sandbox_packages: () => "Getting the sandbox computer ready",
  sandbox_browse: (i) => {
    if (i.action === "read_pages") { const n = [].concat(i.urls || []).length; return n > 1 ? `Reading ${n} pages` : named("Reading", siteOf([].concat(i.urls || [])[0]), "Reading a page"); }
    return named("Opening", siteOf(i.url), "Working through a page in the browser");
  },
};

/** The line for a tool on a computer, or null for any other tool. */
function computerLine(toolName, input, app) {
  const line = LINES[toolName];
  return line ? line(input || {}, app) : null;
}

/** The app in front after this step: the one it named, "" once a browser tool ran, else as it was. */
function appInFront(toolName, input, before) {
  if (/^bridge_browser_/.test(toolName)) return "";
  if (/^bridge_(launch_app|ax_(focus_window|click|set_value)|input_key_(type|press|combo))$/.test(toolName)) return appOf(input && input.app) || before;
  return before;
}

module.exports = { computerLine, appInFront, LINES };

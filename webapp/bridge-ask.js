// One thing asked of the person's own computer, over the connection its app
// holds (the Mac app, Closedhand Bridge, Closedhand for Windows).
//
// Each thing is asked once. A slow computer goes on with what it was given
// after we stop waiting, so asking again did it twice: a command ran a second
// time while the first was still running (a Windows laptop, 2026-12-30). Only a
// look is asked again, and only when the connection dropped.

const crypto = require("crypto");

// Longer than any command is given (lib/tools/handlers.js COMMAND_SECONDS) and
// than a slow PC takes to start one; shorter than a lookup's 45 s in the bot.
const WAIT_MS = 42000;
const LOOKS = /^((calendar|contacts|notes|reminders|messages)\.(list|search|read|codes|file)|files\.(list|read|info|search|grep|glob)|system\.(info|screenshot|clipboard_read)|ax\.(list_windows|read_ui)|browser\.(active_tab|page_content|list_tabs)|shell\.session_list)$/;

function send(ws, action, params, waitMs) {
  const id = crypto.randomUUID();
  if (!ws._pendingCallbacks) ws._pendingCallbacks = new Map();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws._pendingCallbacks.delete(id);
      console.log(`[Bridge] Request TIMED OUT after ${waitMs / 1000}s: action=${action}, requestId=${id}`);
      reject(Object.assign(new Error(LOOKS.test(action) ? "The computer did not answer in time. It may be busy."
        : "The computer has not said it is done yet. It may still be doing it, so look at how things stand before doing it again."), { late: true }));
    }, waitMs);
    ws._pendingCallbacks.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ type: "request", id, action, params: params || {} }));
  });
}

/** connection(): the computer's live connection now, or null. */
async function ask(connection, action, params, { waitMs = WAIT_MS, backMs = 5000 } = {}) {
  const back = async () => { await new Promise((r) => setTimeout(r, backMs)); return connection(); };
  const ws = connection() || await back(); // its app connects again within 5 s
  if (!ws) throw Object.assign(new Error("The Mac is not connected"), { away: true });
  try { return await send(ws, action, params, waitMs); }
  catch (e) {
    if (e.late) throw e;
    console.log(`[Bridge] ${action}: ${e.message}`);
    if (!LOOKS.test(action)) throw new Error("The connection to the computer dropped before it answered. It may have been done, so look at how things stand before doing it again.");
    const again = await back();
    if (!again) throw e;
    return send(again, action, params, waitMs);
  }
}

module.exports = { ask, LOOKS, WAIT_MS };

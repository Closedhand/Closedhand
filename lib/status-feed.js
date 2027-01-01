// lib/status-feed.js -- Activity feed for tool execution status
// Accumulates StatusEvents and delegates rendering to platform-specific renderers.

const { INTERNAL_TOOLS } = require("./tools/definitions");
const { theirs } = require("./pc-words");
const { computerLine, appInFront } = require("./computer-lines");

// ============================================================================
// ACTIVITY DESCRIPTIONS
// ============================================================================

// Families of tools with no line of their own, by name.
const FALLBACK_MAP = [
  [/^(gmail_send_draft|outlook_send_draft|send_mail_draft)$/, "Sending the draft"],
  [/^bridge_session_/, "Working in Terminal on your Mac"],
  [/^sandbox_/, "Working on the sandbox computer"],
];

// Plain words for tools whose definition has no activityDescription.
const PLAIN = {
  delegate_email_thread: "Updating who can reply to an email conversation",
  recall_sources: "Checking what I remember from your connections",
  configure_source_recall: "Setting up what I remember from a connection",
  list_schedules: "Checking your reminders",
  remove_schedule: "Removing a reminder",
  read_cached_record: "Reading the original",
  outlook_cal_update_event: "Updating a calendar event",
  outlook_cal_delete_event: "Removing a calendar event",
  send_location: "Sending a map",
  save_location: "Saving where you are",
  get_settings: "Checking your settings",
  update_settings: "Updating your settings",
  disconnect_service: "Disconnecting a service",
  list_flights: "Checking your flights",
  list_bookings: "Checking your bookings",
  booking_scan: "Looking for new bookings in your email",
  booking_update: "Updating the booking on your dashboard",
  plans_settle: "Updating your plans",
  agent_cancel: "Stopping a task",
  automation_run: "Running a routine",
  automation_pause: "Switching a routine off",
  automation_resume: "Switching a routine on",
  automation_update: "Changing a routine",
  automation_delete: "Deleting a routine",
  page_delete: "Deleting a page",
  goal_delete: "Deleting a goal",
  file_delete: "Deleting a file",
  file_search_folders: "Changing Search",
  skill_manage: "Changing your skills",
  usage_summary: "Reading your usage",
  connection_job: "Changing a connection",
  spend_limits: "Changing the spending rules",
  forget_messages: "Deleting messages",
  bridge_clipboard_read: "Reading your clipboard",
  bridge_clipboard_write: "Copying to your clipboard",
  bridge_keep_awake: "Changing whether your Mac stays awake",
  mcp_resources: "Reading from a connected service",
  mcp_prompt: "Getting instructions from a connected service",
  project_create: "Starting a project",
  project_update: "Updating a project",
  project_get: "Checking a project",
};

// Closedhand's own bookkeeping, not something the person asked for: no line.
const HIDDEN = new Set(["get_tool_details", "use_skill"]);

const GENERIC = "Working on it";
// What it already knows, never a search from nothing: "Looking for anything
// relevant" read as having no idea what they had been talking about.
const RECALL = "Recalling what I know about this";
// The same wait when they gave Closedhand something to do: "Recalling what I
// know about this" answered "open Notepad" as if it were a question.
const STARTING = "Getting started";

/** A step the person sees is never named by an internal tool name. */
function isHidden(toolName) {
  return HIDDEN.has(toolName);
}

/** "Using Notion" for a tool from a service the person connected. */
function connectedServiceDescription(toolName) {
  try {
    const name = require("./user-mcp").serverNameForTool(toolName);
    return name ? `Using ${name}` : null;
  } catch (_) { return null; }
}

/**
 * Get a human-readable activity description for a tool call.
 * A tool on their computer or the sandbox computer says what it does there
 * (lib/computer-lines.js; `app` is the one in front). Then checks the tool's activityDescription function, then the plain-words
 * map, the fallback patterns, and the connected service the tool belongs to.
 */
function getActivityDescription(toolName, input, app = "") {
  const onComputer = computerLine(toolName, input, app);
  if (onComputer) return onComputer;

  // Check tool definition for activityDescription function
  const toolDef = INTERNAL_TOOLS.find(t => t.name === toolName);
  if (toolDef && typeof toolDef.activityDescription === "function") {
    try {
      const desc = toolDef.activityDescription(input || {});
      if (desc) return desc;
    } catch (e) {}
  }

  if (PLAIN[toolName]) return theirs(PLAIN[toolName]);

  // Fallback to regex map
  for (const [pattern, text] of FALLBACK_MAP) {
    if (pattern.test(toolName)) return theirs(text);
  }

  return connectedServiceDescription(toolName);
}

// ============================================================================
// STATUS EVENT
// ============================================================================

/**
 * @typedef {Object} StatusEvent
 * @property {"thinking"|"tool_start"|"tool_end"|"done"} type
 * @property {string|null} toolName
 * @property {string} description - human-readable activity description
 * @property {boolean|null} success - null for start/thinking, true/false for end
 * @property {number} iteration - which tool loop iteration (1-based)
 * @property {number|null} elapsed - ms since tool_start (only on tool_end)
 * @property {number} timestamp - Date.now()
 */

// ============================================================================
// STATUS FEED
// ============================================================================

class StatusFeed {
  /**
   * @param {Object} renderer - Platform-specific renderer
   * @param {Function} renderer.update - Called with (events[], latestEvent)
   * @param {Function} renderer.clear - Called on done/cleanup
   */
  constructor(renderer) {
    this.renderer = renderer;
    this.events = [];
    this._toolStartTimes = {};
    this._iteration = 0;
    this._app = ""; // the app on their computer the last step was in
  }

  emit(event) {
    if ((event.type === "tool_start" || event.type === "tool_end") && isHidden(event.toolName)) return;
    // For the app's own thinking marks (a no answered at once), not a step.
    if (event.type === "quiet") return;
    // Auto-fill timestamp
    if (!event.timestamp) event.timestamp = Date.now();

    // Recall, before the model sees the message: said in plain words, and
    // like thinking, never a step of its own in a chat app.
    if (event.type === "recall") event.description = event.description || (event.job ? STARTING : RECALL);

    // Track iterations
    if (event.type === "thinking") {
      this._iteration++;
      event.iteration = this._iteration;
      event.description = event.description || "Thinking";
    }

    // Generate description for tool events
    if (event.type === "tool_start") {
      event.iteration = this._iteration;
      if (!event.description) {
        event.description = getActivityDescription(event.toolName, event.input, this._app) || GENERIC;
      }
      this._app = appInFront(event.toolName, event.input, this._app);
      this._toolStartTimes[event.toolName + "_" + event.timestamp] = event.timestamp;
      // Store the key so tool_end can find it
      event._startKey = event.toolName + "_" + event.timestamp;
    }

    if (event.type === "tool_end") {
      event.iteration = this._iteration;
      // Calculate elapsed from matching start
      const starts = Object.entries(this._toolStartTimes)
        .filter(([k]) => k.startsWith(event.toolName + "_"))
        .sort(([, a], [, b]) => b - a); // most recent first
      if (starts.length > 0) {
        event.elapsed = event.timestamp - starts[0][1];
        delete this._toolStartTimes[starts[0][0]];
      }
      // Carry forward description from matching start event
      if (!event.description) {
        const matchingStart = [...this.events].reverse().find(
          e => e.type === "tool_start" && e.toolName === event.toolName
        );
        event.description = matchingStart?.description || getActivityDescription(event.toolName, event.input) || GENERIC;
      }
    }

    if (event.type === "done") {
      event.description = event.description || "Done";
    }

    this.events.push(event);

    // Delegate to renderer
    try {
      if (this.renderer && this.renderer.update) {
        this.renderer.update(this.events, event);
      }
    } catch (e) {
      console.error("[status-feed] Renderer error:", e.message);
    }

    // Auto-clear on done
    if (event.type === "done") {
      this.clear();
    }
  }

  clear() {
    try {
      if (this.renderer && this.renderer.clear) {
        this.renderer.clear();
      }
    } catch (e) {}
  }
}

// ============================================================================
// PLATFORM RENDERERS
// ============================================================================

/**
 * Web chat renderer -- sends activity events via WebSocket
 */
function createWebRenderer(userId, sendToUser) {
  return {
    update(events, latest) {
      // Send the full event list so the client can render the complete timeline
      sendToUser(userId, {
        type: "activity",
        events: events.map(e => ({
          type: e.type,
          toolName: e.toolName || null,
          description: e.description,
          success: e.success ?? null,
          notFound: e.notFound === true,
          ...(e.why ? { why: e.why } : {}),
          elapsed: e.elapsed ?? null,
          iteration: e.iteration,
          timestamp: e.timestamp,
          // A picture being made: how far it has got (lib/image-generation.js).
          ...(e.type === "picture" ? { stage: e.stage || null, step: e.step ?? null, of: e.of ?? null, share: e.share ?? null, what: e.what || "", shape: e.shape || "square" } : {}),
        })),
      });
    },
    clear() {
      // Client handles cleanup when it receives type "done" in events
    },
  };
}

/**
 * Edit-in-place renderer for Telegram.
 * Sends one status message and edits it as tools progress.
 * Debounces edits to avoid rate limits.
 */
function createEditInPlaceRenderer(chatId, platform, { sendFn, editFn, deleteFn }) {
  let messageInfo = null;
  let debounceTimer = null;
  let pendingText = null;
  let deleted = false;

  function formatEvents(events) {
    const lines = [];
    const toolEvents = events.filter(e => e.type === "tool_start" || e.type === "tool_end");

    // Group by tool execution (pair starts with ends)
    const completed = [];
    const running = [];

    for (const ev of toolEvents) {
      if (ev.type === "tool_end") {
        completed.push(ev);
      } else if (ev.type === "tool_start") {
        // Check if there's a matching end
        const hasEnd = toolEvents.find(
          e => e.type === "tool_end" && e.toolName === ev.toolName && e.timestamp > ev.timestamp
        );
        if (!hasEnd) running.push(ev);
      }
    }

    for (const ev of completed) {
      const elapsed = ev.elapsed ? ` (${(ev.elapsed / 1000).toFixed(1)}s)` : "";
      if (ev.success === false) {
        lines.push(`${platform === "telegram" ? "\u274c" : "x"} ${ev.description}${elapsed}`);
      } else {
        lines.push(`${platform === "telegram" ? "\u2705" : "ok"} ${ev.description}${elapsed}`);
      }
    }

    for (const ev of running) {
      lines.push(`${platform === "telegram" ? "\ud83d\udd35" : "..."} ${ev.description}...`);
    }

    return lines.join("\n") || "Working on it…";
  }

  function flush() {
    if (deleted || !pendingText) return;
    const text = pendingText;
    pendingText = null;

    if (!messageInfo) {
      // First message: send new
      sendFn(chatId, text).then(info => { messageInfo = info; }).catch(() => {});
    } else {
      // Edit existing
      editFn(messageInfo, text).catch(() => {});
    }
  }

  return {
    update(events, latest) {
      if (deleted) return;
      // Skip pure thinking and recall events (no visible change needed)
      if ((latest.type === "thinking" || latest.type === "recall") && events.every(e => e.type === "thinking" || e.type === "recall")) return;

      pendingText = formatEvents(events);

      // Debounce: 250ms to batch rapid events (fast enough to feel responsive)
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(flush, 250);
    },
    clear() {
      deleted = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (messageInfo) {
        deleteFn(messageInfo).catch(() => {});
        messageInfo = null;
      }
    },
  };
}

// Why a step went wrong, in a few words for the step's line, where the
// error says it plainly; null leaves "Didn't work". Every failed step said only
// "Didn't work" while the sandbox computer lacked disk space and Terminal
// was off, so the person couldn't tell what to change (2026-12-10).
function whyFailed(error) {
  const said = String(error || "");
  const off = /(?:needs |^)([A-Z][\w ]{1,20}?)(?:, which)? is switched off in the Closedhand menu/.exec(said);
  if (off) return `${off[1]} is off on the ${theirs("Mac")}`;
  if (/disk space|no space left|ENOSPC/i.test(said)) return "Not enough disk space";
  return null;
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  StatusFeed,
  whyFailed,
  getActivityDescription,
  createWebRenderer,
  createEditInPlaceRenderer,
  isHidden,
  PLAIN,
  HIDDEN,
  GENERIC,
};

// One card for a step. When a step holds several changes that each wait for
// the person's yes (six events to delete, a message to each of three people),
// they go on one card, numbered, and one yes does them all: asked one by one,
// "clear my Friday" took six yeses, and each of them cost a round with the
// LLM. A single change keeps its card word for word.

// Every question that waits for a yes has one shape, so each reads the same
// wherever it comes from: a bold line naming what would happen, a line or two
// about it, the facts under bold labels, anything that would be sent as a
// quote and any code or command in a monospace block, each shown whole,
// warnings under their own bold heading, and the reply last, where linked
// WhatsApp finds it for a 👍 (lib/platforms/whatsapp-linked.js askShown).
function shape({ title, lead, fields = [], bullets = [], quoted, code, extra = [], reply }) {
  const blocks = [[`**${title}**`, lead].filter(Boolean).join("\n")];
  // A fact is [label, value], left out when it has no value, or a line
  // written already (a calendar change's "from → to" lines).
  const facts = fields.flatMap((f) => Array.isArray(f) ? (f[1] != null && String(f[1]) !== "" ? [`**${f[0]}:** ${f[1]}`] : []) : String(f || "").split("\n").filter(Boolean));
  if (facts.length) blocks.push(facts.join("\n"));
  if (bullets.length) blocks.push(bullets.map((b) => `- ${b}`).join("\n"));
  if (quoted != null && String(quoted).trim()) blocks.push(require("./chat-format").quote(String(quoted)));
  if (code != null && String(code).trim()) blocks.push(fence(code));
  for (const e of extra) if (e && String(e).trim()) blocks.push(String(e).trim());
  if (reply) blocks.push(reply);
  return blocks.join("\n\n");
}
// A monospace block, which nothing inside it can close early.
const FENCE = "`".repeat(3);
const fence = (code) => `${FENCE}\n${String(code).split(FENCE).join("'''").replace(/\n+$/, "")}\n${FENCE}`;

// Any card's own "Reply yes or no" sentence, wherever it stands in it, with
// whatever follows it on its line.
const REPLY = /[ \t]*Reply "yes" to [^\n]*?"no" to [^\n.]*\.[^\n]*/g;

// What a card says it would do, without its question.
function body(card) {
  return String(card || "").replace(REPLY, "").replace(/\n{3,}/g, "\n\n").trim();
}

function together(cards) {
  const list = (cards || []).filter(Boolean);
  if (list.length <= 1) return list[0] || "";
  const n = list.length;
  return `**${n} things to do**\n\n${list.map((c, i) => `${i + 1}. ${body(c)}`).join("\n\n")}\n\nReply "yes" to do all ${n}, or "no" to cancel them.`;
}

// A change a background task wants to make that the chat asks about first:
// anything but a read through a service's API or the sandbox gateway, a
// calendar event deleted or changed, a service disconnected, a thread handed
// over. A task once deleted a person's Gmail draft through the gateway
// without asking, as tasks paused only for sends and payments.
// The card says what in a line or two; null when nothing needs asking.
const CHANGES = new Set(["api_request", "forget_messages", "sandbox_gateway", "outlook_cal_delete_event", "outlook_cal_update_event", "calendar_delete_event", "gcal_delete_event", "gcal_update_event", "caldav_delete_event", "caldav_update_event", "disconnect_service", "delegate_email_thread", "automation_delete", "page_delete", "goal_delete", "file_delete", "file_search_folders", "skill_manage"]);
const SERVICE_NAMES = { google: "Google", microsoft: "Microsoft", shopify: "Shopify", slack: "Slack", notion: "Notion", github: "GitHub", xero: "Xero" };
const ASK = `Reply "yes" to let it, or "no" to stop it.`;
const LEAD = "A task wants to do this.";
// A routine's name as it reads: they are kept as "oil-monitor".
const routineName = (v) => { const s = String(v || ""), n = /\s/.test(s) ? s : s.replace(/[-_]+/g, " "); return (n.charAt(0).toUpperCase() + n.slice(1)).slice(0, 80); };
const serviceOf = (input) => input.service && input.service !== "none" ? SERVICE_NAMES[input.service] || input.service : null;
function taskChangeCard(toolName, input = {}) {
  if (!CHANGES.has(toolName)) return null;
  if (toolName === "api_request" || toolName === "sandbox_gateway") {
    const method = String(input.method || "GET").toUpperCase();
    if (method === "GET") return null;
    if (require("./send-gate").graphqlRead(method, input.url, input.body)) return null;
    let where = String(input.url || "");
    try { const u = new URL(where); where = u.host + u.pathname; } catch { /* shown as given */ }
    return shape({ title: apiTitle(input), lead: LEAD, code: `${method} ${where}`, reply: ASK });
  }
  const called = input.summary || input.event_name || input.event_title;
  const event = called ? ` "${called}"` : "";
  if (/delete_event$/.test(toolName)) return shape({ title: `Delete the calendar event${event}`, lead: LEAD, reply: ASK });
  if (/update_event$/.test(toolName)) return shape({ title: `Change the calendar event${event}`, lead: LEAD, reply: ASK });
  if (toolName === "automation_delete") return shape({ title: `Delete the routine "${routineName(input.name)}"`, lead: LEAD, reply: ASK });
  if (toolName === "page_delete") return shape({ title: `Delete the page "${String(input.title || "").slice(0, 80)}"`, lead: LEAD, reply: ASK });
  if (toolName === "goal_delete") return shape({ title: `Delete the goal "${String(input.title || "").slice(0, 80)}"`, lead: LEAD, reply: ASK });
  if (toolName === "file_delete") return shape({ title: `Delete the file "${String(input.name || "").slice(0, 80)}"`, lead: LEAD, reply: ASK });
  if (toolName === "file_search_folders" && input.action !== "remove") return null;
  if (toolName === "skill_manage" && input.action !== "install" && input.action !== "remove") return null;
  if (toolName === "forget_messages" || toolName === "file_search_folders" || toolName === "skill_manage") return setupChangeCard(toolName, input);
  if (toolName === "disconnect_service") return shape({ title: `Disconnect ${SERVICE_NAMES[input.service] || input.service || "a connection"}`, lead: LEAD, reply: ASK });
  const who = Array.isArray(input.participants) ? input.participants.join(", ") : input.participants;
  if (input.stop) return shape({ title: "Stop an email conversation", lead: LEAD, reply: ASK });
  return shape({ title: `Answer ${who || "someone"} by email for seven days`, lead: LEAD, fields: [["Task", input.purpose]],
    extra: [input.shared_brief && `**Details that may be shared:**\n${require("./chat-format").quote(String(input.shared_brief))}`], reply: ASK });
}
function apiTitle(input) {
  const method = String(input.method || "GET").toUpperCase();
  const which = require("./just-done").newOrThere(input), at = serviceOf(input);
  // Whether it makes something new comes first: a card headed "Create or
  // change something", or "Make a change", left the person guessing which.
  if (which === "existing" && method !== "DELETE") return `Change something already in ${at ? `your ${at} account` : "place"}`;
  if (which === "new") return `Add something new${at ? ` to your ${at} account` : ""}`;
  return `${method === "DELETE" ? "Delete something" : "Make a change"}${at ? ` in your ${at} account` : ""}`;
}
// The same, for whoever writes its words (lib/plain-change.js).
function apiAction(input) {
  const which = require("./just-done").newOrThere(input);
  return which === "existing" ? "change one that already exists, making nothing new. Start with \"Change\" and its name or number as the conversation has it, and list only what changes"
    : which === "new" ? "make a new one, beside any already there. Start with \"Create a new\"" : "make this change";
}

// The same card, with a change made straight through a service's API said in
// words: "POST www.googleapis.com/calendar/v3/..." tells nobody what they
// would be agreeing to. A delete keeps its address, as a wrong name on
// something that can't be brought back is worse than none; so does a change
// whose words could not be written.
async function plainTaskCard(toolName, input = {}, { userId, store, conversation } = {}) {
  const card = taskChangeCard(toolName, input);
  if (!card || (toolName !== "api_request" && toolName !== "sandbox_gateway") || String(input.method).toUpperCase() === "DELETE") return card;
  const words = await require("./plain-change").plainWords({ userId, store, conversation, server: serviceOf(input), action: apiAction(input), input });
  return words ? shape({ title: apiTitle(input), lead: words.lead, bullets: words.details, reply: ASK }) : card;
}

// What chat asks before a change to how Closedhand is set up: File Search,
// skills, messages in this conversation (engine.js puts it).
function setupChangeCard(toolName, input) {
  const reply = `Reply "yes" to go ahead, or "no" to leave it.`;
  const name = (v) => String(v || "").slice(0, 80);
  if (toolName === "file_search_folders") return shape({ title: `Remove "${name(input.path)}" from Search`, lead: "What was read from it goes from the index. The folder itself stays where it is.", reply });
  if (toolName === "skill_manage" && input.action === "install") return shape({ title: "Install a skill", lead: input.accept_warnings ? "Despite the safety scan's warnings." : "It is scanned for safety first.", code: name(input.url), reply });
  if (toolName === "skill_manage") return shape({ title: `Remove the skill "${name(input.name)}"`, reply });
  const quotes = (Array.isArray(input.quotes) ? input.quotes : []).map((q) => `"${name(q)}"`);
  return shape({ title: `Delete ${quotes.length === 1 ? "the message" : "the messages"} with ${quotes.join(", ")}`, lead: "From this conversation and from what Closedhand recalls. Anything already in a Context Note or a Pinned Fact stays.", reply });
}

module.exports = { shape, fence, together, body, taskChangeCard, plainTaskCard, apiTitle, apiAction, setupChangeCard, routineName };

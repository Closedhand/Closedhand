// One yes for a whole job. A job of several changes, in a connected app or
// with Closedhand's own tools (create an invoice, add an email to the
// contact, approve the invoice; move three calendar events)
// used to ask before each one, so the person said yes three times to things
// they had already agreed to, each a separate card with no picture of the
// whole. Now Closedhand can put the plan first (the plan_changes tool): every
// change in plain words, on one card. Their yes approves exactly those: each
// listed change then runs without a card of its own, once per time it was
// listed, in the next two hours, whether the chat or a task it hands to makes
// it. Anything not on the plan still asks, and so does anything that always
// gets a card of its own (a send, a payment, data going somewhere new, a
// delete), however the plan words it.

const HOLD_MS = 2 * 60 * 60 * 1000;
const _grants = new Map(); // userId -> { left: Map(toolName -> count), until }

// The changes a plan names that a yes to it can approve: a real tool, named
// exactly, that is not one of those that always ask on their own.
function approvable(toolName) {
  const t = String(toolName || "");
  if (!t || t === "plan_changes") return false;
  if (require("./send-gate").SEND_TOOLS.has(t)) return false;
  // Undoing, money moving, sending, or someone else given access.
  if (/delete|remove|destroy|void|archive|disconnect|revoke|cancel|refund|transfer|send|delegate|share|grant|invite|publish/i.test(t)) return false;
  return true;
}

function steps(input) {
  return (Array.isArray(input && input.steps) ? input.steps : [])
    .map((s) => ({ does: String((s && s.does) || "").trim(), tool: String((s && s.tool) || "").trim() }))
    .filter((s) => s.does);
}

// The card: the plan in the person's words, numbered, and one question.
// A step that will still ask on its own says so, so the yes promises nothing
// it does not do.
function card(input) {
  const list = steps(input);
  const lines = list.map((s, i) => `${i + 1}. ${s.does}${s.tool && !approvable(s.tool) ? " (I'll check with you before this one)" : ""}`);
  return require("./confirm-card").shape({
    title: list.length === 1 ? "The plan" : `The plan, ${list.length} steps`,
    fields: [lines.join("\n")],
    reply: `Reply "yes" to go ahead with all of it, or "no" to stop.`,
  });
}

// Their yes, recorded.
function grant(userId, input, now = Date.now()) {
  const left = new Map();
  for (const s of steps(input)) if (approvable(s.tool)) left.set(s.tool, (left.get(s.tool) || 0) + 1);
  _grants.set(String(userId), { left, until: now + HOLD_MS });
  return [...left.values()].reduce((a, b) => a + b, 0);
}

// Whether this change was on a plan they said yes to; uses up that step.
function take(userId, toolName, now = Date.now()) {
  const g = _grants.get(String(userId));
  if (!g || now > g.until || !approvable(toolName)) return false;
  const n = g.left.get(toolName) || 0;
  if (n <= 0) return false;
  if (n === 1) g.left.delete(toolName); else g.left.set(toolName, n - 1);
  if (!g.left.size) _grants.delete(String(userId));
  return true;
}

function clear(userId) { _grants.delete(String(userId)); }

module.exports = { card, grant, take, clear, approvable, steps, HOLD_MS };

// lib/draft-shown.js: a mail draft made or changed in a chat turn, shown whole
// after the reply, as the mailbox holds it now, when the chat cannot be given
// its review page (lib/draft-review.js).
//
// Told only that a draft was rewritten and saved, the person had to open their
// drafts to see what would go, then come back to say send. Shown
// here, whole, a plain "send" after it goes in one step: lib/send-preview.js
// approvedAsShown takes a yes as approval when the wording was shown word for
// word, with every address and every file named. Each draft tool reads the
// draft back after saving it (holds, lib/tools/handlers.js), so what is shown
// is the mailbox's own copy, never the model's account of it.

const DRAFT_TOOLS = new Set(["gmail_create_draft", "gmail_draft_update", "outlook_create_draft", "outlook_draft_update", "create_mail_draft", "update_mail_draft"]);

// The draft a successful draft tool read back, or null.
function heldBy(toolName, result) {
  if (!DRAFT_TOOLS.has(toolName) || !result || result.error || result.success !== true) return null;
  const h = result.holds;
  return h && typeof h === "object" && String(h.wording || "").trim() ? h : null;
}

// The draft a successful draft tool made or changed: where it is, for its
// review page (lib/draft-review.js), and as read back. Or null.
function madeBy(toolName, result) {
  const holds = heldBy(toolName, result);
  return holds ? { tool: toolName, draftId: result.draft_id || null, account: result.account || null, holds } : null;
}

const nobody = (v) => !String(v || "").trim() || /^nobody$/i.test(String(v).trim());
const unquote = (text) => String(text || "").split("\n").map((l) => l.replace(/^\s*>\s?/, "")).join("\n");

// The draft as a message of its own: who it goes to, its files, its wording.
function view(h) {
  const lines = [];
  if (!nobody(h.to)) lines.push(`*To:* ${h.to}`);
  if (!nobody(h.cc)) lines.push(`*Cc:* ${h.cc}`);
  if (h.from && !/own address/i.test(h.from)) lines.push(`*From:* ${h.from}`);
  if (h.subject) lines.push(`*Subject:* ${h.subject}`);
  if (Array.isArray(h.files) && h.files.length) lines.push(`*Attaching:* ${h.files.join(", ")}`);
  const body = String(h.wording).trim().split("\n").map((l) => (l.trim() ? `> ${l}` : ">")).join("\n");
  return `${lines.join("\n")}${lines.length ? "\n\n" : ""}${body}`;
}

// The reply with the draft after it, as its own message, unless the reply
// already shows its wording word for word.
function withDraft(reply, h) {
  if (!h) return reply;
  const followOn = require("./follow-on");
  const { compare } = require("./send-preview");
  const wording = String(h.wording).trim();
  if (followOn.parts(reply).some((p) => compare([unquote(p)], wording)?.same)) return reply;
  return `${String(reply || "").trim()}\n\n[[next]]\n\n${view(h)}`;
}

module.exports = { heldBy, madeBy, view, withDraft, DRAFT_TOOLS };

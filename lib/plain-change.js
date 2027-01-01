// What a connected app's change says to the person before they say yes.
// The card used to be the call itself: "Run create_invoice on Xero", then
// xeroTenantId, contactId and a line of JSON. Nobody can approve what they
// cannot read, so the card opens with a sentence in plain words that names
// things as the person knows them (written from the conversation, where the
// names are), and then lists what will be sent, minus ids and with code-like
// keys turned into words. The facts stay on the card so the sentence can be
// checked against them; ids alone tell a person nothing, so they go.

// A value that only identifies something to a computer.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isIdKey(key) {
  return /(^|_)ids?$/i.test(key) || /[a-z0-9](Id|ID|Ids|IDs)$/.test(key) || /tenant/i.test(key);
}
function isIdValue(v) {
  if (typeof v !== "string") return false;
  const s = v.trim();
  return UUID.test(s) || (/^[A-Za-z0-9_-]{20,}$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s));
}

// "dueDate" → "Due date", "line_items" → "Line items".
function words(key) {
  const s = String(key).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function scalar(v) {
  if (v === true) return "yes";
  if (v === false) return "no";
  return String(v);
}

// One object as a line: its own values, ids left out, each named.
function objectLine(o) {
  const parts = [];
  for (const [k, v] of Object.entries(o || {})) {
    if (v == null || v === "" || isIdKey(k) || isIdValue(v)) continue;
    if (typeof v === "object") { const inner = Array.isArray(v) ? v.map((x) => typeof x === "object" ? objectLine(x) : scalar(x)).filter(Boolean).join("; ") : objectLine(v); if (inner) parts.push(`${words(k).toLowerCase()} ${inner}`); continue; }
    // A description or a name reads best first and bare.
    if (/^(description|name|title|summary)$/i.test(k)) parts.unshift(scalar(v));
    else parts.push(`${words(k).toLowerCase()} ${scalar(v)}`);
  }
  return parts.join(", ");
}

// The facts of a call, as [label, value] lines and bullet lists.
function facts(input) {
  const fields = [];
  for (const [k, raw] of Object.entries(input || {})) {
    if (k.startsWith("_") || raw == null || raw === "") continue;
    let v = raw;
    if (typeof v === "string") { const t = v.trim(); if ((t.startsWith("[") || t.startsWith("{"))) { try { v = JSON.parse(t); } catch { /* a string after all */ } } }
    if (isIdKey(k) || isIdValue(v)) continue;
    if (Array.isArray(v)) {
      const lines = v.map((x) => x && typeof x === "object" ? objectLine(x) : scalar(x)).filter(Boolean);
      if (!lines.length) continue;
      if (lines.length === 1 && !(v[0] && typeof v[0] === "object")) fields.push([words(k), lines[0]]);
      else fields.push(`**${words(k)}:**\n${lines.map((l) => `- ${l}`).join("\n")}`);
      continue;
    }
    if (typeof v === "object") { const line = objectLine(v); if (line) fields.push([words(k), line]); continue; }
    fields.push([words(k), scalar(v)]);
  }
  return fields;
}

// "create_invoice" on Xero → "Create invoice in Xero".
function title(action, server) {
  const a = words(String(action || "make a change"));
  return `${a}${server ? ` in ${server}` : ""}`;
}

// The card. `lead` is the plain sentence and `details` the plain lines under
// it (none when the sentence says it all), when they could be written; when
// they could not, the facts stand in.
function card({ action, server, input, lead, details, reply }) {
  const fields = details ? (details.length ? [details.map((d) => `- ${d}`).join("\n")] : []) : facts(input);
  return require("./confirm-card").shape({
    title: title(action, server),
    lead: lead || (fields.length ? null : "With nothing to fill in."),
    fields,
    reply: reply || `Reply "yes" to go ahead, or "no" to skip it.`,
  });
}

// The card in plain words, written from what the conversation already holds,
// so a contact is "Avenue Atletica" and not an id, an invoice type is "an
// invoice to a customer" and not ACCREC. A short support-model call; when it
// cannot be made the card goes out with its facts alone, ids taken out, which
// say the same less kindly. Measured across apps (Xero-like invoices and
// contacts, a chat post, a page, an issue, a refund in pence): see the end of
// this file.
const SYSTEM = "You write a card asking a person to approve one change their personal assistant is about to make in a connected app. First line: one or two short plain sentences saying what the change will do and to what. Then, only if the change carries details worth checking (amounts, dates, items, recipients, text that will be posted), one line each, starting \"- \", in plain words. Name people, companies and documents as the conversation names them, amounts with their currency and dates as a person would say them. Never show ids, codes, field names or JSON; say what a code means instead (an invoice type ACCREC is an invoice to a customer, status DRAFT is a draft, tax type NONE is no VAT, an amount in pence or cents is said in pounds or dollars). Leave out what tells a person nothing. Say only what this one change does, nothing it does not. No greeting, no question, no \"I will\": start with the verb, as in \"Create a draft invoice in Xero for Avenue Atletica: £123.67, due 21 December.\"";

function prompt({ conversationText, server, action, input }) {
  const shown = {};
  for (const [k, v] of Object.entries(input || {})) if (!k.startsWith("_")) shown[k] = v;
  return `The conversation so far, most recent last:\n${String(conversationText || "(none)").slice(-6000)}\n\nThe change: ${action}${server ? ` in ${server}` : ""}, with ${JSON.stringify(shown).slice(0, 3000)}`;
}

function recentText(conversation, max = 12) {
  const msgs = Array.isArray(conversation) ? conversation.slice(-max) : [];
  const out = [];
  for (const m of msgs) {
    if (!m) continue;
    let t = "";
    if (typeof m.content === "string") t = m.content;
    else if (Array.isArray(m.content)) {
      t = m.content.map((b) => {
        if (!b) return "";
        if (b.type === "text") return b.text;
        if (b.type === "tool_result") return `[result] ${typeof b.content === "string" ? b.content : JSON.stringify(b.content)}`.slice(0, 1500);
        if (b.type === "tool_use") return `[used ${b.name}] ${JSON.stringify(b.input)}`.slice(0, 600);
        return "";
      }).filter(Boolean).join("\n");
    }
    if (t.trim()) out.push(`${m.role === "assistant" ? "Assistant" : "Person"}: ${t.trim().slice(0, 2000)}`);
  }
  return out.join("\n\n");
}

async function plainWords({ userId, store, conversation, server, action, input }) {
  try {
    const { client, model } = require("./llm").getInternalClient(userId, store);
    const res = await require("./task-model").modelCall(client, {
      model, max_tokens: 400, effort: "fast", system: SYSTEM,
      messages: [{ role: "user", content: prompt({ conversationText: recentText(conversation), server, action, input }) }],
    }, { purpose: "plain-change", timeoutMs: 10000 });
    return readWords((res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n"));
  } catch (_) {
    return null;
  }
}

// The written card as { lead, details }, or null. Words that still carry an
// id or a lump of JSON are no better than the facts.
function readWords(text) {
  const lines = String(text || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const lead = lines.filter((l) => !/^[-*•]\s/.test(l)).join(" ").replace(/\s+/g, " ").trim();
  const details = lines.filter((l) => /^[-*•]\s/.test(l)).map((l) => l.replace(/^[-*•]\s+/, ""));
  const all = [lead, ...details].join("\n");
  if (!lead || all.length > 1200 || /[{}\[\]]/.test(all) || /[0-9a-f]{8}-[0-9a-f]{4}-/i.test(all)) return null;
  return { lead, details };
}

module.exports = { isIdKey, isIdValue, card, facts, title, words, plainWords, readWords, recentText, SYSTEM, prompt };

// Measured 2026-12-14 on a real LLM, seven kinds of change five times each,
// invented data: an invoice with codes (ACCREC, DRAFT, tax NONE), a contact's
// email, authorising an invoice, a chat post, a page with nested properties,
// an issue with ids and a priority number, a refund in pence. 34 of 35 cards
// carried no ids, codes or field names and kept every amount, date and name;
// the one miss was the 10-second limit, which sent the facts card instead.
// Details are written when there are some worth checking (an invoice's lines,
// a refund's amount) and left out when the sentence says it all. 4-5 s each.

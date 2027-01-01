// lib/draft-review.js: a mail draft's review page, /draft/<id>.
//
// A draft Closedhand writes or changes is told in the chat in a few lines,
// who it goes to and from, with a link, rather than pasted whole: a whole
// draft made a WhatsApp chat a wall of text, and without it the person had
// to open their drafts to see what would go. The page (webapp/draft-page.js)
// reads the draft from the mailbox each time it opens and keeps nothing of
// it: a row here holds only where the draft is, a fingerprint of it as
// shared, and the chat it was shared in. Send on the page sends it, and the
// chat is told. Edit on the page changes its subject and wording in the
// mailbox (save), and its card in the chat then shows that (redraw); its files
// open from the page (file). "Send" in the chat sends it in one step while
// it is unchanged since the link was shared (approvedByLink). A link lasts a
// day.

const crypto = require("crypto");
const ctx = require("./context");
const { supabase } = require("./db");

const DAY = 86400000;
const SEND = { gmail: "gmail_send_draft", outlook: "outlook_send_draft", imap: "send_mail_draft" };
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINKED = /\/draft\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

// Which mailbox a draft tool works in.
function kindOf(toolName) {
  const t = String(toolName || "");
  if (/^gmail_/.test(t)) return "gmail";
  if (/^outlook_/.test(t)) return "outlook";
  if (/^(create_mail_draft|update_mail_draft|reply_to_mail|send_mail_draft)$/.test(t)) return "imap";
  return null;
}

const squash = (v) => String(v || "").replace(/\s+/g, " ").trim().toLowerCase();
const nobody = (v) => !String(v || "").trim() || /^nobody$/i.test(String(v).trim());
const ownAccount = (account) => (account && account !== "primary" ? String(account) : null);

// What a yes is to: who it goes to and from, the subject, the wording and
// the files. Read the same way when the link is shared and when it is sent.
function fingerprint(d) {
  const parts = [squash(d.from), squash(d.to), squash(d.cc), String(d.subject || "").trim(),
    String(d.body || "").replace(/\r\n/g, "\n").trim(), Array.isArray(d.files) ? d.files.map(String) : null];
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// The draft as its mailbox has it now (lib/tools/handlers.js describeDraft),
// in the person's context.
function live(kind, account, draftId) {
  const a = ownAccount(account);
  return require("./tools/handlers").describeDraft(SEND[kind], { draft_id: draftId, ...(a ? { account: a } : {}) });
}

// The page's address in this chat: in the web chat the path; in a chat app
// the personal URL, or none, since this computer's own address does not
// open on a phone.
async function link(platform, id) {
  if (platform === "web") return `/draft/${id}`;
  const base = await require("./config").dashboardBase();
  return base ? `${base.replace(/\/+$/, "")}/draft/${id}` : null;
}

// A review link for a draft, recorded. { id, url, draft } or null, when the
// chat has no way to the page or the draft cannot be read.
// absolute: a link that opens from any app, for a message that goes to several.
async function share(userId, { kind, account, draftId, platform, chatId, absolute = false, read = null }) {
  if (!SEND[kind] || !draftId || !userId) return null;
  const id = crypto.randomUUID();
  const url = await link(absolute ? "app" : platform, id);
  if (!url) return null;
  let draft;
  try { draft = await (read || live(kind, account, String(draftId))); }
  catch (e) { console.log(`[draft-review] could not read the draft: ${e.message}`); return null; }
  // Links last a day; older rows go as new ones come.
  const { error: oldError } = await supabase.from("draft_reviews").delete().eq("user_id", userId).lt("created_at", new Date(Date.now() - 2 * DAY).toISOString());
  if (oldError) console.warn("[draft-review] old links not cleared:", oldError.message);
  const { error } = await supabase.from("draft_reviews").insert({
    id, user_id: userId, kind, account: ownAccount(account), draft_id: String(draft.draft_id || draftId),
    seen: fingerprint(draft), platform: platform || null, chat_id: chatId == null ? null : String(chatId),
  });
  if (error) { console.error("[draft-review] could not record a link:", error.message); return null; }
  notePreview(id, draft);
  return { id, url, draft };
}

// What a review link shows in its preview in WhatsApp (lib/link-preview.js):
// the draft's subject and its opening words, kept in this process for the
// last 50 links. One not here goes without a preview.
// A card that shows the wording whole has no opening words in its preview:
// they would be said twice.
const PREVIEWS = new Map();
function notePreview(id, draft) {
  const subject = String(draft.subject || "").replace(/\s+/g, " ").trim();
  PREVIEWS.set(id, { title: subject || "(no subject)", description: shownWording(draft) ? "" : require("./link-preview").opening(draft.body) });
  while (PREVIEWS.size > 50) PREVIEWS.delete(PREVIEWS.keys().next().value);
}
const previewOf = (id) => PREVIEWS.get(String(id || "").toLowerCase()) || null;

// Its subject, then who it goes to and from, and its files, by address: the
// chat names them so a "send" after it is a yes to exactly them. Bold is
// **, which every chat shows as bold (WhatsApp's own * comes from it).
function lines(draft) {
  const out = [];
  const subject = String(draft.subject || "").replace(/\s+/g, " ").trim();
  if (subject) out.push(`**${subject.replace(/\*/g, "")}**`);
  if (!nobody(draft.to)) out.push(`**To:** ${draft.to}`);
  if (!nobody(draft.cc)) out.push(`**Cc:** ${draft.cc}`);
  const from = draft.from || (/@/.test(String(draft.account || "")) ? draft.account : "");
  if (from) out.push(`**From:** ${from}`);
  if (Array.isArray(draft.files) && draft.files.length) out.push(`**Attaching:** ${draft.files.join(", ")}`);
  return out;
}
// A short email is shown whole on its card, between who it goes to and the
// link, so it can be read and sent from the chat; a longer one is read on its
// page. Shown in the reply as well as on the card, a draft was said twice in
// a row (a 50-word reply quoted in full, then its card).
const SHOWN_WORDS = 100;
function shownWording(draft) {
  const body = require("./draft-words").split(draft?.body).own;
  return body && body.split(/\s+/).length <= SHOWN_WORDS ? body : null;
}
const quoted = (text) => text.split("\n").map((l) => (l.trim() ? `> ${l}` : ">")).join("\n");

// How each chat sends it from the card. WhatsApp: a 👍 on the card
// (lib/platforms/whatsapp-linked.js). Telegram: the link becomes Review and
// Send buttons (telegramCard). The web chat: Review and Send side by side
// (webapp/views/index.html draftActions). "send" in reply works everywhere.
function block(platform, url, draft) {
  const ask = platform === "web" ? `[Review it here](${url}), or say send.`
    : /^whatsapp/.test(String(platform || "")) ? `React 👍 to send, or read it first:\n${url}`
    : `Review it here, or say send:\n${url}`;
  return `${shownDraft(draft)}\n\n${ask}`.trim();
}
function shownDraft(draft) {
  const wording = shownWording(draft);
  return [...lines(draft), ...(wording ? ["", quoted(wording)] : [])].join("\n");
}

// A message with this link's card in it, the card now showing the draft as it
// is; what was said around it, and its link, stay. Unchanged without one.
function withCard(text, id, draft) {
  // A project's emoji may stand before it. Its subject looked for at the start
  // of the line only, a card edited in a project was given the subject twice.
  const card = new RegExp(`^([^\\p{L}\\p{N}*\\n\\[>]{0,16})(?:\\*\\*(?!To:)[^*\\n]+\\*\\*\\n)*\\*\\*To:\\*\\* (?:(?!^\\*\\*To:\\*\\* |^\\[\\[next\\]\\])[\\s\\S])*?(?=\\n\\n(?:\\[Review it here\\]\\(|Review it here, or say send:\\n|React 👍 to send, or read it first:\\n)\\S*/draft/${id}\\b)`, "mu");
  return String(text).replace(card, (_, mark) => mark + shownDraft(draft));
}

// Said in a draft tool's result, the turn a card follows: told this, the LLM
// leaves the card to Closedhand rather than writing its own, link and all. In
// a long chat it wrote a To/From/Subject/Body block and "No draft page link
// came back this time" above the real card (prompt-probes draft_card_*: clean
// in 2 of 10 runs without this line, 10 of 10 with it; the cards shown to the
// LLM as a note instead: 7 of 10, and it copied the note).
const CARD_FOLLOWS = "After your reply, Closedhand shows them the draft's subject, To, From and wording with a review link, as a message of its own: leave those out of yours and write no link.";

// The draft's wording, wherever the reply repeats it (quoted or not, in one
// run of paragraphs), taken out: the card shows it, or its page does.
function withoutWording(reply, wording) {
  const { norm } = require("./send-preview");
  const want = String(wording || "").replace(/\r\n/g, "\n").split(/\n\s*\n/).map(norm).filter(Boolean);
  if (!want.length) return reply;
  const text = String(reply || "");
  const lines = text.split("\n");
  const bare = lines.map((l) => l.replace(/^\s*>\s?/, ""));
  // Paragraphs as line ranges, split at lines blank once unquoted.
  const paras = [];
  for (let i = 0; i < lines.length; i++) {
    if (!bare[i].trim()) continue;
    const start = i;
    while (i + 1 < lines.length && bare[i + 1].trim()) i++;
    paras.push({ start, end: i, said: norm(bare.slice(start, i + 1).join("\n")) });
  }
  for (let k = 0; k + want.length <= paras.length; k++) {
    if (!want.every((w, j) => paras[k + j].said === w)) continue;
    const from = paras[k].start, to = paras[k + want.length - 1].end;
    console.log("[draft-review] left out the draft's wording repeated in the reply");
    const kept = [...lines.slice(0, from), ...lines.slice(to + 1)].join("\n").replace(/\n{3,}/g, "\n\n")
      .split(/\s*\[\[next\]\]\s*/).map((p) => p.trim()).filter(Boolean).join("\n\n[[next]]\n\n");
    return kept || text;
  }
  return reply;
}

// Who it goes to, its subject and its files, wherever the reply lists them
// itself, taken out: the card after it says them. Asked to show a draft again,
// the LLM is not told that a card follows (none was made that turn), wrote its
// own, and the person got the same message twice. Only a block of such lines
// goes, one of them naming who it goes to, and only lines that say nothing
// else, in whatever language their labels are.
function withoutCardLines(reply, draft) {
  const words = (x) => String(x || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const who = new Set(words([draft.to, draft.cc, draft.from, draft.account].filter((x) => !nobody(x)).join(" ")));
  const subject = words(draft.subject).join(" ");
  const files = (draft.files || []).map((f) => String(f).toLowerCase());
  const kind = (line) => {
    const bare = line.replace(/[*_`>]/g, "").trim(), m = bare.match(/^[^:：]{1,20}[:：]\s*(.*)$/u), rest = m ? m[1] : "";
    if (subject && [bare, rest].some((x) => words(x).join(" ") === subject)) return "subject";
    if (words(rest).length && words(rest).every((w) => who.has(w))) return "who";
    const left = files.reduce((t, f) => t.split(f).join(" "), (m ? rest : bare).toLowerCase());
    if (files.some((f) => bare.toLowerCase().includes(f)) && words(left).length <= 1) return "files";
    return m && !rest ? "label" : null;
  };
  const lines = String(reply || "").split("\n"), kinds = lines.map(kind), gone = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (!kinds[i]) continue;
    let end = i;
    while (kinds[end + 1]) end++;
    let from = i;
    while (from < end && kinds[from] === "label" && kinds[from + 1] !== "files") from++;
    if (kinds.slice(from, end + 1).includes("who")) {
      for (let k = from; k <= end; k++) gone.add(k);
      // "Here it is:" now ends its sentence.
      let above = from - 1;
      while (above >= 0 && !lines[above].trim()) above--;
      if (above >= 0) lines[above] = lines[above].replace(/\s*[:：]\s*$/, ".");
    }
    i = end;
  }
  if (!gone.size) return reply;
  console.log("[draft-review] left out the draft's own lines repeated in the reply");
  return lines.filter((_, i) => !gone.has(i)).join("\n").replace(/\n{3,}/g, "\n\n")
    .split(/\s*\[\[next\]\]\s*/).map((x) => x.trim()).filter(Boolean).join("\n\n[[next]]\n\n");
}
const withCardNote = (result) => ({ ...result, note: [result?.note, CARD_FOLLOWS].filter(Boolean).join(" ") });

// The card on Telegram: its link gives way to two buttons, Review (the page,
// opened inside Telegram by lib/telegram-in-app.js) and Send. { id, text,
// buttons } for a card, null for any other message.
const ASK_LINK = /\n*Review it here, or say send:\n(https:\/\/\S+\/draft\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))\s*$/i;
function telegramCard(text) {
  const m = typeof text === "string" ? text.match(ASK_LINK) : null;
  if (!m) return null;
  return { id: m[2].toLowerCase(), text: text.slice(0, m.index).trim() || "Your draft.", buttons: [[{ text: "Review", web_app: { url: m[1] } }, { text: "Send", callback_data: `draft-send:${m[2].toLowerCase()}` }]] };
}

// A review link only this file makes. One in the LLM's own words is made up,
// copied from a card kept earlier in the conversation: a reply wrote
// "[Review it here](/draft/...), or say send. I don't have a draft page link
// in the result this time", with the real card after it, and a copied link
// to an older draft opens that draft with Send on it. The part carrying one
// goes: a message of its own after the first, or its paragraph in the first.
// Never the whole reply: then only its lines go.
const MADE_UP = /review it here\s*(?:\]\(|,\s*or say send)|react 👍 to send|\/draft\/(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\.{3}|…)/i;
function withoutMadeUpLinks(reply) {
  const text = String(reply || "");
  const parts = text.split(/\s*\[\[next\]\]\s*/);
  if (!parts.some((p) => MADE_UP.test(p))) return text;
  console.log("[draft-review] left out a review link the reply made up");
  const kept = parts.map((p, i) => (!MADE_UP.test(p) ? p : i > 0 ? "" : p.split(/\n\s*\n/).filter((q) => !MADE_UP.test(q)).join("\n\n")))
    .map((p) => p.trim()).filter(Boolean);
  if (kept.length) return kept.join("\n\n[[next]]\n\n");
  return text.split("\n").filter((l) => !MADE_UP.test(l)).join("\n").trim() || text;
}

// The reply with its draft after it, as a message of its own: who it goes
// to, with the review link. With no link to give, the draft is shown whole
// as before (lib/draft-shown.js). made: { tool, draftId, account, holds }.
// The draft a turn made, read back from the mailbox as soon as it is made,
// beside the reply still being written: read only once the reply was, it held
// the finished reply back about 6 s, and up to 26 s, on every turn that made
// or changed a draft. withReview takes it when it is still the turn's draft.
function readEarly(made) {
  const kind = kindOf(made && made.tool);
  if (!SEND[kind] || !made.draftId) return null;
  const read = live(kind, made.account, String(made.draftId));
  read.catch(() => {}); // a read that fails is said by share, if it is used
  return { made, read };
}

async function withReview(reply, made, { userId, platform, chatId, conversation, userMessage, early = null }) {
  reply = withoutMadeUpLinks(reply);
  // None made this turn: one still waiting, if the reply speaks of it.
  if (!made && conversation) {
    const lastAssistant = require("./asked-for-change").lastAssistantBefore(conversation, userMessage);
    return shownAgain(reply, { userId, platform, chatId, store: ctx.activeUserStore, lastAssistant }).catch(() => reply);
  }
  if (!made) return reply;
  const read = early && early.made === made ? early.read : null;
  const shared = await share(userId, { kind: kindOf(made.tool), account: made.account, draftId: made.draftId, platform, chatId, read }).catch((e) => {
    console.error("[draft-review] no link:", e.message);
    return null;
  });
  if (!shared) return require("./draft-shown").withDraft(reply, made.holds);
  reply = withoutCardLines(withoutWording(reply, require("./draft-words").split(shared.draft.body).own), shared.draft);
  return [String(reply || "").trim(), block(platform, shared.url, shared.draft)].filter(Boolean).join("\n\n[[next]]\n\n");
}

// A draft still waiting in this chat, told about again. The card follows
// the turn that made or changed a draft; a later reply that says the draft
// is still waiting for their send ("the email to Robin is still a draft, say
// send and it goes") came with no card and no link, and the person had to
// find it in Gmail to read it. So when a turn made none, the newest draft
// shared in this chat that is still unsent is looked at, and if the reply
// tells them a draft is waiting, its card comes again with a fresh link. The
// check, on the LLM: 24 of 24 right over four waiting replies and four that
// were not (one sent, a different matter, an older send, an offer to write
// one), three runs each, mostly in 1 to 2 s; then 45 of 45 with replies in
// Spanish, French and Japanese added. No word list stands in front of it, as
// one in English kept every other language's reply from its card: the only
// gate is a draft waiting in this chat, so the check costs a reply 1 to 2 s
// only while one does.
const TELLS = "You check one thing. Below is a reply a personal assistant is about to send. Does it tell the person that an email draft is waiting for them: to read, check, approve or send? A reply that only says an email was sent, or offers to write one, is no. Reply with only yes or no.";
async function waitingDraft(userId, chatId) {
  if (!userId || chatId == null) return null;
  const { data, error } = await supabase.from("draft_reviews").select("id, kind, account, draft_id, created_at, sent_at")
    .eq("user_id", userId).eq("chat_id", String(chatId)).order("created_at", { ascending: false }).limit(1);
  if (error || !data?.[0]) return null;
  const r = data[0];
  if (r.sent_at || lapsed(r)) return null;
  return r;
}
async function shownAgain(reply, { userId, platform, chatId, store, lastAssistant }) {
  const text = String(reply || "");
  if (!text.trim()) return reply;
  // Its card is just above, in the message before.
  if (CARD.test(String(lastAssistant || ""))) return reply;
  const r = await waitingDraft(userId, chatId).catch(() => null);
  if (!r) return reply;
  // The reply is asked about (1 to 2 s) while the draft is read (about 6 s),
  // which the card needs on a yes: one after the other, they held a reply
  // back up to 26 s. Reading changes nothing, so a no costs only the read.
  const made = { tool: r.kind === "gmail" ? "gmail_draft" : r.kind === "outlook" ? "outlook_draft" : "create_mail_draft", draftId: r.draft_id, account: r.account };
  const early = readEarly(made);
  let tells = null;
  try {
    const { client, model } = require("./llm").getInternalClient(userId, store);
    const res = await require("./task-model").modelCall(client, { model, max_tokens: 5, effort: "fast", system: TELLS,
      messages: [{ role: "user", content: text.slice(0, 4000) }] }, { purpose: "draft-shown-again", timeoutMs: 10000 });
    const out = (res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join(" ").trim().toLowerCase();
    tells = /^yes\b/.test(out);
  } catch (_) { /* no card is the old behaviour */ }
  if (!tells) return reply;
  console.log("[draft-review] the reply speaks of a draft still waiting: its card comes again");
  return withReview(reply, made, { userId, platform, chatId, early });
}

// A mail draft the person said yes to as it stands: their plain yes came
// right after a message that linked its review page and named everyone it
// goes to and every file, and the draft is what that link was shared for.
async function approvedByLink(userId, messages, draft) {
  const parts = require("./send-preview").approvedDraft(messages);
  if (!parts || !draft || !draft.draft_id || !Array.isArray(draft.files)) return false;
  const said = parts.join("\n");
  const ids = [...new Set([...said.matchAll(LINKED)].map((m) => m[1].toLowerCase()))];
  if (!ids.length) return false;
  const shown = squash(said);
  const addresses = (`${draft.to || ""},${draft.cc || ""}`.match(/[^\s<>,"';]+@[^\s<>,"';]+/g) || []).map(squash);
  if (!addresses.length || !addresses.every((a) => shown.includes(a))) return false;
  if (!draft.files.every((f) => shown.includes(squash(f)))) return false;
  const { data, error } = await supabase.from("draft_reviews").select("id, draft_id, seen, created_at, sent_at").eq("user_id", userId).in("id", ids);
  if (error) { console.error("[draft-review] could not read links:", error.message); return false; }
  const now = fingerprint(draft);
  return (data || []).some((r) => !r.sent_at && Date.now() - new Date(r.created_at) < DAY && String(r.draft_id) === String(draft.draft_id) && r.seen === now);
}

// --- The page's side, for the webapp (webapp/draft-page.js) -----------------

async function row(userId, id) {
  if (!ID.test(String(id))) return null;
  const { data, error } = await supabase.from("draft_reviews").select("id, kind, account, draft_id, seen, platform, chat_id, created_at, sent_at")
    .eq("user_id", userId).eq("id", String(id).toLowerCase()).limit(1);
  if (error) throw new Error(error.message);
  return data?.[0] || null;
}
const lapsed = (r) => !r.sent_at && Date.now() - new Date(r.created_at) > DAY;

// Run with this person's store active, as the mail helpers expect.
function asUser(userId, work) {
  return ctx.runWithInheritedContext(async () => {
    ctx.activeUserStore = await require("../user-store").UserStore.load(userId);
    ctx.activeUserId = userId;
    return work();
  });
}

// Where to open the draft in the mailbox's own app: Gmail's drafts, in the
// account it is in. Outlook and IMAP give no address for one draft.
function openIn(kind, account, draft) {
  if (kind !== "gmail") return null;
  const from = String(draft.from || "").match(/[^\s<>,"']+@[^\s<>,"']+/);
  const who = /@/.test(String(account || "")) ? account : from ? from[0] : null;
  return `https://mail.google.com/mail/${who ? `?authuser=${encodeURIComponent(who)}` : ""}#drafts`;
}

const view = (r, draft) => ({
  kind: r.kind,
  draft: { from: draft.from || (/@/.test(String(r.account || "")) ? r.account : ""), to: nobody(draft.to) ? "" : draft.to, cc: nobody(draft.cc) ? "" : draft.cc,
    subject: draft.subject || "", body: draft.body || "", files: Array.isArray(draft.files) ? draft.files : [] },
  seen: fingerprint(draft),
  open: openIn(r.kind, r.account, draft),
});

// Read now: gone from the mailbox, or Gmail or Outlook not answering.
async function readNow(r) {
  try { return { draft: await live(r.kind, r.account, r.draft_id) }; }
  catch (e) {
    console.log(`[draft-review] could not read a draft: ${e.message}`);
    return /no longer|not found|already been sent|404|410/i.test(e.message) ? { state: "missing", kind: r.kind } : { state: "unreachable", kind: r.kind };
  }
}

// What the page shows: { state: "ready", draft, seen, open } or "sent",
// "missing", "unreachable", "gone".
async function look(userId, id) {
  const r = await row(userId, id);
  if (!r || lapsed(r)) return { state: "gone", kind: r?.kind || null };
  if (r.sent_at) return { state: "sent", kind: r.kind, at: r.sent_at };
  return asUser(userId, async () => {
    const now = await readNow(r);
    return now.draft ? { state: "ready", ...view(r, now.draft) } : now;
  });
}

// Everyone it goes to, by name where the address has one.
function people(list) {
  return String(list || "").split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((p) => p.trim()).filter((p) => p && !/^nobody$/i.test(p))
    .map((p) => { const m = p.match(/^"?([^"<]*?)"?\s*<([^>]+)>$/); return m ? m[1].trim() || m[2].trim() : p; });
}
function names(draft) {
  const who = [...people(draft.to), ...people(draft.cc)];
  return who.length <= 2 ? who.join(" and ") : `${who.slice(0, -1).join(", ")} and ${who[who.length - 1]}`;
}
function sentLine(draft) {
  const subject = String(draft.subject || "").trim();
  return `Sent${subject ? ` "${subject}"` : " your email"} to ${names(draft) || "everyone on it"}.`;
}

// The chat it was shared in hears that it went, and the conversation keeps
// it, so "did that go?" has an answer. Under the person's lock, so a reply
// being written at the same moment is not overwritten.
async function tellChat(userId, r, draft) {
  const text = sentLine(draft);
  await require("./user-mutex").acquireUserMutex(userId, async () => {
    const current = await require("../user-store").UserStore.load(userId);
    current.conversations.push({ role: "assistant", content: text });
    current.markDirty("conversations");
    await current.save();
  });
  if (r.platform && r.chat_id) await require("./messaging").sendToPlatform(r.platform, r.chat_id, text);
}

// Links being sent now: claimed, but not gone until the mailbox takes it. A
// card asking meanwhile is not told it went, as it may yet be refused.
const GOING = new Set();

// Send on the page. seen: the fingerprint of the draft the page showed; a
// draft changed since then is shown again, not sent. Sent as a yes in the
// chat sends it (the same tool), once, however often Send is pressed.
async function send(userId, id, seen) {
  const r = await row(userId, id);
  if (!r || lapsed(r)) return { state: "gone", kind: r?.kind || null };
  if (r.sent_at) return { state: "sent", kind: r.kind, at: r.sent_at };
  return asUser(userId, async () => {
    const now = await readNow(r);
    if (!now.draft) return now;
    const shown = view(r, now.draft);
    if (shown.seen !== String(seen || "")) return { state: "changed", ...shown };
    // Claimed first: a second press, or a second tab, finds it sent.
    const at = new Date().toISOString();
    const { data: claimed, error } = await supabase.from("draft_reviews").update({ sent_at: at })
      .eq("user_id", userId).eq("id", r.id).is("sent_at", null).select("id");
    if (error) throw new Error(error.message);
    if (!claimed || !claimed.length) return { state: "sent", kind: r.kind, at };
    GOING.add(r.id);
    const a = ownAccount(r.account);
    let result;
    try { result = await require("./tools/handlers").handleInternalTool(SEND[r.kind], { draft_id: now.draft.draft_id || r.draft_id, ...(a ? { account: a } : {}), _userId: userId }); }
    catch (e) { result = { error: e.message }; }
    if (!result || result.error || result.success !== true) {
      const { error: undoError } = await supabase.from("draft_reviews").update({ sent_at: null }).eq("user_id", userId).eq("id", r.id);
      if (undoError) console.error("[draft-review] could not reopen a link:", undoError.message);
      GOING.delete(r.id);
      console.error(`[draft-review] not sent: ${result?.error || "no answer"}`);
      return { state: "failed", ...shown };
    }
    GOING.delete(r.id);
    console.log(`[draft-review] sent a ${r.kind} draft from its review page`);
    tellChat(userId, r, now.draft).catch((e) => console.error("[draft-review] chat not told:", e.message));
    return { state: "sent", kind: r.kind, at, to: names(now.draft) };
  });
}

// --- Edit on the page, and open its files ------------------------------------

// Save on the page: the subject and the draft's own wording as the person
// left them, written into the draft in its mailbox (handlers personEditsDraft),
// its files, pictures, people and the earlier email under it kept. seen: the
// fingerprint of the draft the page showed. A draft changed in the mailbox
// while they edited is not overwritten unseen: the page opens again on what
// they typed, saying so ("edit-changed"), and a second Save is a save over
// it. What they typed comes back with any save that did not go through.
const MOST_WORDING = 60000;
async function save(userId, id, seen, edit) {
  const r = await row(userId, id);
  if (!r || lapsed(r)) return { state: "gone", kind: r?.kind || null };
  if (r.sent_at) return { state: "sent", kind: r.kind, at: r.sent_at };
  const typed = { subject: String(edit?.subject ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim().slice(0, 500), body: String(edit?.body ?? "").replace(/\r\n/g, "\n").slice(0, MOST_WORDING) };
  return asUser(userId, async () => {
    const now = await readNow(r);
    if (!now.draft) return now;
    const shown = view(r, now.draft);
    if (shown.seen !== String(seen || "")) return { state: "edit-changed", ...shown, typed };
    const words = require("./draft-words");
    const change = {};
    if (typed.subject && typed.subject !== String(now.draft.subject || "").trim()) change.subject = typed.subject;
    if (typed.body.trim() !== words.split(now.draft.body).own) change.body = words.withOwn(now.draft.body, typed.body);
    if (!Object.keys(change).length) return { state: "ready", ...shown };
    const was = String(now.draft.draft_id || r.draft_id);
    const a = ownAccount(r.account);
    let result;
    try { result = await require("./tools/handlers").personEditsDraft(SEND[r.kind], { draft_id: was, ...(a ? { account: a } : {}) }, change); }
    catch (e) { result = { error: e.message }; }
    if (!result || result.error || result.success !== true) {
      console.error(`[draft-review] not saved: ${result?.error || "no answer"}`);
      return { state: "save-failed", ...shown, typed };
    }
    // An IMAP draft is saved again under a new number: its links follow it.
    const draftId = String(result.draft_id || was);
    if (draftId !== String(r.draft_id)) {
      const { error } = await supabase.from("draft_reviews").update({ draft_id: draftId }).eq("user_id", userId).eq("draft_id", String(r.draft_id));
      if (error) console.error("[draft-review] could not follow a saved draft:", error.message);
    }
    const after = await readNow({ ...r, draft_id: draftId });
    if (!after.draft) return after;
    console.log(`[draft-review] saved the person's change to a ${r.kind} draft from its review page`);
    noteEdit(userId, { ...r, draft_id: draftId }, after.draft).catch((e) => console.error("[draft-review] conversation not told of an edit:", e.message));
    return { state: "saved", ...view({ ...r, draft_id: draftId }, after.draft) };
  });
}

// The draft's cards, showing it as they saved it: in the conversation, where
// the web chat reads them, and in a project's that holds the same message;
// then in Telegram and WhatsApp, where the message itself changes. A card that
// shows it is what Send and "send" send. One that can't be changed (WhatsApp
// takes a change for 15 minutes) goes on holding what it showed, so Send on it
// says the draft changed. Gives back whether a card was found.
const WHATSAPP_CHANGES_MS = 14 * 60000;
async function redraw(userId, draftId, draft, conversation) {
  const { data: links, error } = await supabase.from("draft_reviews").select("id, platform, message_id, telegram_message, created_at, sent_at")
    .eq("user_id", userId).eq("draft_id", String(draftId));
  if (error) { console.error("[draft-review] could not find an edited draft's cards:", error.message); return false; }
  let found = false;
  for (const r of links || []) {
    const mine = (m) => m && m.role === "assistant" && typeof m.content === "string" && m.content.includes(`/draft/${r.id}`);
    const was = conversation.messages.filter(mine)[0];
    const now = was ? withCard(was.content, r.id, draft) : null;
    if (!now || !require("./follow-on").parts(now).some((p) => p.includes(`/draft/${r.id}`) && p.includes(shownDraft(draft)))) continue;
    if (!(await redrawInApps(r, now, draft))) continue;
    for (const m of conversation.messages) if (mine(m)) m.content = withCard(m.content, r.id, draft);
    await redrawInProjects(userId, conversation.id, r, mine, draft);
    const { error: seenError } = await supabase.from("draft_reviews").update({ seen: fingerprint(draft) }).eq("user_id", userId).eq("id", r.id);
    if (seenError) console.error("[draft-review] a card's own Send still holds the older wording:", seenError.message);
    found = true;
  }
  return found;
}
async function redrawInApps(r, text, draft) {
  if (!r.telegram_message && !r.message_id) return r.platform === "web";
  if (r.sent_at) return false; // Its buttons are gone, and changing it would bring them back.
  if (r.message_id && Date.now() - new Date(r.created_at) > WHATSAPP_CHANGES_MS) return false;
  const card = require("./follow-on").parts(text).find((p) => p.includes(`/draft/${r.id}`));
  notePreview(r.id, draft);
  try {
    if (r.message_id) await require("./platforms/whatsapp-linked").editLinkedMessage(r.message_id, card);
    if (r.telegram_message) {
      const [chat_id, message_id] = r.telegram_message.split(":");
      await ctx.bot.editMessageText(card, { chat_id, message_id: Number(message_id) });
    }
    return true;
  } catch (e) {
    if (/message is not modified/i.test(e.message || "")) return true;
    console.error("[draft-review] a card could not be changed:", e.message);
    return false;
  }
}
async function redrawInProjects(userId, openId, r, mine, draft) {
  const { data, error } = await supabase.from("conversation_threads").select("id, messages").eq("user_id", userId).gt("updated_at", r.created_at);
  if (error) return console.error("[draft-review] could not read the projects' conversations:", error.message);
  for (const t of data || []) {
    if (t.id === openId || !Array.isArray(t.messages) || !t.messages.some(mine)) continue;
    const messages = t.messages.map((m) => (mine(m) ? { ...m, content: withCard(m.content, r.id, draft) } : m));
    const { error: writeError } = await supabase.from("conversation_threads").update({ messages }).eq("id", t.id).eq("user_id", userId);
    if (writeError) console.error("[draft-review] a project's card was not changed:", writeError.message);
  }
}

// The conversation keeps that they changed it, so a later turn works from
// the person's wording rather than its own older one: on its card, or in the
// note when no card shows it. Not said in the chat: the person made the change
// themselves and the page has told them it saved. Beside a card that shows it,
// the note is in brackets, which the web chat keeps to itself (shownInThread).
const NOTED_WORDS = 3000;
const MAILBOX = { gmail: "Gmail", outlook: "Outlook", imap: "the mailbox" };
async function noteEdit(userId, r, draft) {
  const subject = String(draft.subject || "").trim();
  const own = require("./draft-words").split(draft.body).own;
  const changed = `You changed the draft${subject ? ` "${subject}"` : ""} on its review page, and it's saved in ${MAILBOX[r.kind] || "your drafts"}, not sent.`;
  await require("./user-mutex").acquireUserMutex(userId, async () => {
    const current = await require("../user-store").UserStore.load(userId);
    const onCard = await redraw(userId, r.draft_id, draft, { id: current.activeThreadId, messages: current.conversations }) && shownWording(draft);
    current.conversations.push({ role: "assistant", content: onCard ? `[${changed.replace(/[[\]]/g, "")} Its card shows how it reads now.]`
      : `${changed} It now reads:\n\n${quoted(own.length > NOTED_WORDS ? `${own.slice(0, NOTED_WORDS)} [...]` : own || "(no wording)")}` });
    current.markDirty("conversations");
    await current.save();
  });
  // An open web chat reads the conversation again, and its card with it.
  require("./web-chat-ws").sendToUser(userId, { type: "draft_changed" });
}

// The nth of a draft's files, as its page listed them, read from the mailbox
// now, for the page's own signed-in person only: { buffer, filename,
// mimeType }. A link gone, sent, or a file no longer there is a 404.
function missingFile(message) { return Object.assign(new Error(message), { status: 404 }); }
async function file(userId, id, n, name) {
  if (!Number.isInteger(n) || n < 0 || !name) throw missingFile("That file link isn't valid.");
  const r = await row(userId, id);
  if (!r || lapsed(r)) throw missingFile("This link has expired.");
  if (r.sent_at) throw missingFile("This draft has been sent.");
  const a = ownAccount(r.account);
  const got = await asUser(userId, () => require("./tools/handlers").draftFile(SEND[r.kind], { draft_id: r.draft_id, ...(a ? { account: a } : {}) }, n, name));
  if (!got) throw missingFile("That file isn't on the draft any more. Reload the page.");
  return got;
}

// --- Send from the chat itself: Send beside the card, or 👍 on it ------------

// The draft as its card showed it, once: changed since, it is not sent.
// fresh: it went just now, rather than before.
async function sendAsShown(userId, id) {
  const r = await row(userId, id);
  if (!r || lapsed(r)) return { state: "gone", fresh: false };
  const out = await send(userId, id, r.seen);
  return { state: out.state, fresh: out.state === "sent" && out.to !== undefined };
}

// Whether a card can still send, from the link's record alone (the mailbox is
// not read): "open", "sent" or "gone".
async function stateOf(userId, id) {
  const r = await row(userId, id);
  return { state: !r || lapsed(r) ? "gone" : r.sent_at && !GOING.has(r.id) ? "sent" : "open" };
}

// What the chat says when Send on a card did not send it just now. A sent
// one says so itself (tellChat).
const NOT_SENT = {
  sent: "That one has already gone.",
  changed: "That draft changed after this card, so I held it. Have a look at it first.",
  missing: "That draft isn't in your drafts any more, so nothing went.",
  unreachable: "I couldn't reach your mailbox just now, so nothing went. Try again in a minute.",
  failed: "That didn't go through. Try again in a minute.",
  gone: "That card has run out, so nothing went. Ask me to send the draft if you still want it to go.",
};
const notSent = (state) => NOT_SENT[state] || NOT_SENT.failed;

// The WhatsApp message a card went as, so a 👍 on it finds its draft.
const CARD = /\/draft\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
async function noteMessage(userId, text, messageId) {
  const id = (String(text || "").match(CARD) || [])[1];
  if (!id || !userId || !messageId) return;
  const { error } = await supabase.from("draft_reviews").update({ message_id: String(messageId) }).eq("user_id", userId).eq("id", id.toLowerCase());
  if (error) console.error("[draft-review] could not note a card's message:", error.message);
}
// The Telegram message it went as, kept apart: one link can go to both apps.
async function noteTelegram(id, chatId, messageId) {
  if (!ID.test(String(id)) || !chatId || !messageId) return;
  const { error } = await supabase.from("draft_reviews").update({ telegram_message: `${chatId}:${messageId}` }).eq("id", String(id).toLowerCase());
  if (error) console.error("[draft-review] could not note a card's Telegram message:", error.message);
}
async function byMessage(userId, messageId) {
  if (!userId || !messageId) return null;
  const { data, error } = await supabase.from("draft_reviews").select("id").eq("user_id", userId).eq("message_id", String(messageId)).limit(1);
  if (error) { console.error("[draft-review] could not find a card's draft:", error.message); return null; }
  return data?.[0]?.id || null;
}

// A draft sent any way, its page and "send" in the chat included: its links
// say it went, rather than that it is no longer in the mailbox, and so do its
// cards. The web chat's ask for themselves (webapp/views/index.html draftsNow).
const SENDS = new Set(Object.values(SEND));
async function markSent(userId, draftId) {
  if (!userId || !draftId) return;
  const { error } = await supabase.from("draft_reviews").update({ sent_at: new Date().toISOString() })
    .eq("user_id", userId).eq("draft_id", String(draftId)).is("sent_at", null);
  if (error) console.error("[draft-review] could not mark a link sent:", error.message);
  await settleCards(userId, draftId);
}
// On Telegram a sent draft's card loses its buttons; on WhatsApp it gets a tick.
async function settleCards(userId, draftId) {
  const { data, error } = await supabase.from("draft_reviews").select("message_id, telegram_message").eq("user_id", userId).eq("draft_id", String(draftId));
  if (error) return console.error("[draft-review] could not find a sent draft's cards:", error.message);
  for (const r of data || []) {
    if (r.message_id) await require("./platforms/whatsapp-linked").tickCard(r.message_id);
    if (r.telegram_message && ctx.bot) {
      const [chat_id, message_id] = r.telegram_message.split(":");
      await takeButtons({ chat_id, message_id: Number(message_id) });
    }
  }
}
// left: the buttons that still apply. Buttons already gone are no failure.
async function takeButtons(where, left = []) {
  await ctx.bot.editMessageReplyMarkup({ inline_keyboard: left.length ? [left] : [] }, where)
    .catch((e) => { if (!/message is not modified/i.test(e.message || "")) console.error("[telegram] card buttons not changed:", e.message); });
}

// GET /internal/draft-review and POST /internal/draft-review/send on the
// bot, for the webapp, as the person the token names.
function register(app) {
  const { verifyToken } = require("./web-chat-ws");
  const guard = (handler) => async (req, res) => {
    const userId = verifyToken(req.get("x-closedhand-token"));
    if (!userId) return res.status(401).json({ error: "Not allowed" });
    try { res.json(await handler(userId, req)); }
    catch (e) {
      console.error("[draft-review]", e.message);
      res.status(500).json({ error: "Could not open that draft. Try again." });
    }
  };
  app.get("/internal/draft-review", guard((userId, req) => look(userId, String(req.query.id || ""))));
  app.post("/internal/draft-review/send", guard((userId, req) => send(userId, String(req.body?.id || ""), String(req.body?.seen || ""))));
  app.post("/internal/draft-review/save", guard((userId, req) => save(userId, String(req.body?.id || ""), String(req.body?.seen || ""), { subject: req.body?.subject, body: req.body?.body })));
  app.get("/internal/draft-review/file", async (req, res) => {
    const userId = verifyToken(req.get("x-closedhand-token"));
    if (!userId) return res.status(401).json({ error: "Not allowed" });
    try {
      const f = await file(userId, String(req.query.id || ""), Number(req.query.n), String(req.query.name || ""));
      res.set({ "Content-Type": f.mimeType, "X-File-Name": encodeURIComponent(f.filename) });
      res.send(f.buffer);
    } catch (e) {
      if (!e.status) console.error("[draft-review] file:", e.message);
      res.status(e.status || 500).json({ error: e.status ? e.message : "Could not open that file. Try again." });
    }
  });
  app.get("/internal/draft-review/state", guard((userId, req) => stateOf(userId, String(req.query.id || ""))));
  app.post("/internal/draft-review/send-shown", guard((userId, req) => sendAsShown(userId, String(req.body?.id || ""))));
}

module.exports = { withCard, withoutCardLines, readEarly, shownAgain, waitingDraft, TELLS, kindOf, fingerprint, share, previewOf, block, shownWording, withoutWording, SHOWN_WORDS, CARD_FOLLOWS, withCardNote, telegramCard, sendAsShown, stateOf, notSent, noteMessage, noteTelegram, takeButtons, byMessage, withReview, withoutMadeUpLinks, approvedByLink, look, send, save, file, markSent, sentLine, names, register, SEND, SENDS };

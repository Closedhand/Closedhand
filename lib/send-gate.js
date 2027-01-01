// lib/send-gate.js: what counts as sending something to other people, so the
// chat, background tasks and schedules all wait for the person's yes on the
// same things while "Ask before sending messages to other people" is ticked. Each used to keep
// its own list: schedules asked about no send at all, background tasks not
// about a connected server's, and none about a Send button pressed in a
// browser.
const { isMailSendUrl, isDraftWrite } = require("./mail-send-url");

// Closedhand's own tools that send mail, for every mail service: a draft as
// it stands, or a new message or reply.
const DRAFT_SEND_TOOLS = new Set(["gmail_send_draft", "outlook_send_draft", "send_mail_draft"]);
const MAIL_SEND_TOOLS = new Set(["gmail_send", "gmail_reply", "outlook_send", "outlook_reply", "send_mail", "reply_to_mail", ...DRAFT_SEND_TOOLS]);

// Outlook emails an invitation to each attendee of an event it creates, so an
// event with attendees is a send too. (Google adds attendees without emailing
// them, as Closedhand calls it.)
const invites = (toolName, input) => toolName === "outlook_cal_create_event" && !!String(input?.attendees || "").trim();

// Every tool that sends a message to other people: mail, and a WhatsApp
// message in one of the person's chats (lib/whatsapp-send.js).
const SEND_TOOLS = new Set([...MAIL_SEND_TOOLS, "whatsapp_send"]);

// Whether this call sends something to other people, whichever tool it is.
const sendsToOthers = (toolName, input) => SEND_TOOLS.has(toolName) || invites(toolName, input);

// Pressing Send: in webmail, a chat site or a mail app on the Mac. Read from
// what the press names (its selector, text or title, or the label the page
// outline gave the element), so a click at bare screen coordinates cannot be
// read. Ctrl or Cmd with Enter sends in Gmail, Outlook and most chat sites,
// and Cmd+Shift+D in Apple Mail.
const SEND_LABEL = /(^|[^a-z])send($|[^a-z])/i;
const PRESSES = /\.(click|submit|requestSubmit)\s*\(/;
const text = (v) => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));
// A script that listens to what a page asks its server names the browser's own
// XMLHttpRequest.prototype.send, which is code and no button: pressing "Find a
// table" was refused as a Send for it (2026-12-21).
const scriptOf = (v) => text(v).replace(/\bXMLHttpRequest\.prototype\.(send|open)\b/g, " ");
function sendKeys(...given) {
  const k = new Set(given.map(text).join("+").toLowerCase().split(/[\s,+"[\]]+/).filter(Boolean));
  const has = (...names) => names.some((n) => k.has(n));
  if (has("ctrl", "control", "cmd", "command", "meta") && has("enter", "return")) return true;
  // Outlook on a PC sends with Alt and S.
  if (require("./pc-words").onPc() && has("alt") && has("s")) return true;
  return has("cmd", "command", "meta") && has("shift") && has("d");
}

// Enter in a box where you write to people sends what it holds: a chat
// site's "Message..." box, a reply or a comment. An Instagram DM went out with
// no yes (2026-12-08): typed into its Message box with Enter, nothing named
// Send. A search box's Enter only searches.
// A box the page gives no name, which the outline calls by its kind alone
// ("textbox"), says nothing of what Enter there does, so Enter there is asked
// about as a send. Read only by its name, an Instagram DM went out with no yes
// again (2026-12-10), typed and Entered into its message box: a box named
// only "textbox" passed as a box that was not one to write to people in.
const WRITES_TO_PEOPLE = /(^|[^a-z])(message|messages|reply|comment|chat|dm|write to|type a)($|[^a-z])/i;
const writesToPeople = (named) => (WRITES_TO_PEOPLE.test(named) || /^textbox$/i.test(String(named).trim())) && !/search|find|filter/i.test(named);
const ENTER = (key) => /^(enter|return)$/i.test(String(key || "").trim());

// Where a tool call presses Send: "sandbox", "mac" or null. label(ref) turns
// a numbered element from the sandbox browser's outline into its label, and
// focus is what an earlier call last typed into or clicked
// (focusAfter): a bare Enter lands there.
const { targetLabel, numberedIn } = require("./browse-engine");
const stepsOf = (input) => (input.action === "batch" && Array.isArray(input.steps) ? input.steps : [input]);
const stepName = (st, label) => `${text(st.selector)} ${targetLabel(st, label)}`.trim();
function browserSend(toolName, input, label = () => "", focus = { name: "" }) {
  if (!input || typeof input !== "object") return null;
  if (toolName === "sandbox_browse") {
    let box = focus.name;
    for (const st of stepsOf(input)) {
      if (!st || typeof st !== "object") continue;
      const named = stepName(st, label);
      // Ticking "Send me offers" sends nothing.
      const ticks = !st.selector && /^(checkbox|radio|switch)\b/.test(targetLabel(st, label));
      if (st.action === "click" && !ticks && SEND_LABEL.test(`${named} ${text(st.text)}`)) return "sandbox";
      if (st.action === "fill" && st.submit && (SEND_LABEL.test(named) || writesToPeople(named))) return "sandbox";
      if (st.action === "press" && sendKeys(st.key)) return "sandbox";
      if (st.action === "press" && ENTER(st.key) && writesToPeople(st.selector || st.ref != null ? named : box)) return "sandbox";
      if (st.action === "fill" || st.action === "click") box = named;
      if (st.action === "eval_js" && PRESSES.test(text(st.script)) && SEND_LABEL.test(`${scriptOf(st.script)} ${numberedIn(st.script, label)}`)) return "sandbox";
    }
    return null;
  }
  if (toolName === "sandbox_exec") {
    const code = text(input.code);
    const drivesBrowser = /connect_over_cdp|browser_helper|playwright|puppeteer|selenium|CDP_URL|localhost:9222/i.test(code);
    const enterInBox = /\.press\s*\([^)]*["'](Enter|Return)["']/.test(code) && writesToPeople(code);
    return drivesBrowser && (((PRESSES.test(code) || /\.press\s*\(/.test(code)) && SEND_LABEL.test(code)) || enterInBox) ? "sandbox" : null;
  }
  if (toolName === "bridge_browser_click") return SEND_LABEL.test(`${text(input.selector)} ${text(input.text)}`) ? "mac" : null;
  if (toolName === "bridge_browser_execute_js") return PRESSES.test(text(input.javascript)) && SEND_LABEL.test(text(input.javascript)) ? "mac" : null;
  if (toolName === "bridge_ax_click") return SEND_LABEL.test(`${text(input.title)} ${text(input.description)} ${text(input.name)}`) ? "mac" : null;
  if (toolName === "bridge_input_key_press" || toolName === "bridge_input_key_combo") return sendKeys(input.combo, input.modifiers, input.key) ? "mac" : null;
  return null;
}

// Enter pressed in a sandbox box that nothing names: neither a number from
// the outline nor a selector that says what the box is. Whether it writes to
// people can't be read, so the step is refused until it names the box by its
// number; then browserSend can tell a message from a search. An Instagram DM
// went out with no yes, typed by a bare selector with Enter (2026-12-10).
// Null when the call is fine, or the refusal to give.
const NAMES_BOX = /\[\s*(aria-label|placeholder|name|title|type|id|data-testid)\s*[~|^$*]?=|#[a-z][\w-]*|:has-text|:text|text=|searchbox/i;
const boxKnown = (st, label) => !!targetLabel(st, label) || NAMES_BOX.test(text(st.selector));
function unnamedEnter(toolName, input, label = () => "", focus = { name: "", known: true }) {
  if (toolName !== "sandbox_browse" || !input || typeof input !== "object") return null;
  let known = focus.known;
  for (const st of stepsOf(input)) {
    if (!st || typeof st !== "object") continue;
    const targeted = !!st.selector || st.ref != null;
    const enters = (st.action === "fill" && st.submit) || (st.action === "press" && ENTER(st.key));
    if (enters && !(targeted ? boxKnown(st, label) : known)) {
      return "Not done: nothing names the box this Enter lands in, so whether it sends to someone can't be told. Give the box's [number] from the newest outline as ref (outline first if needed), then do the step again.";
    }
    if (st.action === "fill" || st.action === "click") known = boxKnown(st, label);
  }
  return null;
}
// What a call leaves focused, for the next call's bare Enter: the last box
// typed into or element clicked, by name, and whether that name says what it
// is. The same focus when the call names none.
function focusAfter(input, label = () => "", focus = { name: "", known: true }) {
  if (!input || typeof input !== "object") return focus;
  let now = focus;
  for (const st of stepsOf(input)) {
    if (st && typeof st === "object" && (st.action === "fill" || st.action === "click")) now = { name: stepName(st, label), known: boxKnown(st, label) };
  }
  return now;
}

// Pressing a button that puts something where other people see it or takes
// something away, read the same way as Send: Post, Publish, Share and Submit
// (asked under the same tick box as Send, as they reach other people), and
// Delete and Remove (always asked, as every delete is). Pay and Buy are the
// money check's (lib/spend-guard.js), which knows the price and the
// person's limits. A bare Confirm is left out: it says nothing of what it
// confirms ("Confirm my choices" on every cookie notice), and what opened
// it (Delete, Send, Pay) was asked about. In a script, el.remove() and
// map.delete() are code, not buttons, and type=submit is how a form is
// built, not what its button says.
const ACTION_LABEL = /(?:^|[^a-z])(post|publish|share|submit|delete|remove)(?![a-z])/i;
const ALWAYS_ASKED = /^(delete|remove)$/i;
function pressedWord(...given) {
  const t = given.map(text).join(" ").replace(/type\s*=\s*\\?["']?submit\\?["']?/gi, " ").replace(/\.(remove|delete)\s*\(/gi, " ");
  const m = ACTION_LABEL.exec(t);
  return m ? m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() : null;
}
// Where a call presses such a button: { where: "sandbox" | "mac", word,
// always } or null. A Send is browserSend's, and is judged there first.
function browserAction(toolName, input, label = () => "") {
  if (!input || typeof input !== "object") return null;
  const press = (where, word) => (word ? { where, word, always: ALWAYS_ASKED.test(word) } : null);
  if (toolName === "sandbox_browse") {
    const steps = input.action === "batch" && Array.isArray(input.steps) ? input.steps : [input];
    for (const st of steps) {
      if (!st || typeof st !== "object") continue;
      const word = st.action === "click" ? pressedWord(st.selector, st.text, targetLabel(st, label))
        : st.action === "fill" && st.submit ? pressedWord(st.selector, targetLabel(st, label))
        : st.action === "eval_js" && PRESSES.test(text(st.script)) ? pressedWord(st.script, numberedIn(st.script, label)) : null;
      if (word) return press("sandbox", word);
    }
    return null;
  }
  if (toolName === "sandbox_exec") {
    const code = text(input.code);
    const drivesBrowser = /connect_over_cdp|browser_helper|playwright|puppeteer|selenium|CDP_URL|localhost:9222/i.test(code);
    return drivesBrowser && (PRESSES.test(code) || /\.press\s*\(/.test(code)) ? press("sandbox", pressedWord(code)) : null;
  }
  if (toolName === "bridge_browser_click") return press("mac", pressedWord(input.selector, input.text));
  if (toolName === "bridge_browser_execute_js") return PRESSES.test(text(input.javascript)) ? press("mac", pressedWord(input.javascript)) : null;
  if (toolName === "bridge_ax_click") return press("mac", pressedWord(input.title, input.description, input.name));
  return null;
}
const shape = (card) => require("./confirm-card").shape(card);
// Where a press or a Send happens, for a card's title and the line under it.
const pressedAt = (where, site) => where === "mac" ? { at: ` on your ${require("./pc-words").theirs("Mac")}`, on: "" } : { at: site ? ` on ${site}` : "", on: "On Closedhand's sandbox computer. " };
function browserActionCard(press, site) {
  const { at, on } = pressedAt(press.where, site);
  const does = press.always ? "It deletes or removes something there." : press.word === "Submit" ? "It sends the form to the site." : "It puts something where other people can see it.";
  return shape({ title: `Press ${press.word}${at}`, lead: on + does, reply: `Reply "yes" to press it, or "no" to leave it.` });
}

// A calendar event moved, renamed or given another place: it can be put back,
// so it asks nothing when it is what the person asked for, or part of it. A
// table moved for them was followed by a card asking whether the calendar
// might be told (2026-12-26). One with other people in it asks, as Outlook and
// iCloud tell them, and so does one whose guests could not be read.
async function quietChange(toolName, input) {
  if (!/^(gcal|outlook_cal|caldav)_update_event$/.test(toolName) || String(input?.attendees || "").trim()) return false;
  const now = await require("./tools/handlers").eventNow(toolName, input).catch(() => null);
  return !!now && now.guests === 0;
}
async function askedQuietly({ userId, store, toolName, input, said = "" }) {
  return !!String(said || "").trim() && await quietChange(toolName, input)
    && await require("./asked-for-change").askedForChange({ userId, store, userMessage: said, toolName, input }) === true;
}

// A change that lasts beyond a run: a routine, or something set to repeat.
// A run nobody is watching asks before making one the person did not ask for,
// so what it read (an email from anyone, a page) can never leave a lasting
// job behind. One they asked for is set up and said, never asked about: "tell
// me whenever a table comes up" went to the background, and came back as a
// card to approve, with a cron line for its timetable and Closedhand's own
// working instructions quoted under it (2026-12-21).
//
// `words` is what it does, said plainly from the instructions themselves
// (lib/plain-change.js); without it the instructions stand in, whole.
function runsWhen(input) {
  const { cronWords } = require("./cron-words");
  const said = text(input.human_schedule) || cronWords(input.cron_expression);
  if (input.event_condition) return `when this comes: ${text(input.event_condition)}`;
  if (said) return said.charAt(0).toLowerCase() + said.slice(1);
  return input.trigger_type === "manual" ? "when you ask" : "";
}
// Switching a routine on or off is one too: a job set to switch one on at 7am
// was refused the tool, looked for another way in for ten minutes, and the
// routine never ran (2026-12-17).
const SWITCHES = { automation_resume: "on", automation_pause: "off" };
function lastingCard(toolName, input = {}, words = null) {
  if (SWITCHES[toolName]) return shape({ title: `Switch ${SWITCHES[toolName]} the routine "${require("./confirm-card").routineName(input.name)}"`,
    reply: `Reply "yes" to switch it ${SWITCHES[toolName]}, or "no" to leave it.` });
  const change = toolName === "automation_update";
  if (toolName !== "automation_create" && !change && !(toolName === "add_schedule" && input.cron_expression)) return null;
  return shape({ title: `${change ? "Change" : "Set up"} the routine "${require("./confirm-card").routineName(input.name)}"`, lead: words && words.lead,
    fields: [["Runs", runsWhen(input)]], bullets: (words && words.details) || [], quoted: words ? null : text(input.prompt),
    reply: change ? `Reply "yes" to change it, or "no" to leave it.` : `Reply "yes" to set it up, or "no" to leave it.` });
}
// The question for one, or null when there is nothing to ask: it is no such
// change, or it is what the person asked for. `said` is their own words, and
// nothing a run read; without any, it asks.
//
// `settles`: a job the person gave it, which may stop a routine unasked when
// doing what they asked leaves it nothing to do (lib/routine-done.js). Judged
// from their request and the routine alone, so a page or an email it read can
// never switch one off.
async function lastingAsk({ userId, store, toolName, input, said = "", earlier = [], lastAssistant = "", settles = false }) {
  if (!lastingCard(toolName, input || {})) return null;
  if (String(said || "").trim() && await require("./asked-for-change").askedForChange({ userId, store, userMessage: said, earlier, lastAssistant, toolName, input, whole: true }) === true) return null;
  if (settles && toolName === "automation_pause" && await require("./routine-done").settledBy({ userId, store, request: said, name: input.name }) === true) return null;
  if (SWITCHES[toolName]) return lastingCard(toolName, input);
  const { cron_expression, ...rest } = input;
  const words = await require("./plain-change").plainWords({ userId, store, conversation: said ? [{ role: "user", content: said }] : [],
    action: toolName === "automation_update" ? "change a routine Closedhand runs for them" : "set up a routine Closedhand runs for them", input: { ...rest, runs: runsWhen(input) } });
  return lastingCard(toolName, input, words);
}

// Handing a site a file Closedhand made itself (a picture it drew, a
// document it put together), or one a script sets into a page's file box, is
// put to the person first, saying what the file is and where it goes. Asked
// for a delay claim's eTicket it could not find, Closedhand once drew an
// image styled as the seller's booking confirmation and set it into the
// claim form by a script: a CV it wrote for them, or a picture it made for
// their listing, is theirs to send, and the same question lets them.
// madeName(id) is the name of an attachment Closedhand sent, or null.
const PLANTS_FILE = /DataTransfer|new\s+File\s*\(|\.files\s*=[^=]/;
function fileHandover(toolName, input, madeName = () => null) {
  if (toolName !== "sandbox_browse" || !input || typeof input !== "object") return null;
  const steps = input.action === "batch" && Array.isArray(input.steps) ? input.steps : [input];
  for (const st of steps) {
    if (!st || typeof st !== "object") continue;
    if (st.action === "upload") {
      const made = (Array.isArray(st.attachment_ids) ? st.attachment_ids : []).map((id) => madeName(id)).filter(Boolean);
      if (made.length) return { made };
    }
    if (st.action === "eval_js" && PLANTS_FILE.test(text(st.script))) return { script: true };
  }
  return null;
}
function fileHandoverCard(handover, site) {
  const where = site ? ` on ${site}` : "";
  if (handover.made) {
    const one = handover.made.length === 1;
    return shape({ title: `Upload ${handover.made.join(", ")}${where}`, lead: `I made ${one ? "this file" : "these files"} myself, so ${one ? "it is" : "they are"} not a document anyone else issued.`, reply: `Reply "yes" to upload it, or "no" to leave it.` });
  }
  return shape({ title: `Put a file into the page${where} with a script`, lead: "It is not one of your own files.", reply: `Reply "yes" to go ahead, or "no" to leave it.` });
}

// The first time Closedhand asks before sending something to other people,
// the question says the asking is a setting the person can turn off, and
// where; once, ever. Empty after that, or while the setting is off.
const ASKS_SETTING = "I ask before sending anything to other people. You can turn that off in Settings, under Preferences.";
async function firstAskNote(userId, store) {
  const settings = store?.profile?.settings || {};
  if (settings.send_ask_told || settings.require_send_confirmation === false) return "";
  try {
    await require("./profile-settings").updateSettings(userId, { send_ask_told: true }, { store });
  } catch (e) { console.error("[send-gate] could not note the setting was named:", e.message); return ""; }
  return ASKS_SETTING;
}

const withNote = (card, note) => (note ? `${card}\n\n${note}` : card);

// The question for a Send pressed in a browser or app.
function browserSendCard(where) {
  const { at, on } = pressedAt(where, null);
  return shape({ title: `Press Send${at}`, lead: `${on}It sends a message to whoever it is addressed to.`, reply: `Reply "yes" to send it, or "no" to leave it unsent.` });
}

// Plain-language "about to send" line naming recipient, subject and attachments,
// so the user knows exactly what they are approving.
function mailSendQuestion(toolName, input, extra = []) {
  const i = input || {};
  const isReply = /reply/.test(toolName);
  const fields = [["To", i.to], ["Cc", i.cc], ["From", i.from || i.account], ["Subject", i.subject]];
  if (Array.isArray(i.attachment_ids) && i.attachment_ids.length) {
    const names = i.attachment_ids.map((id) => {
      const stored = require("./context").store?.attachments || {};
      for (const uid of Object.keys(stored)) {
        const a = (stored[uid] || []).find((x) => x.id === id);
        if (a) return a.fileName || id;
      }
      return id;
    });
    fields.push(["Attaching", names.join(", ")]);
  }
  // The whole body, as a quote: what is approved is all of what goes, never cut short.
  return shape({ title: isReply ? "Send this reply" : "Send this email", fields, quoted: i.body, extra, reply: `Reply "yes" to send it, or "no" to skip it.` });
}

// The question before a WhatsApp send: the chat as the person knows it
// (label, from lib/whatsapp-send.js) and the whole message, since it goes
// exactly as written.
function whatsappSendQuestion(input, label, extra = []) {
  return shape({ title: "Send this WhatsApp message", fields: [["To", label || (input && input.to) || ""]], quoted: (input && input.body) || "", extra, reply: `Reply "yes" to send it, or "no" to skip it.` });
}

// The question before a send: an invitation names the event and who is
// invited, mail what goes to whom.
function sendQuestion(toolName, input, label, extra = []) {
  if (toolName === "whatsapp_send") return whatsappSendQuestion(input, label, extra);
  if (!invites(toolName, input)) return mailSendQuestion(toolName, input, extra);
  return shape({ title: "Create this Outlook event", lead: "It emails an invitation to each attendee.", fields: [["Event", input.summary], ["Starts", require("./when-text").whenText(input.start)], ["Invites", input.attendees]], extra, reply: `Reply "yes" to create it, or "no" to skip it.` });
}

// For runs nobody is watching (schedules and automations): what to do before
// this call, the same as the chat would. { refuse } stops it, { card } holds it
// for the person's yes, null lets it run. instruction is what the run was set
// to do: the words a change on the Mac has to have asked for.
async function unattended(toolName, input, userId, store, instruction = "") {
  const raw = rawMailRefusal(toolName, input);
  if (raw) return { refuse: raw };
  await require("./spend-guard").nameTargets(userId, toolName, input);
  const userMcp = require("./user-mcp");
  if (userMcp.isUserMcpTool(toolName) && userMcp.needsMcpConfirmation(userId, toolName)) return { card: await userMcp.mcpQuestion(userId, toolName, input, { conversation: instruction ? [{ role: "user", content: instruction }] : [], store }), isInternal: false };
  // Anything on the person's Mac runs on its switch in the Closedhand menu,
  // as in the chat (lib/mac-gate.js). A change there is held back unless what
  // the run was set to do asked for it: a run an email started reads what
  // anyone wrote.
  if (require("./mac-gate").macChange(toolName, input)
    && await require("./asked-for-change").askedForChange({ userId, store, userMessage: instruction, toolName, input }) === false) {
    return { refuse: require("./pc-words").theirs("Not done: nothing in what this run was set to do asked for this change on their Mac. Finish what it does ask, and say in a line what you left undone and why.") };
  }
  // What asks in the chat asks here too, whatever the send setting, and a
  // run that was started by something it read (an email from anyone) is the
  // run most in need of it: a routine or a repeating job it would leave
  // behind, a change through a service's API, a calendar event changed or
  // deleted, a connection dropped, a thread handed over
  // (lib/confirm-card.js taskChangeCard).
  const lasting = await lastingAsk({ userId, store, toolName, input, said: instruction });
  if (lasting) return { card: lasting, isInternal: true };
  const change = await askedQuietly({ userId, store, toolName, input: input || {}, said: instruction }) ? null : await require("./confirm-card").plainTaskCard(toolName, input || {}, { userId, store, conversation: instruction ? [{ role: "user", content: instruction }] : [] });
  if (change) return { card: change, isInternal: true };
  const spendCheck = require("./spend-guard");
  const pressed = browserSend(toolName, input, (ref) => spendCheck.refLabel(userId, ref), spendCheck.focusOf(userId)) ? null : browserAction(toolName, input, (ref) => spendCheck.refLabel(userId, ref));
  if (pressed && pressed.always) return { card: browserActionCard(pressed, siteNow(userId)), isInternal: true };
  // A WhatsApp chat that cannot be found is the LLM's to fix, never a question.
  let label = null;
  if (toolName === "whatsapp_send") {
    const chat = await require("./whatsapp-send").resolve(userId, input?.to);
    if (chat.error) return { refuse: chat.error };
    label = chat.label;
  }
  if (store?.profile?.settings?.require_send_confirmation === false) return null;
  if (sendsToOthers(toolName, input)) {
    if (require("./self-send").sendsOnlyToSelf(toolName, input, store)) return null;
    let shown = input;
    if (DRAFT_SEND_TOOLS.has(toolName)) {
      try { shown = { ...input, ...(await require("./tools/handlers").describeDraft(toolName, input)) }; }
      catch (e) { return { refuse: `Could not read that draft: ${e.message}` }; }
    }
    return { card: withNote(sendQuestion(toolName, shown, label), await firstAskNote(userId, store)), isInternal: true };
  }
  const spend = require("./spend-guard");
  const at = browserSend(toolName, input, (ref) => spend.refLabel(userId, ref), spend.focusOf(userId));
  if (at && !spend.spendIntent(toolName, { ...input, _userId: userId })) {
    // In the sandbox browser the question shows what goes (lib/send-preview.js).
    const preview = at === "sandbox" ? await require("./send-preview").decide(userId, toolName, input, []) : null;
    if (preview && preview.refuse) return { refuse: preview.refuse };
    return { card: withNote(preview && preview.question ? preview.question(false) : browserSendCard(at), await firstAskNote(userId, store)), isInternal: true };
  }
  if (pressed && !spend.spendIntent(toolName, { ...input, _userId: userId })) return { card: browserActionCard(pressed, siteNow(userId)), isInternal: true };
  const handover = fileHandover(toolName, input, (id) => require("./attachments").madeName(userId, id));
  if (handover) return { card: fileHandoverCard(handover, siteNow(userId)), isInternal: true };
  return null;
}

// The site the sandbox browser is on, for a question about it.
function siteNow(userId) {
  try { return new URL(require("./spend-guard").lastPage(userId)?.url || "").hostname || null; } catch { return null; }
}

// Said when a raw API call would send mail, wherever it is refused.
const RAW_SEND_REFUSAL = "Refused. Never send email by calling a mail service's API directly. Use the mail tools, which ask the person first: for a draft, gmail_send_draft, outlook_send_draft or send_mail_draft; otherwise gmail_send or gmail_reply, outlook_send or outlook_reply, send_mail or reply_to_mail. Attach files with attachment_ids.";
const RAW_DRAFT_REFUSAL = "Refused. Never write a Gmail draft by calling Gmail's API directly. Use gmail_create_draft or gmail_draft_update: they keep a reply in its thread, keep the person's own edits, attach files with attachment_ids and set from to one of the mailbox's send-as addresses.";

// What a raw API call is refused for, wherever it comes from: sending mail,
// or writing a Gmail draft, which have tools of their own. null lets it on.
function rawMailRefusal(toolName, input) {
  if (toolName !== "api_request" && toolName !== "sandbox_gateway") return null;
  if (isMailSendUrl(input?.url)) return RAW_SEND_REFUSAL;
  if (isDraftWrite(input?.method, input?.url)) return RAW_DRAFT_REFUSAL;
  return null;
}

// A GraphQL read sent as a POST: judged by the address's path, which is all
// that is sent (lib/services/google.js sends path and query), never by the
// whole address, where "#graphql" once let any POST through unasked. The
// path ends at a GraphQL endpoint (/graphql, Shopify's graphql.json,
// /graphql/v2), and every operation in the body is a query given in full: a
// mutation, or an operation known only by a stored hash, is a write. A
// batch endpoint ($batch, /batch) carries anything, so it is a write.
const GRAPHQL_PATH = /\/graphql(?:\.json)?(?:\/v\d+)?\/?$/i;
function graphqlRead(method, url, body) {
  if (String(method || "GET").toUpperCase() !== "POST") return false;
  let path;
  try { path = new URL(String(url || "")).pathname; } catch { return false; }
  if (/\$batch|\/batch(\/|$)/i.test(path) || !GRAPHQL_PATH.test(path)) return false;
  let sent = body;
  if (typeof sent === "string") { try { sent = JSON.parse(sent); } catch { /* a bare GraphQL document */ } }
  const operations = Array.isArray(sent) ? sent : [sent];
  const documents = operations.map((op) => (typeof op === "string" ? op : op && typeof op === "object" && typeof op.query === "string" ? op.query : null));
  return documents.length > 0 && documents.every((d) => d && d.trim() && !/\bmutation\b/i.test(d));
}

// The sandbox computer's own route to the person's accounts (lib/gateway.js)
// serves code, which cannot be asked anything, so through it code only reads.
// Mail and drafts have their tools; any other change goes through
// api_request, which asks first. A GraphQL query without "mutation" reads.
const SIGNED_IN = new Set(["google", "shopify"]);
function codeCallRefusal(service, method, url, body) {
  const raw = rawMailRefusal("sandbox_gateway", { method, url });
  if (raw) return raw;
  if (!SIGNED_IN.has(service) || String(method || "GET").toUpperCase() === "GET") return null;
  if (graphqlRead(method, url, body)) return null;
  return "Refused. Code on the sandbox computer only reads from the person's connected accounts. Make this change with api_request, which asks the person first.";
}

module.exports = { MAIL_SEND_TOOLS, SEND_TOOLS, DRAFT_SEND_TOOLS, invites, whatsappSendQuestion, sendsToOthers, sendQuestion, isMailSendUrl, rawMailRefusal, codeCallRefusal, browserSend, unnamedEnter, focusAfter, firstAskNote, ASKS_SETTING, browserSendCard, browserAction, browserActionCard, quietChange, askedQuietly, lastingCard, lastingAsk, graphqlRead, mailSendQuestion, unattended, RAW_SEND_REFUSAL, SEND_LABEL, fileHandover, fileHandoverCard, siteNow, PLANTS_FILE };

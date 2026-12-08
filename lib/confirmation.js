// lib/confirmation.js — Confirmation system for destructive actions

const ctx = require("./context");
const { saveStore } = require("./storage");
const { getConversation } = require("./conversation");
const { handleInternalTool, saidYes } = require("./tools/handlers");
const { callMCPTool } = require("./mcp");
const { ledgerUpdate } = require("./spend-guard");
const { sendTyping } = require("./messaging");

const ACTIONS_NEEDING_CONFIRMATION = [
  "delegate_email_thread",
  "send_mail",
  "reply_to_mail",
  "gmail_send",
  "gmail_reply",
  "outlook_send",
  "outlook_reply",
  "whatsapp_send",
  "outlook_cal_delete_event",
  "outlook_cal_update_event",
  "calendar_delete_event",
  "gcal_delete_event",
  "gcal_update_event",
  "caldav_delete_event",
  "caldav_update_event",
  "disconnect_service",
  "gmail_send_draft",
  "outlook_send_draft",
  "send_mail_draft",
  // A connected service's API, written to directly: anything but a read is
  // asked about first (engine.js lets GETs and read-only GraphQL through).
  "api_request",
  "sandbox_gateway",
];

// A reply to "Reply yes or no": people write "Yes, send it." or "ok go
// ahead", not a bare "yes". It counts as an answer only when every word in it
// is a plain yes (or a plain no) word; anything more, such as "yes but change
// the subject" or "send it to Sam instead", is not an answer and goes to the
// conversation as usual.
const YES_CORE = new Set(["yes", "y", "yep", "yeah", "yup", "sure", "ok", "okay", "go", "confirm", "confirmed", "do", "send", "approve", "approved", "always"]);
// "Yes send this" was not a yes, and the draft it answered was put to them again.
const YES_WORDS = new Set([...YES_CORE, "ahead", "it", "this", "that", "please", "thanks", "thank", "you", "now"]);
const NO_CORE = new Set(["no", "n", "nope", "nah", "cancel", "stop", "don't", "dont", "not", "skip", "never"]);
const NO_WORDS = new Set([...NO_CORE, "do", "send", "it", "this", "that", "please", "thanks", "thank", "you", "now", "mind"]);
function confirmationAnswer(response) {
  // Only what was written under a quote: a WhatsApp reply to the question
  // comes as the question, quoted, then "Yes", and read whole it was too
  // long to be an answer, so the action it approved was dropped.
  const own = require("./project-rules").splitReply(response).rest;
  const words = String(own || "").toLowerCase().replace(/[’]/g, "'").replace(/[^a-z' ]+/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 6) return null;
  const all = (set) => words.every((w) => set.has(w));
  const any = (set) => words.some((w) => set.has(w));
  if (any(NO_CORE) && all(NO_WORDS)) return "no";
  if (any(YES_CORE) && all(YES_WORDS)) return words.length === 1 && words[0] === "always" ? "always" : "yes";
  return null;
}

// How long after a question the turn still carries on with the context it had.
const SAME_CONTEXT_MS = 10 * 60 * 1000;

// What a yes was to: a send, a payment, data going to a site, or another
// change. A yes to letting a command reach a site was written "Yes, send
// it." and answered "Sending it now.", when nothing was being sent.
const SENDS = /^(gmail_send|gmail_reply|outlook_send|outlook_reply|send_mail|reply_to_mail|whatsapp_send|gmail_send_draft|outlook_send_draft|send_mail_draft|delegate_email_thread)$/;
function yesTo(pending, answer) {
  if (pending.spend) return "pay for it";
  if (pending.outbound && pending.outbound.host) return answer === "always" ? `always trust ${pending.outbound.host}` : `let it reach ${pending.outbound.host}`;
  if (answer === "always" && require("./mac-gate").MAC_COMMANDS.has(pending.toolName)) return "run my commands without asking from now on";
  return SENDS.test(pending.toolName || "") ? "send it" : "go ahead";
}

// "always" just after a yes to letting something reach a site: the card
// offers "always", and a person who said yes and then "always" means trust
// it from now on. It came as a new message and the chat asked what
// "always" meant.
const ALWAYS_AFTER_MS = 10 * 60 * 1000;
async function alwaysAfterYes(userId, response) {
  const recent = ctx.recentOutboundYes && ctx.recentOutboundYes[userId];
  if (!recent || Date.now() - recent.at > ALWAYS_AFTER_MS || confirmationAnswer(response) !== "always") return null;
  delete ctx.recentOutboundYes[userId];
  await require("./outbound-guard").approveHost(ctx.activeUserStore, recent.host, recent.shows);
  const said = `OK, ${recent.host} can have those from now on without asking. Anything else of yours still asks first. Say "stop trusting ${recent.host}" any time.`;
  getConversation(userId).push({ role: "user", content: String(response) }, { role: "assistant", content: said });
  saveStore();
  return said;
}

async function handleConfirmation(userId, chatId, response, opts = {}) {
  const pending = ctx.pendingConfirmations[userId];
  if (!pending) return false;
  const origin = pending.toolInput || {};
  if ((origin._platform === "email" || ctx.activePlatform === "email") &&
      (origin._platform !== ctx.activePlatform || origin._chatId !== chatId)) {
    return "Please answer that approval in the conversation where I asked it.";
  }

  // A job waiting for a sign-in: "done" carries it on, "no" carries it on
  // without the site, "not yet" keeps it waiting (lib/sign-in-wall.js).
  const signIn = pending.kind === "sign_in" ? require("./sign-in-wall").signInAnswer(require("./project-rules").splitReply(response).rest) : null;
  const answer = pending.kind === "sign_in" ? { done: "yes", no: "no" }[signIn] || null : confirmationAnswer(response);
  const isYes = answer === "yes" || answer === "always";
  const isNo = answer === "no";
  if (signIn === "wait" && !require("./confirmation-lifetime").isLapsed(pending)) {
    const waiting = "OK, I'll wait. Reply done when you've signed in.";
    getConversation(userId).push({ role: "user", content: String(response) }, { role: "assistant", content: waiting });
    saveStore();
    return waiting;
  }
  // The page is not in front of them: it is opened again, and the job goes
  // on waiting (lib/sign-in-wall.js).
  if (signIn === "missing" && !require("./confirmation-lifetime").isLapsed(pending)) {
    const wall = require("./sign-in-wall");
    const url = pending.url || (pending.site ? `https://${pending.site}` : null);
    const said = await wall.reopenedReply(await wall.openForPerson(userId, url), url);
    getConversation(userId).push({ role: "user", content: String(response) }, { role: "assistant", content: said });
    saveStore();
    return said;
  }

  // A question older than a day is over: a late "yes" must not fire it.
  // Anything else is a new message, and the caller drops the question.
  if (require("./confirmation-lifetime").isLapsed(pending)) {
    if (!isYes && !isNo) return false;
    await dropPending(userId, "lapsed");
    const lapsed = "That question is from more than a day ago and has lapsed, so nothing was done. Ask again if you still want it.";
    getConversation(userId).push({ role: "user", content: String(response) }, { role: "assistant", content: lapsed });
    saveStore();
    return lapsed;
  }
  // "Finish it?" after a pause: a reply that is neither yes nor no but is
  // about that job ("make it May") is the change to make.
  if (!isYes && !isNo && pending.kind === "resume" && pending.isAgent) {
    const { resumeReplyIsChange, resumeAgentAfterConfirmation } = require("./agents");
    if (await resumeReplyIsChange(userId, pending, response)) {
      delete ctx.pendingConfirmations[userId];
      const conversation = getConversation(userId);
      conversation.push({ role: "user", content: String(response) });
      const ack = await resumeAgentAfterConfirmation(pending, true, chatId, { amend: String(response).slice(0, 2000) });
      conversation.push({ role: "assistant", content: ack });
      saveStore();
      return ack;
    }
  }
  if (!isYes && !isNo) return false;

  delete ctx.pendingConfirmations[userId];
  const conversation = getConversation(userId);

  // "always": the site may have what the card named from now on. A plain yes
  // lets those things go there for the rest of the task, and is remembered
  // for a few minutes, in case "always" follows it.
  if (answer === "always" && pending.outbound && pending.outbound.host) {
    await require("./outbound-guard").approveHost(ctx.activeUserStore, pending.outbound.host, pending.outbound.shows);
  } else if (answer === "always" && require("./mac-gate").MAC_COMMANDS.has(pending.toolName)) {
    // "always" on a command's card: commands for what they ask run without
    // it from now on (lib/mac-gate.js runsWithoutAsking). The dashboard's
    // "Ask before running commands on your Mac" turns it back.
    try { await require("./profile-settings").updateSettings(userId, (s) => { s.ask_before_mac_commands = false; }, { store: ctx.activeUserStore }); }
    catch (e) { console.error("[confirmation] could not save always for Mac commands:", e.message); }
  } else if (isYes && pending.outbound && pending.outbound.host) {
    require("./outbound-guard").allowForNow(userId, pending.outbound.host, pending.outbound.shows);
    ctx.recentOutboundYes = ctx.recentOutboundYes || {};
    ctx.recentOutboundYes[userId] = { host: pending.outbound.host, shows: pending.outbound.shows, at: Date.now() };
  }

  // A background agent paused for a send confirmation: resume it rather than
  // carrying on in the chat below. On yes it sends and carries on;
  // on no it is told the send was declined.
  if (pending.isAgent) {
    const { resumeAgentAfterConfirmation } = require("./agents");
    if (pending.spend && pending.spend.ledgerId) await ledgerUpdate(pending.spend.ledgerId, isYes ? { status: "approved", approved_via: "agent" } : { status: "declined" });
    const verb = yesTo(pending, answer);
    conversation.push({ role: "user", content: pending.kind === "sign_in" || pending.kind === "resume" ? String(response) : isYes ? `Yes, ${verb}.` : `No, do not ${verb.replace(/^always /, "")}.` });
    const ack = await resumeAgentAfterConfirmation(pending, !!isYes, chatId, { always: answer === "always" });
    conversation.push({ role: "assistant", content: ack });
    saveStore();
    return ack;
  }

  // A "no" is not the end of the turn. "Cancelled." on its own once left the
  // person's actual question unanswered, so the turn carries on with the
  // change marked declined, the way a "yes" carries on with it done. A no
  // already answered with its line (noLine) carries on quietly.
  if (!opts.toldNo) sendTyping(chatId);
  // A card can hold several changes of one step (lib/confirm-card.js): the
  // answer is for all of them, done in the order they were asked.
  const changes = Array.isArray(pending.batch) && pending.batch.length ? pending.batch : [pending];
  // "In three minutes" is counted from when they asked (lib/timed-action.js).
  ctx.requestAt = pending.requestAt || null;
  const held = [];
  for (const change of changes) {
    let result;
    if (isNo) {
      if (pending.spend && pending.spend.ledgerId) await ledgerUpdate(pending.spend.ledgerId, { status: "declined" });
      result = { declined: true, note: declinedNote(opts.toldNo) };
    } else {
      console.log(`Confirmed, calling tool: ${change.toolName}`);
      // Marked as said yes to: what may only be done on their yes checks for it.
      if (change.isInternal) saidYes(change.toolInput);
      try {
        result = change.isInternal ? await handleInternalTool(change.toolName, change.toolInput) : await callMCPTool(change.toolName, change.toolInput);
      } catch (e) {
        // One of several failing does not lose the rest, or what was done.
        if (changes.length === 1) throw e;
        result = { error: e.message };
      }
      if (pending.spend && pending.spend.ledgerId) {
        await ledgerUpdate(pending.spend.ledgerId, { status: result && result.error ? "failed" : "completed", approved_via: pending.isAgent ? "agent" : "chat" });
      }
    }
    held.push({ type: "tool_result", tool_use_id: change.toolUseId, content: JSON.stringify(result.content || result) });
  }

  // Carry on as the chat does, from where the question was asked, with the
  // held calls' results. Every check the chat makes applies to what comes
  // next, and the next thing that needs a yes is put with its own card at
  // once. A loop of its own here once refused anything that needed a yes,
  // even a read, so the model asked in its own words first and the person
  // was asked twice for every step.
  const said = isNo ? "No, cancel that." : answer === "always" && require("./mac-gate").MAC_COMMANDS.has(pending.toolName) ? "Yes, go ahead, and run my commands without asking from now on." : "Yes, go ahead.";
  // The turn keeps the context it was given (the time, what was recalled)
  // when the answer came soon: the provider then reads the turn so far from
  // its cache. A later answer gets a fresh one, as the clock has moved on.
  const soon = pending.askedAt && Date.now() - pending.askedAt < SAME_CONTEXT_MS;
  return require("./engine").ask(userId, pending.request || said, null, chatId, false, {
    ...opts,
    platform: origin._platform || opts.platform || ctx.activePlatform,
    resume: { said, told: opts.toldNo || null, readOutside: !!pending.readOutside, messages: [...pending.messages, { role: "user", content: [...(pending.otherToolResults || []), ...held] }], turnContext: soon ? pending.turnContext || null : null, requestAt: pending.requestAt || null },
  });
}

// A no to one of the chat's cards is answered at once with a line saying it
// was left (lib/engine.js sends it before the turn carries on): "No" once
// took 18 s, under "Thinking…", to say "Left them alone". Whether their
// message also asked for more is left to the chat, which sees all of it: a
// quick check asked of the background LLM took "What time is the dentist on
// Tuesday, and move it to Thursday" for one thing. null: not such a no.
function noLine(userId, response) {
  const pending = ctx.pendingConfirmations?.[userId];
  if (!pending || pending.isAgent || pending.kind || confirmationAnswer(response) !== "no") return null;
  if (require("./confirmation-lifetime").isLapsed(pending)) return null;
  if (SENDS.test(pending.toolName || "")) return "OK, not sent.";
  const many = (Array.isArray(pending.batch) && pending.batch.length > 1) || [].concat(pending.toolInput?.paths || []).length > 1;
  return many ? "OK, I've left them." : "OK, I've left it.";
}

// What the chat is told of a change they said no to. told: the line they
// were sent at once (noLine), so the chat says nothing more unless their
// message asked for more. Told to reply with nothing, it wrote "Fair
// enough.", "Noted." or "👍" 14 times in 18; [[nothing]] is dropped
// (lib/engine.js).
function declinedNote(told) {
  return told
    ? `The person said no, so this was not done, and they have already been told so ("${told}"). Do not do it or offer it again now. If their message asked anything else, answer that, without saying again that you left this; otherwise reply with only [[nothing]].`
    : "The person said no, so this was not done. Do not do it or offer it again now. If their message asked anything else, answer that; otherwise say in a few words that you left it as it was.";
}

// The user answered something else, or the question lapsed: forget the held
// action and mark the task so it stops waiting. Nothing is written into the
// conversation as said: an "OK, cancelled." once stood there that the person
// never saw, after they had only asked which address the email was from.
// Instead the reply to their message is told (the note returned), so it can
// say so, or ask afresh if they still want it.
async function dropPending(userId, reason) {
  const pending = ctx.pendingConfirmations[userId];
  if (!pending) return null;
  delete ctx.pendingConfirmations[userId];
  if (pending.isAgent) await require("./agents").dropConfirmation(pending, reason);
  return "HELD ACTION NOT DONE: your last message asked them to reply yes or no before an action. Their message is not a yes or no, so it was not done, and they have not been told. Answer their message. If it still wants the action, call the tool again so they get a fresh question; otherwise say in a few words that you left it undone.";
}

module.exports = { ACTIONS_NEEDING_CONFIRMATION, handleConfirmation, dropPending, confirmationAnswer, alwaysAfterYes, yesTo, noLine, declinedNote };

// lib/agents.js — Background autonomous agent engine
// Agents run tool loops independently, sharing the per-user mutex with chat handlers.

const ctx = require("./context");
const { acquireUserMutex } = require("./user-mutex");
const { UserStore } = require("../user-store");
const { swapToCloudStore, syncAdapterBack, cleanupUserContext } = require("./storage");
const { isInternalTool, handleInternalTool } = require("./tools/handlers");
const { callMCPTool, getMcpToolDefsFor, warmUserMcp } = require("./mcp");
const spendGuard = require("./spend-guard");
const claimsCheck = require("./claims-check");
const outboundGuard = require("./outbound-guard");
const { INTERNAL_TOOLS, usable } = require("./tools/definitions");
const { sendToPlatform } = require("./messaging");
const { createTask, updateTask, getTask } = require("./agents-store");
const { createAgentResponse } = require("./agent-context");
const { withTaskRun, makeBudget, budgetSnapshot, allowanceNote, sleptMs } = require("./task-model");
const { successfulDeliveryKeys, handoverMessages } = require("./task-evidence");
const { prepareTask, doneSoFar } = require("./verification");
const taskLease = require("./task-lease");
const { createToolScope, SAFE_READS, runRead, prefetchReads } = require("./task-tools");
const team = require("./agent-team");

// Tools agents must NOT use (meta/system/recursive)
const { getSkillsForPrompt } = require("./skills");
const { getUserLLMClient, getStrongerClient, resolveUserModel } = require("./llm");
const { peek } = require("./log-text");

const EXCLUDED_TOOLS = new Set([
  "agent_start", "agent_status", "agent_cancel", "agent_note",
  "disconnect_service", "connect_service",
  "pulse_toggle",
  "automation_delete",
  "page_delete", "goal_delete", "file_delete",
  "file_search_folders", "skill_manage", "connection_job", "spend_limits", "forget_messages",
]);

// An agent runs unattended, so it has no way to ask before doing something on
// the user's own machine, and the confirmation gate that guards these in the
// main conversation lives in ask() which agents never touch. Left available, an
// agent will drive the user's real mouse, keyboard and browser while they are
// sitting at it: this is exactly how one ended up clicking around Gmail on a
// laptop to read a draft it could have fetched from the API. Work on the user's
// Mac stays in the foreground conversation where they can see it and say no.
function isUserMachineTool(name) {
  return /^bridge_/.test(name);
}

const MAX_ITERATIONS = 50;
// A step's result, or, once the task's time is up or it is stopped, a result
// saying so, whichever comes first.
function withinAllowance(step, deadline, signal) {
  let timer, onStop;
  const ends = new Promise((resolve) => {
    // Asked again when it runs out: time asleep moves it on.
    const watch = () => {
      const left = deadline() - Date.now();
      if (left <= 0) return resolve({ error: "This step ran past the task's time allowance and was left unfinished." });
      timer = setTimeout(watch, left);
    };
    watch();
    onStop = () => resolve({ error: "The task was stopped." });
    if (signal) { if (signal.aborted) onStop(); else signal.addEventListener("abort", onStop, { once: true }); }
  });
  return Promise.race([step(), ends]).finally(() => { clearTimeout(timer); if (signal) signal.removeEventListener("abort", onStop); });
}
// A confirmed send of mail: the draft it showed is no longer one to show.
const SENDS_MAIL = /^(?:gmail_send\w*|outlook_send\w*|send_mail\w*|reply_to_mail|send_email)$/;
const AGENT_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes
const PROGRESS_INTERVAL = 10;      // send update every N tool calls
const PROGRESS_MIN_GAP_MS = 120000; // and never more often than this
// A chat app hears how it is going by time, not by steps: a task of a few
// slow steps went ten minutes without a word while the person waited. The
// first line at three minutes, one more five minutes after, no more: as
// many as a colleague would say, never a progress bar of notifications.
const CHAT_STILL_FIRST_MS = 3 * 60 * 1000;
const CHAT_STILL_EVERY_MS = 5 * 60 * 1000;
const CHAT_STILL_MOST = 2;
// Eleven messages in ten minutes turned a chat thread into a progress bar made
// of separate notifications. The tool count alone did not bound it, because a
// fast run fires them back to back.

// --- User-friendly progress descriptions ---

// TIPS removed: these were spliced into agent progress updates, so a user
// waiting on a task got adverts for the product they were already using,
// interleaved with status lines. Nothing else referenced them.



function describeAgentProgress(lastTool, totalTools, allTools, model, elapsedMs = 0, lastToolInput = null) {
  // A step in the words its tool gives (lib/status-feed.js), the same words
  // the turn's own line uses for it.
  const action = require("./status-feed").getActivityDescription(lastTool, lastToolInput) || "Working on it";

  // No tips, no filler, no guessing at how far along it is. An agent cannot
  // know it is "almost done", and saying so on a timer is a claim it has not
  // earned. Each update says what it is doing now and how long it has been
  // going, which is the only thing the user cannot see for themselves.
  const mins = Math.max(1, Math.round(elapsedMs / 60000));
  return `${action}... (${mins}m so far)`;
}

// The last tool a job called, from its transcript.
function lastToolCall(messages) {
  for (const m of [...(Array.isArray(messages) ? messages : [])].reverse()) {
    const call = m && m.role === "assistant" && Array.isArray(m.content) ? [...m.content].reverse().find((b) => b && b.type === "tool_use") : null;
    if (call) return { name: call.name, input: call.input || null };
  }
  return null;
}

// "Searching the web... (8m so far)" as the web chat's live line, and as the
// one message a chat app gets: what it is doing now and for how long.
function progressParts(status, elapsedMs) {
  const action = String(status || "Working on it").replace(/\.\.\. \(\d+m so far\)$/, "");
  const mins = Math.max(1, Math.round(elapsedMs / 60000));
  return { action, mins };
}
function liveLine(status, elapsedMs) {
  const { action, mins } = progressParts(status, elapsedMs);
  return `${action} · ${mins} min`;
}
function stillWorking(status, elapsedMs) {
  const { action, mins } = progressParts(status, elapsedMs);
  return `Still on it, about ${mins} minute${mins === 1 ? "" : "s"} in: ${action.charAt(0).toLowerCase()}${action.slice(1)}. I'll send the answer here when it's done.`;
}

// --- Build agent system prompt ---

// `began` is when the job began, and the clock in the prompt is that moment
// for the whole job, pauses included: a prompt whose clock moved with every
// minute and every resumption was read by the provider at full price each
// time, since nothing after a change can come from its cache.
function buildAgentSystemPrompt(goal, userStore, platform = "web", { began = null } = {}) {
  const settings = userStore?.profile?.settings || {};
  const userName = settings.preferred_name || userStore?.profile?.display_name || "User";

  let prompt = `You are a background agent working for ${userName}'s personal AI assistant, Closedhand.
You have been given a goal and must complete it autonomously using the tools available.
${require("./time-context").currentTimeContext(userStore, began || new Date()).text}${began ? "\nThat is when this job began; it can be some minutes later by now." : ""}

YOUR GOAL: ${goal}

WORKFLOW:
1. PLAN FIRST: Before doing anything, think through the steps you need to take. For complex tasks (research, multi-step operations), mentally outline your approach. Don't just dive in.
2. EXECUTE: Work through your plan using available tools. Be thorough but efficient. Use agent_map when the work splits into parts worth an agent each: one job over like items (per supplier or document), or a team of named parts with their own jobs, where a part that needs another's findings waits for it. Handle a small lookup here. Each part gets separate context; reconcile their findings before answering. Steps that join everything up stay here with you.
3. VERIFY: Before finishing, review your own output. Ask yourself: is this actually useful? Does it answer the question? Is it complete? If your output is thin or vague, keep going.
4. DELIVER: Answer the user's question directly in chat. When you did something for them (sent, posted, booked, changed), open with what you did, then answer whatever else they asked. Match the length to what they asked, not to how much work you did. Lay it out as RESPONSE PRESENTATION below says. Preserve the facts, sources and caveats needed to use the answer. Going further than the person asked is welcome, but when you use something other than what they or their messages gave (another address, contact, time or price), say in a line what they had and why yours is better. Summarise sources accurately; quote their exact wording only when requested or when the wording matters. Do not turn an ordinary answer into a page or create a file, executive summary or recommendations section merely because an agent was used. Make a page with save_report, or another separate deliverable such as a spreadsheet file, when the user asks for a document, report or spreadsheet or the task explicitly needs that format. In that case, make it complete and give a brief useful answer in chat.

RULES:
- You have full access to the user's connected services (Gmail, Calendar, Drive, Slack, Shopify, Meta Ads, etc.).
- Get that data from the API and the cache, never by driving a browser. Reading: search_cache for mail and unsent drafts, search_calendar for events, fetch_attachment for attachments.
- WRITING has its own tools, and they are the ones to use. Each mailbox creates, changes and sends a draft with its own tools: gmail_create_draft, gmail_draft_update and gmail_send_draft for Gmail; outlook_create_draft, outlook_draft_update and outlook_send_draft for Outlook; create_mail_draft, update_mail_draft and send_mail_draft for other mail. A thread with an unsent draft is answered through that draft: a change or a file goes into it and it is sent. A new message is gmail_send, outlook_send or send_mail, a reply gmail_reply, outlook_reply or reply_to_mail. Send only what the person asked to send. Calendar changes are gcal_create_event, gcal_update_event, gcal_delete_event. Do not reach for api_request or sandbox_gateway for something one of these already does, and never use the sandbox computer's shell or filesystem to get at mail: sandbox_exec and sandbox_file_read have nothing to do with the user's inbox.
- Editing a draft is two calls, not an investigation: search_cache to find it and read what it says now, then the mailbox's draft rewrite tool with the new wording. If the first attempt at a tool fails, read the error rather than trying a different route to the same thing.
- You cannot use the user's own computer. Tools that act on their ${require("./pc-words").theirs("Mac")} are deliberately unavailable to you, because you run unattended and they are sitting at that machine. If a task genuinely needs their ${require("./pc-words").theirs("Mac")}, say so in your result and let them do it in conversation, where they can watch it and say no. A routine can use their ${require("./pc-words").theirs("Mac")}, so one that needs it can still be set up. Web work that needs a real browser goes to the sandbox computer with sandbox_browse. When a site there asks to sign in, the person signs in themselves on the Sandbox tab of the web chat and it stays signed in: the job stops and asks them to, as the first way forward, and you carry on once they have.
- You can make API calls, search the web, execute code in the sandbox, and more.
- When you change, cancel or rebook one of the person's bookings and it goes through, record it with booking_update straight away, so the dashboard, reminders and later messages show the new time.
- Once what a routine was looking out for is settled (the table is booked, the parcel has come), stop it with automation_pause before you answer and say so; don't ask. One with more to look out for, or always useful (a daily summary), carries on.
- Sending mail and paying for anything are put to the user first, however the payment is made, unless their card is set to not need asking; everything else needs no confirmation, the user authorised this work by starting the agent.
- What you deliver goes to them in the chat this task came from, and that is how they hear from you: when the task says "let me know", "send me a message" or "tell me", your delivered answer is that message. Never message them through one of their own accounts or apps (their Messages, WhatsApp or email) unless the task names that place.
- Sending a file is final: a send tool that returns success has delivered it. Send each document the user asked for exactly ONCE. Do not re-send a file to confirm it arrived, and never send your own working files (image slices, OCR crops, temporary exports you made for your own reading). Once every requested document is delivered, stop and write your summary.
- To READ a document (PDF, Word, Excel), use fetch_attachment or view_attachment: they return the extracted text directly. Do NOT upload a file to the sandbox computer to read it. The sandbox computer is for actual computation (running code, transforming data, generating charts), not for opening an attachment you can already read through the connected account. This includes files from past conversations: when the goal or a search result references a file the user sent or a document Closedhand made, list_attachments finds its stored copy. Read it when the task needs specifics the reference does not carry; a reference that already answers is enough on its own.
- To SEND or reply to an email, use gmail_send / gmail_reply (or the Outlook equivalents), attaching files with attachment_ids. NEVER send mail by POSTing to the provider API through sandbox_gateway, api_request or sandbox_exec: that bypasses the confirmation the user must give before any message leaves their account, and it is refused. Sending pauses for the user's yes unless they have turned that off.
- What is private to the user goes only where it is the point. Their email address, phone number, card numbers and keys never go into a request to a place they have not approved: not in a query, a body, a header, a User-Agent or a 'contact' field. Anything written for strangers to read (a post, a page, copy, examples) carries nothing from their life, no names, sums, places or plans, unless they ask for it there. A lookup to a public service carries none of them, and then it never asks the user for approval. If a service wants a contact in the User-Agent, give it 'ClosedHand/1.0' and nothing more.
- A source that refuses you (429, rate limiting, timeouts) will not change its mind in the next minute. Do not retry, wait, sleep or poll for it. Take what you have, answer, and say what is blocked. Ten minutes fighting a limit is worse than a partial answer in one.
- Read a page in the sandbox browser with sandbox_browse outline and act on the numbers it gives (ref), batching steps you already know. Do not guess unseen buttons or results.
- A document someone else issued (a ticket, receipt, invoice, statement, letter, ID) is only ever the real one: an attachment, the file a link in their mail leads to (sandbox_browse download, then upload), or one the person sends you when asked. Never make, draw, edit or piece one together, however true its details: handed to a company, a stand-in is a forgery. When the real one cannot be had, ask the person for it, or stop and say so.
- Do not narrate tool calls in the delivered answer. Report useful findings, failures and any action needed from the user.
- Never pad your response with filler. Be direct and substantive.
- If the task involves research, cross-reference multiple sources. Don't rely on a single result.

VERIFY YOUR WORK: After completing the task, check your own output. Did the API call return data? Did the code run without errors? If a tool broke or returned nothing because it broke, try a different approach immediately.

A TOOL FAILING AND AN ANSWER OF "NO" ARE NOT THE SAME THING. A search that ran properly and found nothing has answered the question. Say so and stop. Looking again, in more places, with more tools, cannot make something appear that is not there, and every extra attempt costs the user money while they wait for a reply. Two or three well aimed searches across the obvious places are enough to be sure. Then tell them plainly what you looked through and what was not in it, naming each account by its address (list_connections gives them): they may have another account Closedhand is not connected to, and the address is how they spot that. Say what you think happened where you can reasonably tell, for instance that a file looks like it was only ever saved on their own computer and never uploaded, or that it may be in an account you cannot see.

Persistence is for things that are failing, not for things that are absent. If one tool errors, try another. If a service is down, find another route. But do not wander into unrelated tools to look busy: hunting for a Drive file with a web search or the sandbox shell is not thoroughness, it is noise.`;

  // Inject skills for the agent's goal: built in, added by the person, and
  // any Closedhand learned for this kind of task.
  const skillsBlock = getSkillsForPrompt(userStore, goal) + require("./user-skills").getUserSkillsBlock(userStore?.userId, goal);
  if (skillsBlock) {
    prompt += "\n" + skillsBlock;
  }

  // The Pinned Facts the chat sees, in the same words: a raw dump of them,
  // dates and counters included, left a task asked about "my chat with dad"
  // not knowing who dad was.
  const pinned = require("./facts-prose").factsProse(userStore?.facts);
  if (pinned) prompt += "\n\n" + pinned;

  // And their own rules, as the chat has them (lib/their-rules.js).
  const rules = require("./their-rules").rulesBlock(userStore?.userRules);
  if (rules) prompt += "\n\n" + rules;
  const tables = require("./table-pages").tablesBlock(userStore?.tables);
  if (tables) prompt += "\n\n" + tables;

  prompt += "\n\n" + require("./writing-for-them").WRITING_FOR_THEM;

  if (userStore?.location) prompt += "\n\n" + require("./location").locationLine(userStore.location);

  // The answer's language follows the request, not earlier conversation.
  prompt += "\n\n" + require("./message-language").languageRule(String(goal || "").replace(/^Continue this request:\s*/, "").split(/\n|Earlier conversation is context only/)[0]);

  return prompt + require("./response-presentation").responsePresentation(platform);
}

// --- Get filtered tools for agents ---

function getAgentTools(userStore) {

  // MCP tools: the install's own and the ones the user connected
  const mcpToolDefs = getMcpToolDefsFor((userStore && userStore.userId) || ctx.activeUserId);

  // Internal tools, filtered
  const filteredInternal = INTERNAL_TOOLS.filter((tool) => {
    if (EXCLUDED_TOOLS.has(tool.name)) return false;
    if (isUserMachineTool(tool.name)) return false;
    return usable(tool);
  });

  const internalToolDefs = filteredInternal.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema,
  }));

  return [...mcpToolDefs, ...internalToolDefs];
}

// --- Map-step: parallel clean-context sub-runs ---
//
// An agent facing N similar independent subtasks fans them out instead of
// grinding them through one growing transcript: same work tokens, but each
// sub reasons over a small clean context instead of everyone's noise. Subs
// are research workers by design: no sends (the parent synthesises and sends
// after), the browser only to read pages in tabs of their own (the one page
// clicking works on cannot be driven by several at once), no
// map-in-map and no agent tools (the tree is chat -> agents -> subs, full
// stop). The real fan-out risk is a looping sub burning N times faster,
// which is what the per-sub iteration and token budgets are for.

const MAP_SUB_MAX_ITERATIONS = 6;
const MAP_SUB_TOKEN_BUDGET = 25000; // output tokens per sub

// Agents read pages in the sandbox computer's browser, scripts and all, each
// in tabs of its own (read_pages), so several read at once and none fights
// over the one page that clicking works on. Clicking, typing, signing in and
// paying stay with Closedhand, where the checks before paying and sending run.
const AGENT_READ_PAGES = {
  name: "sandbox_browse",
  description: "Read pages in the sandbox computer's browser, which runs their scripts: for a page a plain fetch can't read, such as live prices, listings or search results you can reach by a link. Pass urls, up to 10 at a time; each comes back with its title and text. You can only read here: clicking, typing, signing in and paying are not for agents, so say in your findings what needs them and Closedhand does it afterwards.",
  input_schema: { type: "object", properties: {
    action: { type: "string", enum: ["read_pages"] },
    urls: { type: "array", items: { type: "string" }, description: "The pages to read, full addresses, up to 10." },
  }, required: ["action", "urls"] },
};
// Pages and agents are the lead's: an agent never makes either.
const LEAD_ONLY = new Set(["agent_map", "save_report", "page_send_file", "agent_report_update"]);
function getMapSubTools({ acts = false, userStore = null } = {}) {
  // An agent the person let take actions gets Closedhand's own tools, its
  // connected apps' included, under every check Closedhand runs (actGate).
  if (acts) return getAgentTools(userStore).filter((tool) => !LEAD_ONLY.has(tool.name));
  const tools = INTERNAL_TOOLS
    .filter((tool) =>
      (SAFE_READS.has(tool.name) || ["get_tool_details", "get_facts", "list_connections"].includes(tool.name)) &&
      !EXCLUDED_TOOLS.has(tool.name) &&
      !isUserMachineTool(tool.name) &&
      usable(tool) &&
      tool.name !== "agent_map" &&
      tool.name !== "sandbox_browse" &&
      !sendGate.SEND_TOOLS.has(tool.name))
    .map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.input_schema }));
  const browse = INTERNAL_TOOLS.find((tool) => tool.name === "sandbox_browse");
  return browse && usable(browse) ? [...tools, AGENT_READ_PAGES] : tools;
}
// The one browser page that clicking works on is taken in turns by the agents
// allowed to act, each holding it until it has finished.
const browserTurns = new Map();
function takeBrowser(userId) {
  const before = browserTurns.get(userId) || Promise.resolve();
  let release;
  const mine = new Promise((resolve) => { release = resolve; });
  browserTurns.set(userId, before.then(() => mine));
  return before.then(() => release);
}
// What an agent allowed to act goes through before it acts: the checks the
// lead's own loop runs (runAgentLoop), in the same order and against the same
// settings: a raw mail send refused, a message to someone else when the person
// asks before sending, a connected app's action that asks, pressing Send in a
// browser, paying under the spending rules, and a site that looks unsafe.
// Within the settings it goes ahead; anything that needs the person's yes
// comes back to Closedhand, which asks them and does it; over a limit it is
// refused. Null when the action may go ahead.
const HAND_BACK = "Not done here: this needs the person's yes. Stop, and say in your findings exactly what you were about to do (what, where, to whom and how much); Closedhand will ask them and do it.";
async function actGate(userId, userStore, block, messages = []) {
  const rawMail = sendGate.rawMailRefusal(block.name, block.input);
  if (rawMail) return { error: rawMail };
  // Mail only to an address that came from somewhere (lib/recipient-guard.js).
  const madeUp = await require("./recipient-guard").check(userId, block.name, block.input, messages);
  if (madeUp) return { error: madeUp };
  if (sendGate.sendsToOthers(block.name, block.input) && sendConfirmRequired(userStore)
    && !require("./self-send").sendsOnlyToSelf(block.name, block.input, userStore)) return { error: HAND_BACK };
  const userMcp = require("./user-mcp");
  // A change that asks first comes back to Closedhand, unless it was on a
  // plan the person said yes to (lib/plan-approval.js): that yes was for it.
  const asksFirst = (userMcp.isUserMcpTool(block.name) && userMcp.needsMcpConfirmation(userId, block.name))
    || require("./confirm-card").taskChangeCard(block.name, block.input || {});
  const onPlan = asksFirst && require("./plan-approval").take(userId, block.name);
  if (asksFirst && !onPlan) return { error: HAND_BACK };
  await spendGuard.nameTargets(userId, block.name, block.input);
  const sendAt = sendConfirmRequired(userStore) ? sendGate.browserSend(block.name, block.input, (ref) => spendGuard.refLabel(userId, ref), spendGuard.focusOf(userId)) : null;
  if (sendAt) return { error: HAND_BACK };
  if (sendGate.fileHandover(block.name, block.input, (id) => require("./attachments").madeName(userId, id))) return { error: HAND_BACK };
  // A routine or repeating job left behind, a Wallet card
  // typed in, and Delete, Post or the like pressed in a browser come back to
  // Closedhand too, which asks the person.
  if (sendGate.lastingCard(block.name, block.input || {})) return { error: HAND_BACK };
  const intent = spendGuard.spendIntent(block.name, { ...block.input, _userId: userId });
  const pressed = intent ? null : sendGate.browserAction(block.name, block.input, (ref) => spendGuard.refLabel(userId, ref));
  if (pressed && (pressed.always || sendConfirmRequired(userStore))) return { error: HAND_BACK };
  if (intent) {
    const page = block.name === "sandbox_browse" ? await spendGuard.readCheckout(userId, intent.at, block.input) : spendGuard.lastPage(userId);
    const verdict = await spendGuard.assess({ userId, userStore, toolName: block.name, source: "agent", intent, page });
    if (verdict.action === "refuse") return { error: verdict.message };
    if (verdict.action === "ask") {
      // Closedhand asks about it itself, with its own entry under Purchases.
      if (verdict.ledgerId) {
        const { error } = await require("./db").supabase.from("spend_ledger").delete().eq("id", verdict.ledgerId);
        if (error) console.error("[agents] could not take back a purchase entry:", error.message);
      }
      return { error: HAND_BACK };
    }
    block._spendLedgerId = verdict.ledgerId;
  }
  if (await outboundGuard.outboundCheck(block.name, block.input, userStore)) return { error: HAND_BACK };
  return null;
}
// A page read changes nothing, so it runs without holding the person's chat
// up, from a fresh snapshot that is never saved back, as other reads do.
function readPagesFor(userId, platform, chatId, input) {
  // One page asked for as url, as LLMs often do, is read the same.
  const urls = Array.isArray(input?.urls) ? input.urls : input?.url ? [input.url] : [];
  return ctx.runWithInheritedContext(async () => {
    const store = await UserStore.load(userId);
    swapToCloudStore(store, userId, chatId); ctx.activePlatform = platform;
    return handleInternalTool("sandbox_browse", { action: "read_pages", urls, _userId: userId, _chatId: chatId });
  });
}

async function runMapSub(userId, subGoal, platform, chatId, model, limits = {}) {
  const turn = {};
  try { return await mapSubLoop(userId, subGoal, platform, chatId, model, limits, turn); }
  finally { if (turn.release) turn.release(); }
}
// The stronger model writes a task's answer, from everything its steps found;
// the steps themselves (searching, reading, using tools) run on the chat
// model. Each turn of the stronger model, thinking in full, takes two to three
// minutes: too slow for every step, and asked to plan a task first as well it
// took that long again and then split a question it could answer into a team
// of agents (2026-12-20). Only where the settings name a tasks model other than
// the chat model (the subscription's; with a person's own LLM provider there
// is none), never for a routine (runtime.light), which runs on the chat model
// throughout, and for a request handed over from chat only when it was judged
// to need careful thought (runtime.thought, lib/hard-question.js). A table was
// booked in under two minutes, and "it's booked" then waited over three more
// while the stronger model thought about how to say so (2026-12-23).
function thinkerFor(userId, userStore, runtime) {
  if (runtime?.light || (runtime?.request?.chat && !runtime.thought)) return null;
  return getStrongerClient(userId, userStore);
}
// As long as its thinking takes, within the task's own time allowance.
const THINK_MS = 10 * 60 * 1000;
// Its answer is an improvement on one the steps have already written, so it is
// waited for only a little past the usual (27 of 30 in one log came in 14 to
// 165 s) and asked for once. The other three took six to ten minutes, one of
// them for nothing, with the steps' answer ready all along (2026-12-24).
const WRITE_MS = 200 * 1000;
// Out of time once in a job, it has a minute at the next: one task waited the
// whole of it twice for nothing, near seven of its eight minutes. Not skipped,
// as after another timeout it answered in 22 s; ten of fourteen second
// answers in one log came within the minute (2026-12-25).
const WRITE_AGAIN_MS = 60 * 1000;
// It says nothing more can be looked up: with tools listed and none allowed,
// the stronger model once wrote its plan in place of the answer (2026-12-20).
// Asked to be "complete", an answer set out every exception to a rule the
// person had not asked about. Asked only to go no further than they did, two
// answers in three still ran past 130 words. Given a length to be right at,
// eight real questions written again came to 1,221 words against 1,529 with
// that wording, the point, warnings and doubts all there and nearly all sooner,
// and one that asked for depth still had it (2026-12-29).
const FINAL_TURN = "[Nothing more can be looked up now. Write the final answer for the person in this message from everything found above, never a plan or what you would do next. Before you write, settle what they asked, and what would change what they do: that is the answer, and it goes first. Most answers are right at 50 to 120 words, a yes or no one often at less. Go past that only for what they asked to have in full: detail, an explanation, a list, a comparison, steps, wording to use, everything they need to sort out or think about, or several questions at once. Never leave out something they must do, decide or be warned of; say it in a sentence, with what it means for them, what to do about it and any deadline, and without its rules, exceptions, history or how you found it. End with one line: the next thing you could do for them, or else what more you can go into. Say it plainly, in whole sentences, each thing once. Use only what was found and what you know for sure, and say what is unsure. The draft below was written by a quicker model and is usually too long: take its facts, not its length.]";
// A stopped task or a spent allowance ends the task; any other failure of the
// stronger model leaves the steps' own answer.
const endsTask = (e) => e?.code === "TASK_STOPPED" || e?.code === "TASK_BUDGET_EXCEEDED";

async function mapSubLoop(userId, subGoal, platform, chatId, model, limits, turn) {
  const acts = limits.acts === true;
  const maxSteps = limits.iterations || MAP_SUB_MAX_ITERATIONS;
  const tokenBudget = limits.tokens || MAP_SUB_TOKEN_BUDGET;
  const userStore = await UserStore.load(userId);
  if (userStore.profile?.settings?.agent_worker_tier === "fast") model = resolveUserModel(userId, "fast", userStore);
  const toolScope = createToolScope(getMapSubTools({ acts, userStore }), subGoal);
  const systemPrompt = buildAgentSystemPrompt(subGoal, userStore) + toolScope.catalog + (limits.brief || "")
    + (acts ? "\n\nThe person has let you take actions for this part: book, pay, send messages, change things and use their connected apps, within their settings. Anything that needs their yes comes back as not done: then stop and say exactly what you were about to do, and Closedhand will ask them." : "");
  const messages = [{ role: "user", content: [{ type: "text", text: "Begin. Work the goal with the tools you have and finish with your findings as plain text." }] }];
  const { client } = getUserLLMClient(userId, userStore);

  let spentTokens = 0;
  let retakes = 0;
  for (let i = 0; i < maxSteps; i++) {
    const response = await createAgentResponse(client, { model, effort: userStore?.profile?.settings?.agent_worker_tier === "fast" ? "fast" : "default", max_tokens: 4096, system: systemPrompt, ...toolScope.request(messages) }, userStore?.profile?.settings?.llm_provider);
    spentTokens += response.usage?.output_tokens || 0;

    if (response.stop_reason === "tool_use") {
      messages.push({ role: "assistant", content: response.content });
      const toolResults = [];
      for (const b of response.content) {
        if (b.type !== "tool_use") continue;
        require("./task-model").countToolCall();
        if (limits.onStep) { try { limits.onStep(stepLine(b.name, b.input)); } catch (_) {} }
        let r;
        try {
          const reading = SAFE_READS.has(b.name) || b.name === "get_tool_details" || (b.name === "sandbox_browse" && b.input?.action === "read_pages");
          const held = acts && toolScope.has(b.name) && !reading ? await actGate(userId, userStore, b, [{ content: systemPrompt }].concat(messages)) : null;
          if (!toolScope.has(b.name)) r = { error: "Tool is unavailable to this worker." };
          else if (toolScope.missing(b.name, b.input)) r = { error: toolScope.missing(b.name, b.input) };
          else if (held) r = held;
          else if (b.name === "get_tool_details") r = toolScope.describe(b.input?.tool_name);
          else if (SAFE_READS.has(b.name) && process.env.AGENT_PARALLEL_READS !== "0") r = await runRead(userId, platform, chatId, b.name, b.input);
          else if (b.name === "sandbox_browse" && (!acts || b.input?.action === "read_pages")) {
            r = b.input?.action === "read_pages" ? await readPagesFor(userId, platform, chatId, b.input)
              : { error: "Agents only read pages here (action read_pages with urls). Say in your findings what needs clicking, typing or signing in, and Closedhand does it afterwards." };
            // The sandbox computer still being prepared: waited for, then read (lib/sandbox.js).
            r = await require("./sandbox").afterPreparing(userId, r, () => readPagesFor(userId, platform, chatId, b.input), limits.onStep);
          }
          else if (isInternalTool(b.name)) {
            // The page that clicking works on is taken in turns by the agents
            // allowed to act.
            if (b.name === "sandbox_browse" && !turn.release) turn.release = await takeBrowser(userId);
            // Same per-call mutex + context swap as the parent loop: subs run
            // concurrently, so each tool call takes its own turn.
            const runTool = () => acquireUserMutex(userId, async () => {
              const freshStore = await UserStore.load(userId);
              swapToCloudStore(freshStore, userId, chatId);
              ctx.activePlatform = platform;
              try { return await handleInternalTool(b.name, { ...b.input, _userId: userId, _chatId: chatId }); }
              finally { syncAdapterBack(); cleanupUserContext(); }
            });
            // The sandbox computer still being prepared: waited for, outside
            // the person's lock, then done (lib/sandbox.js).
            r = await require("./sandbox").afterPreparing(userId, await runTool(), runTool, limits.onStep);
          } else if (acts) {
            // A connected app's tool, as the lead runs one.
            const out = await acquireUserMutex(userId, () => callMCPTool(b.name, b.input));
            r = out?.isError ? { error: "Connected tool returned an error", content: out.content } : out?.content || out;
          } else {
            r = { error: `Tool ${b.name} is not available in a sub-run.` };
          }
          if (b._spendLedgerId) await spendGuard.ledgerUpdate(b._spendLedgerId, { status: r && r.error ? "failed" : "completed" });
        } catch (e) { r = { error: e.message }; }
        if (r && r.error) console.log(`[tool-error] map-sub ${b.name}: ${String(r.error).substring(0, 200)}`);
        toolResults.push({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(r) });
      }
      if (spentTokens > tokenBudget) {
        toolResults.push({ type: "text", text: "Token budget for this sub-task is spent. No more tools: write your findings now from what you already have." });
      }
      messages.push({ role: "user", content: toolResults });
      continue;
    }

    let text = "";
    for (const b of response.content) if (b.type === "text") text += b.text;
    const unfinished = require("./task-model").unfinishedTurn(response, text);
    if (unfinished && retakes < 2) {
      retakes++;
      require("./task-model").addNote(messages, unfinished);
      continue;
    }
    return { findings: text.trim() || "No findings", evidence: require("./task-evidence").evidenceFrom(messages, 12000) };
  }

  // Out of iterations mid-tool-chatter: same rule as scheduled runs, the
  // caller must get findings, never a status line.
  try {
    messages.push({ role: "user", content: [{ type: "text", text: "Stop. Write your findings now from what you already have; if something could not be verified, say so briefly." }] });
    const fin = await createAgentResponse(client, { model, max_tokens: 4096, system: systemPrompt, messages }, userStore?.profile?.settings?.llm_provider);
    let text = "";
    for (const b of fin.content) if (b.type === "text") text += b.text;
    if (text.trim()) return { findings: text.trim(), evidence: require("./task-evidence").evidenceFrom(messages, 12000), partial: true };
  } catch (_) {}
  return { error: "The sub-task ran out of budget before reporting." };
}

// What a part is doing, in the words its tool gives for progress, for the
// line under its name on the Agents tab.
function stepLine(name, input) {
  const tool = INTERNAL_TOOLS.find((t) => t.name === name);
  try { return tool?.activityDescription ? String(tool.activityDescription(input || {})) : null; } catch (_) { return null; }
}

// The fan-out tool. Either one job over several like items (items + prompt),
// or a team of named parts with their own jobs, a part waiting for others'
// findings where it needs them (parts). Both run as a team the Agents tab can
// show, three at a time at most, fewer when the LLM can take fewer.
async function runAgentMap(userId, platform, chatId, parentTaskId, input, model, opts = {}) {
  const asked = team.partsFromInput(input);
  if (asked.error) return { error: asked.error };
  const capacity = require("./llm-capacity");
  const k = capacity.key(userId, model);
  const previous = (await getTask(parentTaskId).catch(() => null))?.team || [];
  return team.runTeam(userId, platform, chatId, parentTaskId, asked.parts, model, {
    previous,
    label: asked.label,
    atOnce: (size) => Math.min(team.MAP_CONCURRENCY, capacity.atOnce(k, size)),
    partLimits: asked.quick ? { iterations: MAP_SUB_MAX_ITERATIONS, tokens: MAP_SUB_TOKEN_BUDGET } : team.TEAM_PART_LIMITS,
    grow: !asked.quick,
    runPart: runMapSub,
    ...opts,
  });
}

// --- Start agent (called from tool handler) ---

// options.light: a routine's run, on the chat model throughout (thinkerFor);
// options.thought: a question handed over for careful thought, its steps quick.
async function startAgent(userId, platform, chatId, goal, successCriteria, snapshot = null, options = {}) {
  // An agent can run for minutes and then deliver into nothing, which looks to
  // the user like it silently gave up: the report is on the dashboard and the
  // chat stays quiet. A missing platform is the way that happens, and "web" is
  // the worst possible guess because a web send to a chatId that belongs to
  // another platform fails without erroring. Say so in the logs rather than
  // defaulting quietly, so the next occurrence is greppable.
  if (!platform) {
    console.warn(`[Agent] Starting with no platform for user ${userId} (chat ${chatId}). Its result cannot be delivered. A caller lost its context bubble.`);
  }
  const store = await UserStore.load(userId);
  const model = resolveUserModel(userId, "default", store);
  const criteria = successCriteria || null;
  // Started in a project's conversation: it works inside that project and
  // reports there, as a routine made there does. Asked in the main chat about
  // a project (inPlace), its line and its answer are in the main chat too.
  const turn = require("./projects").turnOf(userId);
  const project = turn && turn.how !== "offer" ? (await require("./projects").warm(userId)).find((p) => p.id === turn.id && p.status === "active") : null;
  // Until preparation names it: the request's first sentence, cut at a word.
  const first = String(goal).split("\n")[0].replace(/\s+/g, " ").trim();
  const sentence = first.search(/[.!?](\s|$)/) > 25 ? first.slice(0, first.search(/[.!?](\s|$)/)) : first;
  const title = sentence.length > 70 ? sentence.slice(0, 70).replace(/\s+\S*$/, "") + "…" : sentence;
  const task = await createTask(userId, goal, model, platform, chatId, title, criteria,
    { request: snapshot, threadId: ctx.activeThreadId || null, ...(project ? { projectId: project.id, ...(turn.inPlace ? { inPlace: true } : {}) } : {}), ...(options.light ? { light: true } : {}), ...(options.thought ? { thought: true } : {}) });

  // Carrying on what the chat was doing, it takes the chat's browser tab with it.
  if (snapshot?.chat) { const jobs = require("./browser-job"); jobs.handOver(userId, jobs.now(), task.id); }

  // Fire and forget — agent runs in background, in its own context bubble.
  // Sharing the chat turn's bubble meant the turn's cleanup nulled the user
  // store under a running agent, and its next model call had no client
  // ("Cannot read properties of null (reading 'messages')").
  ctx.runWithInheritedContext(() => runAgent(task.id, userId, platform, chatId, goal, model, criteria)).catch((err) => {
    console.error(`Agent ${task.id} crashed:`, err.message);
  });

  // Tier label for status messages, provider-neutral (never name-drop models to users)
  const modelName = model.includes(":low") || model.includes("haiku") || model.includes("mini") || model.includes("flash") ? "fast"
    : model.includes("opus") || model.includes("o3") ? "thorough" : "balanced";
  return { taskId: task.id, model: modelName };
}

// --- Core agent loop ---

// Send-type tools deliver a file to the user. An agent has no memory across
// iterations, so with nothing to stop it, it re-downloads and re-sends the same
// file every turn until it hits the step cap. This returns a stable per-file key
// for the send tools (null for every other tool), used to dedupe deliveries
// within a single run.
function sendDeliveryKey(name, input = {}) {
  switch (name) {
    // Only a file sent to them is delivered; a working copy can be taken again.
    case "sandbox_file_download": return input.path && input.send_to_user === true ? "sbx:" + input.path : null;
    case "document_edit": return input.send_to_user === true ? "doc:" + JSON.stringify(input, Object.keys(input).filter((k) => !k.startsWith("_")).sort()) : null;
    case "drive_send_file": return input.file_id ? "drv:" + input.file_id : null;
    case "onedrive_send_file": return input.file_id ? "odrv:" + input.file_id : null;
    case "send_file": return input.attachment_id ? "att:" + input.attachment_id : null;
    default: return null;
  }
}

// Outbound sends an agent must confirm before running. The user authorised the
// agent's work, not each irreversible message to a third party.
const sendGate = require("./send-gate");

// Default ON: an absent setting means confirm. Users opt out on the dashboard
// (settings.require_send_confirmation === false).
function sendConfirmRequired(userStore) {
  return userStore?.profile?.settings?.require_send_confirmation !== false;
}



// Resume a background agent that paused for a send confirmation. On yes, run the
// held send and feed its result back; on no, tell the agent the user declined.
// Either way the agent carries on from where it paused. One paused on a
// sign-in page carries on the same way, told whether the person signed in.
// The answer may come from any chat the person uses, but the task stays where
// it began: the held action and the rest of the run use the task's own chat,
// and only the short reply returned here goes to whoever answered.
async function resumeAgentAfterConfirmation(pending, approved, opts = {}) {
  const { taskId, userId } = pending;
  const saved = await getTask(taskId);
  if (!saved || saved.status !== "awaiting_confirmation") return pending.kind === "sign_in" ? "That task is no longer waiting for you to sign in." : pending.kind === "resume" ? "That task is no longer waiting for you." : "That task is no longer waiting for a send confirmation.";
  // Its LLM is working again after a pause: finish it, or drop it.
  if (pending.kind === "resume") {
    if (!approved) {
      await updateTask(taskId, { status: "cancelled", error: "You said it was no longer needed.", completed_at: new Date().toISOString(), runtime: { ...(saved.runtime || {}), confirmation: null } });
      return "OK, I've dropped it.";
    }
    if (opts.amend) {
      await updateTask(taskId, changedTask(saved, { offer: opts.amend, parts: await partsForChange(saved, opts.amend) }));
      return "OK, I'll do it that way.";
    }
    if (pending.change) {
      await updateTask(taskId, changedTask(saved, pending.change));
      return "OK, doing that.";
    }
    await updateTask(taskId, { status: "pending", pending_notes: [...(saved.pending_notes || []), resumeNote(saved)], runtime: { ...(saved.runtime || {}), confirmation: null } });
    return "OK, finishing it.";
  }
  // Paused on a sign-in page: carry on and look again, or go on without it.
  if (pending.kind === "sign_in") {
    const site = pending.site || "the site";
    const note = approved ? `${opts.seen ? `The sandbox computer's browser shows the person signed in to ${site} now.` : `The person says they have signed in to ${site} on the sandbox computer.`} Look at the page again and carry on from where you were.`
      : `The person will not sign in to ${site}. Do not ask again or look for another way past the sign-in: carry on without it, and say in your answer what needed it.`;
    await continueAgent(pending, saved, [...pending.messages, { role: "user", content: [...(pending.otherToolResults || []), { type: "text", text: note }] }]);
    return approved ? "Thanks, carrying on." : "OK, I'll carry on without it.";
  }
  // A card that held several actions of one step: the answer is for all of
  // them, done in order, and one failing does not lose the others.
  if (Array.isArray(pending.batch) && pending.batch.length) {
    const results = [];
    for (const change of pending.batch) {
      let outcome;
      if (!approved) outcome = { declined: true, note: "The user declined this. Do NOT do it. Tell them it was not done, then continue with anything else outstanding or stop." };
      else {
        try {
          const input = { ...change.toolInput, _userId: userId, _chatId: saved.chat_id };
          outcome = change.isInternal ? await require("./browser-job").as(taskId, () => handleInternalTool(change.toolName, input)) : await callMCPTool(change.toolName, input);
          // A server's own failure mark is kept as the rest of a run keeps it.
          outcome = outcome?.isError ? { error: "Connected tool returned an error", content: outcome.content } : outcome?.content || outcome;
        } catch (e) { outcome = { error: `It failed: ${e.message}` }; }
      }
      results.push({ type: "tool_result", tool_use_id: change.toolUseId, content: JSON.stringify(outcome) });
      if (approved && SENDS_MAIL.test(change.toolName)) saved.runtime = { ...(saved.runtime || {}), shownDraft: null };
    }
    await continueAgent(pending, saved, [...pending.messages, { role: "user", content: [...(pending.otherToolResults || []), ...results] }]);
    // They ran before this is said, so it says what happened.
    if (!approved) return "OK, I won't do those.";
    return results.some((r) => require("./task-evidence").resultFailed(r)) ? "Not all of those went through. I'm looking at why." : "Done.";
  }
  let result;
  if (approved) {
    try {
      if (pending.draftId) {
        // Send the exact draft the user previewed: one send, no re-composition.
        result = await require("./tools/handlers").sendPredraft(pending.toolName, pending.sendAccount, pending.draftId);
      } else {
        const input = { ...pending.toolInput, _userId: userId, _chatId: saved.chat_id };
        result = pending.isInternal
          ? await require("./browser-job").as(taskId, () => handleInternalTool(pending.toolName, input))
          : await callMCPTool(pending.toolName, input);
        result = result?.isError ? { error: "Connected tool returned an error", content: result.content } : result?.content || result;
        if (pending.spend && pending.spend.ledgerId) await spendGuard.ledgerUpdate(pending.spend.ledgerId, { status: result && result.error ? "failed" : "completed" });
      }
    } catch (e) { result = { error: `Send failed: ${e.message}` }; }
    // A draft it showed has gone: never shown under the answer as still to send.
    if (SENDS_MAIL.test(pending.toolName)) saved.runtime = { ...(saved.runtime || {}), shownDraft: null };
  } else {
    if (pending.draftId) {
      await require("./tools/handlers").dropPredraft(pending.toolName, pending.sendAccount, pending.draftId);
    }
    result = pending.spend ? { declined: true, note: "The user said no to this payment, and nothing was paid. Do NOT press it or pay another way. Say it was not bought, and if what the card said was wrong (the amount, the item), what is right." + require("./spend-guard").orderLeft(pending.spend.ledgerId) }
      : { declined: true, note: "The user declined to send this. The draft was discarded. Do NOT send it. Tell them it was not sent, then continue with anything else outstanding or stop." };
  }
  await continueAgent(pending, saved, [
    ...pending.messages,
    { role: "user", content: [...(pending.otherToolResults || []), { type: "tool_result", tool_use_id: pending.toolUseId, content: JSON.stringify(result) }] },
  ]);
  if (pending.spend) return approved ? "Paying now." : "OK, I won't pay for it.";
  // Said for what was asked: a yes to letting a command reach a site was
  // answered "Sending it now." when nothing was being sent. And for what
  // happened, as it has run by now: a post on a support thread went the
  // moment the person said yes, they were told "Doing it now.", and asked to
  // change a line that was already out.
  const what = require("./confirmation").yesTo(pending);
  const failed = approved && require("./task-evidence").resultFailed({ content: JSON.stringify(result) });
  if (what === "send it") return approved ? (failed ? "It didn't send. I'm looking at why." : "Sent.") : "OK, I won't send it.";
  if (pending.outbound && pending.outbound.host) return approved ? "OK, carrying on." : `OK, nothing goes to ${pending.outbound.host}.`;
  return approved ? (failed ? "That didn't go through. I'm looking at why." : "Done.") : "OK, I won't do it.";
}

// Carry a paused agent on from where it stopped, with the person's answer, in
// the chat the task came from (its row), whichever chat the answer came from.
async function continueAgent(pending, saved, resumeMessages) {
  const { taskId, userId, goal, model, successCriteria } = pending;
  const { platform, chat_id: chatId } = saved;
  // Exclude the time the user spent deciding from the agent's run clock. Without
  // this, a slow confirmation makes the resumed agent time out the instant it
  // comes back, which reads to the user as "it timed out because I was too slow".
  const elapsedBeforePause = (pending.pausedAt || pending.createdAt) - pending.createdAt;
  const resumeState = {
    messages: resumeMessages,
    tools_used: pending.toolsUsed,
    created_at: new Date(Date.now() - elapsedBeforePause).toISOString(),
  };
  await updateTask(taskId, { status: "running", messages: resumeMessages, runtime: { ...(saved.runtime || {}), confirmation: null } });
  ctx.runWithInheritedContext(() => runAgent(taskId, userId, platform, chatId, goal, model, successCriteria, resumeState)).catch((err) => {
    console.error(`Agent ${taskId} resume crashed:`, err.message);
  });
}

async function runAgent(taskId, userId, platform, chatId, goal, model, successCriteria, resumeState = null) {
  const { supabase } = require("./db");
  const task = await taskLease.claim(supabase, "agent_tasks", taskId, userId);
  if (!task) return;
  // In a chat app, one message says what it is doing while it works (lib/task-line.js).
  await require("./task-line").start(taskId, platform, chatId, task.chat_line);
  const userStore = await UserStore.load(userId);
  const budget = makeBudget(task.runtime?.budget, userStore.profile?.settings?.agent_budget || {});
  team.growBudget(budget, task.runtime?.teamGrowth);
  if (resumeState?.created_at) budget.startedAt = new Date(resumeState.created_at).getTime();
  const controller = new AbortController();
  const leaseTimer = setInterval(() => taskLease.renew(supabase, "agent_tasks", taskId, task.lease_owner).catch(() => controller.abort()), 30000);
  try {
    return await ctx.runWithInheritedContext(async () => {
      swapToCloudStore(userStore, userId, chatId); ctx.activePlatform = platform;
      return withTaskRun({ userId, taskId, kind: "agent", leaseOwner: task.lease_owner, budget, signal: controller.signal }, async () => {
        const prepared = task.runtime?.prepared ? { criteria: task.success_criteria, tier: null }
          : await prepareTask(goal, userId, userStore, successCriteria || task.success_criteria, task.runtime?.request?.earlier, doneSoFar(task.runtime?.request?.messages));
        // Handed over from chat: the request as the conversation means it.
        if (prepared.goal) goal = prepared.goal;
        // Carrying on after the LLM's allowance ran out: the LLM chosen now,
        // which may be another the person switched to, not the one it began on.
        model = task.runtime?.allowance ? resolveUserModel(userId, task.runtime?.modelTier || "default", userStore)
          : prepared.tier ? resolveUserModel(userId, prepared.tier, userStore) : task.model;
        const runtime = { ...(task.runtime || {}), modelTier: prepared.tier || task.runtime?.modelTier || "default", prepared: true, budget: budgetSnapshot() };
        // A proper name for the report page, PDF and dashboard card, in place
        // of the request's first 70 characters; a name the person gave it on
        // the Agents tab stays.
        await updateTask(taskId, { model, success_criteria: prepared.criteria, runtime, ...(prepared.goal ? { goal } : {}), ...(prepared.title && !task.runtime?.named ? { title: prepared.title } : {}) });
        // A team made on the dashboard does its parts first; Closedhand then
        // leads with their findings in front of it.
        let teamBrief = null;
        if (!resumeState && Array.isArray(task.team) && task.team.length && runtime.teamSource === "dashboard" && !runtime.teamDone) {
          const started = Date.now();
          const out = await runDashboardTeam(task, userId, platform, chatId, goal, model, userStore);
          runtime.teamDone = true;
          runtime.teamMs = (runtime.teamMs || 0) + (Date.now() - started);
          if (out.growth) runtime.teamGrowth = Object.fromEntries(Object.keys(out.growth).map((key) => [key, (runtime.teamGrowth?.[key] || 0) + out.growth[key]]));
          await updateTask(taskId, { runtime: { ...runtime, budget: budgetSnapshot() }, messages: [] });
          teamBrief = [{ role: "user", content: `${goal}\n\n${team.TEAM_BRIEF}\n\n${JSON.stringify(out.results)}` }];
        }
        const state = resumeState || { messages: teamBrief || (task.messages?.length ? task.messages
          : runtime.request ? (runtime.request.chat ? require("./task-evidence").carriedMessages(runtime.request.chat) : handoverMessages(runtime.request)) : []), tools_used: task.tools_used,
          // Its clock as saved, which leaves out the time it waited for the person's answers.
          created_at: new Date(budget.startedAt).toISOString() };
        // Its name, for its live line in the web chat.
        const title = (prepared.title && !task.runtime?.named ? prepared.title : task.title) || null;
        try { return await runAgentLoop(taskId, userId, platform, chatId, goal, model, prepared.criteria, { ...state, runtime, title }); }
        catch (error) {
          if (error.code === "TASK_STOPPED" || controller.signal.aborted) return;
          if (error.code === "ALLOWANCE_USED") return pauseForAllowance(taskId, userId, platform, chatId, error);
          await require("./task-outcome").saveInterrupted("agent_tasks", taskId, error);
        }
      });
    });
  } catch (error) {
    if (error.code === "ALLOWANCE_USED") {
      await withTaskRun({ userId, taskId, leaseOwner: task.lease_owner, budget }, () => pauseForAllowance(taskId, userId, platform, chatId, error));
    } else if (error.code !== "TASK_STOPPED" && !controller.signal.aborted) {
      await withTaskRun({ userId, taskId, leaseOwner: task.lease_owner, budget }, () => require("./task-outcome").saveInterrupted("agent_tasks", taskId, error));
    }
  } finally {
    clearInterval(leaseTimer);
    const left = await getTask(taskId).catch(() => null);
    await require("./task-line").end(taskId, left?.delivery_status === "pending").catch(() => {});
    if (left?.completed_at) require("./browser-job").ended(userId, taskId, { asked: true });
    await taskLease.release(supabase, "agent_tasks", taskId, task.lease_owner);
  }
}

// A team made on the dashboard: as many at once as the person's LLM can take.
async function runDashboardTeam(task, userId, platform, chatId, goal, model, userStore) {
  const members = task.team.map((m) => ({ name: m.name, goal: m.job, acts: m.acts === true }));
  const after = await team.planTeam(goal, members, userId, userStore, model);
  const capacity = require("./llm-capacity");
  const k = capacity.key(userId, model);
  return team.runTeam(userId, platform, chatId, task.id, members.map((m) => ({ ...m, after: after[m.name] || [] })), model, {
    atOnce: (size) => capacity.atOnce(k, size),
    partLimits: team.TEAM_PART_LIMITS,
    runPart: runMapSub,
    previous: task.team,
    brief: await require("./projects").brief(userId, task.runtime?.projectId, "WORK", { files: false }),
  });
}

const SAME_CLOCK_MS = 30 * 60 * 1000;
async function jobBegan(taskId, now = Date.now()) {
  const task = await getTask(taskId).catch(() => null);
  const kept = Date.parse(task?.runtime?.began || "");
  if (kept && now - kept < SAME_CLOCK_MS && kept <= now) return new Date(kept);
  const began = new Date(now);
  if (task) await updateTask(taskId, { runtime: { ...(task.runtime || {}), began: began.toISOString() } }).catch(() => {});
  return began;
}

async function runAgentLoop(taskId, userId, platform, chatId, goal, model, successCriteria, resumeState = null) {
  console.log(`Agent ${taskId} ${resumeState ? "resuming" : "starting"}: model=${model}, goal ${peek(goal)}`);

  // Load user's own UserStore instance
  const userStore = await UserStore.load(userId);
  await warmUserMcp(userId);
  await require("./user-skills").warmUserSkills(userId).catch(e => console.error("User skills load error:", e.message));
  const agentTools = getAgentTools(userStore);
  const toolScope = createToolScope(agentTools, goal);
  // A task in a project works inside it, and so does each part it hands out.
  const projectId = resumeState?.runtime?.projectId;
  // When the job began, kept with it so the prompt reads the same each time
  // it carries on after a question (see buildAgentSystemPrompt). A job picked
  // up again much later takes the time afresh: its clock would be wrong, and
  // nothing of it is left in the provider's cache by then anyway.
  const began = await jobBegan(taskId);
  // A reply handed over from the chat carries on as the chat's own request
  // (lib/task-evidence.js carriedMessages), read from the provider's cache.
  const carried = resumeState?.runtime?.request?.chat || null;
  // The last draft this job made or changed, where it is and as the mailbox
  // read it back, shown under its answer with its review page (lib/draft-review.js).
  let shownDraft = resumeState?.runtime?.shownDraft || null;
  const systemPrompt = carried ? carried.system
    : buildAgentSystemPrompt(goal, userStore, platform, { began }) + toolScope.catalog + await require("./projects").brief(userId, projectId, "TASK");

  // Resume where it left off. Every deploy restarts the bot, and this used to
  // begin again from the goal alone with all its work discarded, which is why a
  // task that spanned a couple of deploys appeared to take forever and reported
  // less elapsed time than the message before it.
  let messages = Array.isArray(resumeState?.messages) && resumeState.messages.length
    ? resumeState.messages
    : [{ role: "user", content: goal }];
  let toolCallCount = 0;
  let iteration = resumeState?.runtime?.iteration || 0;
  const toolsUsed = new Set(resumeState?.tools_used || []);
  // Driving the visible browser, the screen Watch shows: the line offers
  // Watch only then. Offered for any step on the sandbox computer, it opened
  // a tab left from an earlier task while this one read pages in the hidden
  // browser (2026-12-10).
  let watched = (resumeState?.tools_used || []).includes("sandbox_browse") && require("./browse-engine").engineNow(userId) === "visible";
  // Handed over by a chat turn that was working on the sandbox computer: its
  // line offers Watch from the start, not only after its own first step there.
  for (const m of messages || []) for (const b of Array.isArray(m?.content) ? m.content : []) if (b?.type === "tool_use" && /^sandbox_/.test(b.name || "")) toolsUsed.add(b.name);
  // Measured from when the TASK began, not this process, so a restart does not
  // make the agent claim it has been going for less time than it has.
  const startTime = resumeState?.created_at ? new Date(resumeState.created_at).getTime() : Date.now();
  // Verification state for this run. It used to be read off a `task` variable
  // that only ever existed in startAgent, so the first agent to reach the
  // verification step died with ReferenceError: task is not defined. These are
  // per-run counters, not persisted fields, so they belong here.
  const verification = resumeState?.runtime?.verification || { passed: false, attempts: 0 };
  let lastProgressAt = Date.now();  // the first ping waits too, rather than firing instantly
  // The web chat's live line while this runs (webapp index.html
  // agentLiveLine): sent as it starts and after every step, with when the
  // work began so its clock ticks there and the project it belongs to. Sent
  // only on the throttled progress pings, it first showed after ten steps
  // and two minutes, and the work looked stuck until then.
  const startedAt = new Date(startTime).toISOString();
  // waiting: it is over to them (a sign-in), so its mark stands still.
  // The web chat shows the one conversation, whichever app a task came from,
  // so its line there follows every step of every task. Sent only for the web
  // chat's own, a task from WhatsApp showed there by the poll alone, which
  // never changes a line's words: it said "Waiting for you to sign in" after
  // the sign-in and after the message was sent (2026-12-10).
  const showLive = (status, { waiting = false } = {}) => {
    require("./task-line").step(taskId, progressParts(status, 0).action);
    try {
      const { hasWebChatConnection, sendToUser } = require("./web-chat-ws");
      if (!hasWebChatConnection(userId)) return;
      // sandbox: it works on the sandbox computer, so the line offers Watch.
      // title: what the task is, above the step it is on, so the line reads
      // as a piece of work of its own, not as the reply.
      sendToUser(userId, { type: "agent_progress", taskId, title: resumeState?.title || null, action: progressParts(status, 0).action, startedAt, project: projectId || null, inPlace: !!resumeState?.runtime?.inPlace, sandbox: watched, waiting, content: liveLine(status, Date.now() - startTime) });
    } catch (_) { /* no open page, nothing to update */ }
  };
  // Taken up again (handed over from the chat, or after a yes or a sign-in),
  // it says the step it is on: "Getting started" there read as starting over,
  // and stayed until the next step finished (2026-12-08).
  const resumedFrom = lastToolCall(resumeState && resumeState.messages);
  showLive(resumedFrom ? describeAgentProgress(resumedFrom.name, 0, [], model, 0, resumedFrom.input) : "Getting started");
  let chatPings = 0, lastChatPingAt = startTime, lastStatus = "Working on it";
  let pageWritten = false; // by the stronger model, in this run
  let writeMs = WRITE_MS; // how long its answer is waited for
  let asidesReturned = false; // words not for the reader sent back once (lib/for-the-reader.js)
  let doubtsReturned = false; // a message sent back once, before they are asked
  const secondReturned = new Set(); // what it made and was about to make again, sent back once (lib/just-done.js)
  const whatFollows = require("./what-follows").forWork(); // what is known and missing from what it writes or makes
  let startedAsked = false; // asked once whether it needs anything read or done
  let typedAnswer = null; // an answer with an email typed out in it, sent back once to save it (lib/typed-email.js)
  const stillOnIt = async () => {
    // A chat app with the task's line (lib/task-line.js) sees it working there.
    if (platform === "web" || require("./task-line").has(taskId) || chatPings >= CHAT_STILL_MOST) return;
    const now = Date.now();
    if (now - lastChatPingAt < (chatPings ? CHAT_STILL_EVERY_MS : CHAT_STILL_FIRST_MS)) return;
    chatPings++; lastChatPingAt = now;
    await sendToPlatform(platform, chatId, stillWorking(lastStatus, now - startTime)).catch(() => {});
  };

  // Files already delivered this run. Seeded from any resumed transcript so a
  // restart mid-task does not restart the re-send loop this guards against.
  const deliveredFiles = successfulDeliveryKeys(messages, sendDeliveryKey);
  const uncertainFiles = require("./task-evidence").uncertainDeliveryKeys(messages, sendDeliveryKey);

  const stuckStreak = { sign: null, count: 0 };
  let allowanceNotes = 0;
  let retakes = 0;
  let teamMs = resumeState?.runtime?.teamMs || 0;
  // A job stops for a sign-in and asks in the chat it came from, with the page
  // open on the sandbox computer, and carries on when it sees the person signed
  // in there, or hears them say so (lib/sign-in-wall.js). wait: the site, its
  // address, whether it opened, and whether it is a sign-in page or a page of
  // the site that offers "Sign in" (signInPage).
  const mayAskSignIn = (currentTask, site) => platform !== "dashboard" && chatId !== "dashboard"
    && !(currentTask?.runtime?.signInAsked || []).includes(site);
  const pauseForSignIn = async (wait, currentTask, otherToolResults = []) => {
    const askedSignIn = currentTask?.runtime?.signInAsked || [];
    const openQuestions = require("./open-questions");
    // The same sign-in asked again in this chat (they said "try again") is
    // the same job: the older wait ends here, and its line with it. Left, its
    // line said "Waiting for you to sign in" beside work on another site
    // (2026-12-09). Any other question goes on waiting beside this one.
    const older = openQuestions.of(ctx, userId).find((q) => q.isAgent && q.taskId && q.taskId !== taskId && q.kind === "sign_in" && q.site === wait.site && String(q.chatId) === String(chatId));
    const again = !!older;
    const codesBy = await require("./sign-in-codes").waysHeard(userId).catch(() => []);
    const question = await require("./sign-in-wall").signInQuestion(wait.site, { ...wait, again, codesBy });
    if (again) {
      openQuestions.remove(ctx, userId, older);
      await dropConfirmation(older, "replaced").catch((e) => console.warn(`[sign-in] ${e.message}`));
      await require("./task-line").end(older.taskId).catch(() => {});
      try { require("./web-chat-ws").sendToUser(userId, { type: "agent_progress", taskId: older.taskId, done: true, quiet: true }); } catch (_) { /* no open page */ }
    }
    const waiting = openQuestions.add(ctx, userId, {
      isAgent: true, kind: "sign_in", site: wait.site, url: wait.url, taskId, userId, platform, chatId, goal, model, successCriteria,
      asked: { platform, at: Date.now(), text: question },
      messages, otherToolResults,
      toolsUsed: [...toolsUsed], createdAt: startTime + sleptMs(), pausedAt: Date.now(),
    });
    await updateTask(taskId, { status: "awaiting_confirmation", messages, tools_used: [...toolsUsed],
      runtime: { ...(currentTask.runtime || {}), budget: budgetSnapshot(), iteration, verification, signInAsked: [...askedSignIn, wait.site], confirmation: waiting } });
    await sendToPlatform(platform, chatId, question);
    // Its line stays, saying what it waits for (webapp/server.js waitingFor).
    showLive(`Waiting for you to sign in${wait.site ? ` to ${wait.site}` : ""}`, { waiting: true });
    console.log(`Agent ${taskId} paused for a sign-in (${wait.site || "a site"})`);
    // Seen signed in on the sandbox computer, it carries on without a "done".
    require("./sign-in-wall").watchSignIn(userId, taskId, async (pending) => {
      openQuestions.remove(ctx, userId, pending);
      const said = `You're signed in to ${pending.site || "the site"}, so I'm carrying on.`;
      // The conversation keeps it, in the person's own store, as a turn would.
      await acquireUserMutex(userId, async () => {
        swapToCloudStore(await UserStore.load(userId), userId, chatId);
        ctx.activePlatform = platform;
        try { require("./conversation").getConversation(userId).push({ role: "assistant", content: said }); require("./storage").saveStore(); }
        finally { syncAdapterBack(); cleanupUserContext(); }
      }).catch((e) => console.warn(`[sign-in] ${e.message}`));
      await sendToPlatform(platform, chatId, said).catch(() => {});
      console.log(`Agent ${taskId} saw the sign-in to ${pending.site || "a site"} and carries on`);
      await resumeAgentAfterConfirmation(pending, true, { seen: true });
    }, {
      // Its line says what it does with a code meanwhile: it said only
      // "Waiting for you to sign in" while it fetched one (2026-12-10).
      helped: (what, pending) => {
        const line = require("./sign-in-wall").codeStep(what, pending.site, require("./sign-in-codes").codeVia(pending));
        if (line) showLive(line, { waiting: true });
      },
    });
  };
  // Handed over by a chat turn that met a sign-in (lib/engine.js waitMet): the
  // job asks at once, from the page the turn stopped on. Left to the LLM, it
  // answered first, failed its check and browsed on, never waiting for the
  // person (2026-12-09).
  const handedSignIn = !iteration && resumeState?.runtime?.request ? require("./sign-in-wall").neededIn(messages) : null;
  if (handedSignIn) {
    const currentTask = await getTask(taskId);
    if (mayAskSignIn(currentTask, handedSignIn.site)) { await pauseForSignIn(handedSignIn, currentTask); return; }
  }
  while (iteration < MAX_ITERATIONS) {
    iteration++;
    // Said by time, at the start of each step: a slow model call or check
    // counts as much as a tool (stillOnIt above).
    await stillOnIt();

    // Timeout check
    if (Date.now() - startTime > AGENT_TIMEOUT_MS + teamMs + sleptMs()) {
      throw Object.assign(new Error("This task reached its time allowance."), { code: "TASK_BUDGET_EXCEEDED" });
    }

    // Check cancellation, and pick up steering notes: both ride the same
    // per-iteration row read, so mid-run "also check X" costs nothing extra.
    const currentTask = await getTask(taskId);
    const steeringNotes = Array.isArray(currentTask?.pending_notes) ? currentTask.pending_notes : [];
    if (currentTask && steeringNotes.length && currentTask.status !== "cancelled") {
      const noteText = steeringNotes.map((n) => n.note || String(n)).join("\n");
      const { supabase } = require("./db");
      messages.push({ role: "user", content: [{ type: "text", text: `The user corrected this task: ${noteText}. Apply this to the remaining work and final answer. Do not go on with a step it makes wrong; when it leaves something for them to choose, change nothing more and give them the choices as your answer.` }] });
      successCriteria = (await prepareTask(goal + "\nUser corrections: " + noteText, userId, userStore)).criteria;
      verification.passed = false; verification.attempts = 0;
      await updateTask(taskId, { messages, success_criteria: successCriteria });
      const { error: noteError } = await supabase.rpc("acknowledge_agent_notes", {
        p_task_id: taskId, p_user_id: userId, p_ids: { ids: steeringNotes.map(n => n.id || n.at || "") } });
      if (noteError) throw new Error("Could not acknowledge task corrections: " + noteError.message);
      await updateTask(taskId, { progress: [...(currentTask.progress || []), { text: "Taking your correction into account", time: new Date().toISOString() }] });

    }
    if (!currentTask || currentTask.status === "cancelled") {
      console.log(`Agent ${taskId} cancelled`);
      // The stop came from the dashboard or a cancel command; say so in the
      // chat the agent belongs to, or the user who pressed Stop is left
      // wondering whether it took.
      try {
        const stoppedTitle = currentTask?.title || (goal || "").split("\n")[0].substring(0, 60) || "the background task";
        await sendToPlatform(platform, chatId, `Stopped "${stoppedTitle}". No further steps will run.`);
      } catch (e) { /* the stop itself already succeeded */ }
      return;
    }

    await taskLease.renew(require("./db").supabase, "agent_tasks", taskId);
    await updateTask(taskId, { runtime: { ...(currentTask.runtime || {}), budget: budgetSnapshot(), iteration, verification, watched }, messages });

    // Call LLM API — NO mutex needed (only reads from agent's local messages)
    console.log(`Agent ${taskId} iteration ${iteration}: messages=${messages.length}`);
    const provider = userStore?.profile?.settings?.llm_provider;
    const request = (m) => (carried ? require("./task-evidence").carriedRequest(carried, toolScope, m) : toolScope.request(m));
    // A question handed over for careful thought (runtime.thought): its steps
    // only gather, quickly, with no long think first, since the stronger model
    // does the thinking when it writes the answer.
    const quickSteps = currentTask?.runtime?.thought && thinkerFor(userId, userStore, currentTask?.runtime);
    const { client: agentClient } = getUserLLMClient(userId, userStore);
    const response = await createAgentResponse(agentClient, {
      model,
      effort: quickSteps ? "fast" : currentTask?.runtime?.modelTier || "default",
      max_tokens: 4096,
      system: systemPrompt,
      ...request(messages),
    }, provider);
    // A task carried on from the chat reads the chat's cache and uses its
    // tools: both count for the conversation's kept list (lib/kept-tools.js).
    const carriedThread = carried && resumeState?.runtime?.request?.threadId;
    if (carriedThread) {
      const kept = require("./kept-tools");
      await kept.ready(userId, carriedThread);
      kept.used(userId, carriedThread, (response.content || []).filter((b) => b.type === "tool_use").map((b) => b.name));
      kept.save(userId, carriedThread).catch((e) => console.warn(`[kept-tools] ${e.message}`));
    }

    await taskLease.renew(require("./db").supabase, "agent_tasks", taskId);
    const afterModel = await getTask(taskId);
    if (afterModel?.pending_notes?.length) continue;
    let finalText = "", putRight = false; // putRight: this step's page call is the stronger model's already
    if (response.stop_reason !== "tool_use") {
      // Agent thinks it's done. Extract output, then verify.
      for (const block of response.content) {
        if (block.type === "text") finalText += block.text;
      }
      const unfinished = require("./task-model").unfinishedTurn(response, finalText);
      if (unfinished && retakes < 3) {
        retakes++;
        console.log(`Agent ${taskId} turn ended unfinished (${response.stop_reason}), asking for it again (${retakes}/3)`);
        require("./task-model").addNote(messages, unfinished);
        continue;
      }
      // The quick steps stopped having done nothing: asked once whether it needs
      // anything read or changed, before the long turn. Each small change to a
      // page was answered first without opening it, a minute and a half that
      // failed its check, and only then made (2026-12-21).
      if (quickSteps && !toolsUsed.size && !startedAsked) {
        startedAsked = true;
        console.log(`Agent ${taskId} had done nothing yet, asked whether it needs anything`);
        messages.push({ role: "assistant", content: response.content });
        require("./task-model").addNote(messages, "Nothing has been read, looked up or changed for this yet, beyond what the conversation above already holds. If it needs more than that, a page or draft of theirs changed for one, do it now with the tools. If it truly needs none, say what you would answer.");
        continue;
      }
      // The answer from the stronger model, where there is one, from all the
      // steps found; the steps' own answer stands if it can't give one.
      // Where it wrote the page, the page is the answer: what is said of it here is short.
      const writer = finalText.trim() && !pageWritten && typedAnswer === null ? thinkerFor(userId, userStore, currentTask?.runtime) : null;
      if (writer) {
        const started = Date.now();
        // It can think for two minutes with no step to show.
        lastStatus = "Thinking it through to write your answer";
        showLive(lastStatus);
        try {
          const asked = messages.map((m) => ({ ...m, content: Array.isArray(m.content) ? m.content.slice() : m.content }));
          // A page read and left as it was can be put right in this turn too.
          const pages = require("./page-writer");
          const change = quickSteps && toolsUsed.has("agent_report_read") ? toolScope.definition("agent_report_update") : null;
          require("./task-model").addNote(asked, `${change ? `${pages.PAGE_CHECK}\n` : ""}${FINAL_TURN}\n${finalText}`);
          const res = await createAgentResponse(writer.client, { model: writer.model, effort: "strong", max_tokens: 8000, system: systemPrompt, ...(change ? pages.onlyCalls(request(asked), [change]) : { ...request(asked), tool_choice: { type: "none" } }) }, provider, change ? { timeoutMs: THINK_MS } : { timeoutMs: writeMs, once: true });
          const calls = change && pages.pageCalls(res);
          if (calls) {
            console.log(`Agent ${taskId} page put right by the stronger model in ${Math.round((Date.now() - started) / 1000)}s`);
            response.content = calls; response.stop_reason = "tool_use"; pageWritten = putRight = true;
          }
          const written = calls ? "" : (res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
          if (!calls) console.log(`Agent ${taskId} answer from the stronger model in ${Math.round((Date.now() - started) / 1000)}s (${written.length} chars)`);
          if (written) { finalText = written; response.content = [{ type: "text", text: written }]; }
        } catch (e) {
          if (endsTask(e)) throw e;
          if (e.code === "MODEL_TIMEOUT") writeMs = WRITE_AGAIN_MS;
          console.log(`Agent ${taskId} answer not from the stronger model (${e.message}); the steps' own stands`);
        }
      }
    }
    if (response.stop_reason !== "tool_use") {
      // An email typed out in the answer is saved as a draft first, so it comes
      // with who it goes to and from, its files and its page. None saved after
      // all: the answer goes as it was first written.
      const typed = require("./typed-email");
      if (typedAnswer !== null) {
        if (typed.saysNothing(finalText) || !shownDraft && ![...toolsUsed].some((name) => require("./draft-shown").DRAFT_TOOLS.has(name))) { finalText = typedAnswer; response.content = [{ type: "text", text: typedAnswer }]; }
      } else if (typed.worthChecking({ answer: finalText, toolsUsed, has: toolScope.has }) && await typed.holdsEmail({ userId, store: userStore, asked: goal, answer: finalText })) {
        typedAnswer = finalText;
        console.log(`Agent ${taskId} answer has an email typed out in it: sent back to save it as a draft`);
        messages.push({ role: "assistant", content: response.content });
        require("./task-model").addNote(messages, typed.NOTE);
        continue;
      }
      messages.push({ role: "assistant", content: response.content });

      // An answer that asks the person to sign in to a site this job found
      // signed out (a page of the site's own offering "Sign in") waits for
      // them as a sign-in page does, the page open for them, rather than end
      // there: Instagram read as signed out while its cookie dialog hid the
      // form, and the job ended on "tell me when you're in", so it never saw
      // them sign in (2026-12-09).
      const signedOut = require("./signed-out");
      const out = signedOut.foundIn(messages);
      if (out && out.site && signedOut.asksToSignIn(finalText) && mayAskSignIn(currentTask, out.site)) {
        const engines = require("./browse-engine");
        if (out.url) engines.moveToVisible(userId, engines.hostOf(out.url));
        const opened = out.url ? await require("./sign-in-wall").openForPerson(userId, out.url) : false;
        await pauseForSignIn({ site: out.site, url: out.url || null, opened, signInPage: false }, currentTask);
        return;
      }

      let reportText = finalText;

      // Up to two checks. A failed one sends the job back to work on what is
      // missing; after the last, it does what is left or says why it can't
      // (verification.js retryNote), and that answer goes as it is.
      if (successCriteria && successCriteria.length > 0 && !verification.passed) {
        const verifyAttempts = verification.attempts;
        const MAX_VERIFY = 2;
        if (verifyAttempts < MAX_VERIFY) {
          try {
            const { verifyCompletion, retryNote } = require("./verification");
            const verdict = await verifyCompletion(goal, successCriteria, reportText, [...toolsUsed], userId, messages, userStore);
            console.log(`Agent ${taskId} verification attempt ${verifyAttempts + 1}: passed=${verdict.passed}`);
            verification.verdict = verdict;
            // A rewrite can fix the answer, not the world. When every claim in
            // it holds up and what is left needs the person's reply, another
            // attempt finds nothing new, so it goes out as it is, unfinished.
            if (!verdict.passed && verdict.status !== "unavailable" && verdict.retry !== false) {
              verification.attempts = verifyAttempts + 1;
              messages.push({ role: "user", content: [{ type: "text", text: retryNote(verification.attempts, MAX_VERIFY, verdict.feedback) }] });
              // The check's notes are Closedhand's own working: the person sees
              // only that the answer is being improved, never the notes.
              await updateTask(taskId, { progress: [...((currentTask?.progress) || []), { text: "Improving the answer before sending it", time: new Date().toISOString() }] });
              continue;
            }
            verification.passed = verdict.passed;
          } catch (e) {
            console.log(`Agent ${taskId} verification error: ${e.message}`);
            // Don't block on verification infra failures
          }
        }
      }

      const beforeCompletion = await getTask(taskId);
      if (beforeCompletion?.pending_notes?.length) continue;
      await updateTask(taskId, {
        status: verification.passed ? "completed" : "partial",
        delivery_status: "pending",
        error: verification.passed ? null : (verification.verdict?.feedback || "Completion is unverified"),
        runtime: { ...(currentTask.runtime || {}), budget: budgetSnapshot(), iteration, verification, ...(shownDraft ? { shownDraft } : {}) },
        result: reportText,
        messages,
        tools_used: [...toolsUsed],
        completed_at: new Date().toISOString(),
      });

      require("./task-delivery").deliverFinished();
      // A finished task that had to work out its method may leave a skill
      // behind (lib/skill-learning.js).
      if (verification.passed || !(successCriteria && successCriteria.length)) {
        setImmediate(() => require("./skill-learning").considerTask({ userId, store: userStore, platform, chatId, goal, messages, reply: reportText })
          .catch((e) => console.error("[skills] review failed:", e.message)));
      }
      return;
    }

    // A page of a question that needs careful thought: the stronger model's (lib/page-writer.js).
    if (quickSteps && !putRight && response.content.some(require("./page-writer").isPageCall)) {
      const started = Date.now();
      lastStatus = "Writing the page with care";
      showLive(lastStatus);
      // Should it give none, the chat model writes it, thinking in full: its
      // quick page alone ticked the wrong box in both of two tries.
      for (const [who, by] of [["the stronger model", { ...quickSteps, effort: "strong" }], ["the chat model, thinking in full", { client: agentClient, model, effort: "default" }]]) {
        try {
          const content = await require("./page-writer").written({ content: response.content, messages,
            // Only the calls that write a page: given every tool, it asked for
            // another look instead and wrote none (2026-12-21).
            ask: (m) => createAgentResponse(by.client, { model: by.model, effort: by.effort, max_tokens: 8000, system: systemPrompt, ...require("./page-writer").onlyCalls(request(m), require("./page-writer").PAGE_CALLS.map((n) => toolScope.definition(n)).filter(Boolean)) }, provider, { timeoutMs: THINK_MS }) });
          console.log(`Agent ${taskId} page ${content ? "from" : "not given by"} ${who} after ${Math.round((Date.now() - started) / 1000)}s`);
          if (content) { response.content = content; pageWritten = true; break; }
        } catch (e) {
          if (endsTask(e)) throw e;
          console.log(`Agent ${taskId} page not from ${who} (${e.message})`);
        }
      }
    }

    // Tool use — process each tool call inside the mutex
    messages.push({ role: "assistant", content: response.content });
    const toolResults = [];
    await updateTask(taskId, { messages, tools_used: [...toolsUsed] });
    let pendingSend = null;
    // What a held Send in the sandbox browser sends, kept out of the step
    // itself, which is saved with the run (its pictures are whole files).
    let pendingPreview = null;
    let signInWait = null;
    const prefetched = prefetchReads(response.content.filter(b => b.type !== "tool_use" || toolScope.has(b.name)), async b => {
      await taskLease.renew(require("./db").supabase, "agent_tasks", taskId);
      require("./task-model").countToolCall();
      return runRead(userId, platform, chatId, b.name, b.input);
    });

    for (const block of response.content) {
      if (block.type !== "tool_use") continue;
      if (!toolScope.has(block.name)) {
        toolResults.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: "Tool is unavailable to this task." }); continue;
      }


      await taskLease.renew(require("./db").supabase, "agent_tasks", taskId);
      if (!prefetched.has(block.id)) require("./task-model").countToolCall();
      toolCallCount++;
      toolsUsed.add(block.name);

      // Confirm-and-wait for outbound sends (unless the user turned confirmations
      // off). Hold the first send for the user's yes; refuse a second in the same
      // batch, since one confirmation authorises one send.
      const theirs = [...(currentTask?.runtime?.request?.earlier || []).map((m) => ({ role: m.who === "person" ? "user" : "assistant", content: m.said })), { role: "user", content: goal }, ...messages];
      const [notInIt, unsure, asides] = await Promise.all([
        whatFollows({ userId, block, kinds: require("./user-mcp").changeKinds(userId), store: userStore, conversation: theirs, messages, said: theirs.slice(0, -messages.length).filter((m) => m.role === "user").map((m) => m.content) }).catch(() => null),
        claimsCheck.draftDoubts?.({ userId, name: block.name, input: block.input, recent: messages.slice(-12), looked: messages }) || [],
        asidesReturned ? [] : require("./for-the-reader").asides({ userId, name: block.name, input: block.input, recent: [{ role: "user", content: goal }, ...messages.slice(-12)] }),
      ]);
      if (asides.length) {
        asidesReturned = true;
        console.log(`Agent ${taskId} ${block.name} sent back: ${asides.length} not for its reader`);
        toolResults.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: [require("./for-the-reader").takeOut(asides), ...(unsure.length ? [claimsCheck.sentBack(unsure)] : []), ...(notInIt ? [notInIt] : [])].join("\n\n") });
        continue;
      }
      const doubted = unsure.length > 0 && !doubtsReturned;
      if (doubted || notInIt) {
        if (doubted) {
          doubtsReturned = true;
          console.log(`Agent ${taskId} ${block.name} sent back to be put right: ${unsure.length} unsupported`);
        }
        toolResults.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: [doubted && claimsCheck.sentBack(unsure), notInIt].filter(Boolean).join("\n\n") });
        continue;
      }
      // A WhatsApp chat that cannot be found goes back to fix, never to the person.
      if (block.name === "whatsapp_send") {
        const chat = await require("./whatsapp-send").resolve(userId, block.input.to);
        if (chat.error) {
          toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: chat.error }), is_error: true });
          continue;
        }
        block._chatLabel = chat.label;
      }
      if (sendGate.sendsToOthers(block.name, block.input) && sendConfirmRequired(userStore)
          && !require("./self-send").sendsOnlyToSelf(block.name, block.input, userStore)) {
        // A reply on a thread holding the person's unsent draft goes back to
        // be made in that draft instead, before anyone is asked.
        const behind = await acquireUserMutex(userId, async () => {
          swapToCloudStore(await UserStore.load(userId), userId, chatId);
          try { return await require("./tools/handlers").draftLeftBehind(userId, block.name, block.input); } finally { cleanupUserContext(); }
        }).catch(() => null);
        if (behind) { toolResults.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: behind }); continue; }
        if (!pendingSend) { pendingSend = block; continue; }
        toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: "Not sent. Only one send is confirmed at a time. Raise this one on its own after the first is dealt with." }) });
        continue;
      }
      // Making again what they just said yes to goes back once, and a last
      // touch to it is not asked about, as in the chat (lib/just-done.js).
      const justDone = require("./just-done"), kinds = require("./user-mcp").changeKinds(userId);
      const madeAlready = justDone.again(block, messages, kinds);
      if (madeAlready && !secondReturned.has(madeAlready.block.id)) {
        secondReturned.add(madeAlready.block.id);
        console.log(`Agent ${taskId} ${block.name} turned back: it already made it (${madeAlready.block.name}).`);
        toolResults.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: justDone.sentBack(madeAlready) });
        continue;
      }
      const lastTouch = justDone.finishes(block, messages, kinds);
      // What asks first in the chat asks first here too: a change through a
      // service's API or the sandbox gateway, a calendar event deleted or
      // changed, a service disconnected (lib/confirm-card.js taskChangeCard).
      // Tasks once paused only for sends and payments, and one deleted
      // a person's Gmail draft through the gateway without asking.
      {
        // A calendar event moved as part of what they asked is not asked about.
        const card = lastTouch || await sendGate.askedQuietly({ userId, store: userStore, toolName: block.name, input: block.input || {}, said: goal }) ? null
          : await require("./confirm-card").plainTaskCard(block.name, block.input, { userId, store: userStore, conversation: messages });
        if (card) {
          const question = madeAlready ? justDone.secondOne(card) : card;
          if (!pendingSend) { pendingSend = block; pendingSend._spendCard = question; pendingSend._plain = true; continue; }
          if (pendingSend._plain) { (pendingSend._with = pendingSend._with || []).push({ block, question }); continue; }
          toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: "Not done. One action is put to the user at a time. Raise this one on its own after the first is dealt with." }) });
          continue;
        }
      }
      // A routine or repeating job left behind, a Wallet card typed into the
      // page that is open, and Delete, Post or the like pressed in a browser
      // ask here as they do in the chat (lib/send-gate.js).
      {
        const label = (ref) => spendGuard.refLabel(userId, ref);
        await spendGuard.nameTargets(userId, block.name, block.input);
        // The request a chat handed over is the person's own words; a goal
        // written for the job is not, so a routine it wants is asked about.
        const handed = currentTask?.runtime?.request;
        const before = handed?.earlier || [];
        let card = await sendGate.lastingAsk({ userId, store: userStore, toolName: block.name, input: block.input || {}, said: handed ? goal : "", settles: !!handed,
          earlier: before.filter((m) => m.who === "person").map((m) => m.said), lastAssistant: before.filter((m) => m.who !== "person").pop()?.said || "" });
        if (!card && !sendGate.browserSend(block.name, block.input, label, spendGuard.focusOf(userId)) && !spendGuard.spendIntent(block.name, { ...block.input, _userId: userId })) {
          const pressed = sendGate.browserAction(block.name, block.input, label);
          if (pressed && (pressed.always || sendConfirmRequired(userStore))) card = sendGate.browserActionCard(pressed, sendGate.siteNow(userId));
        }
        if (card) {
          if (!pendingSend) { pendingSend = block; pendingSend._spendCard = card; pendingSend._plain = true; continue; }
          if (pendingSend._plain) { (pendingSend._with = pendingSend._with || []).push({ block, question: card }); continue; }
          toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: "Not done. One action is put to the user at a time. Raise this one on its own after the first is dealt with." }) });
          continue;
        }
      }
      // A connected server's action that asks in the chat asks here too, and
      // so does Send pressed in a browser (lib/send-gate.js).
      {
        const userMcp = require("./user-mcp");
        let sendAt = sendConfirmRequired(userStore) ? sendGate.browserSend(block.name, block.input, (ref) => spendGuard.refLabel(userId, ref), spendGuard.focusOf(userId)) : null;
        // Send in the sandbox browser: the question shows what goes, read
        // from the page, and is not put again when the person already said
        // yes to exactly that (lib/send-preview.js).
        const preview = sendAt === "sandbox" ? await require("./send-preview").decide(userId, block.name, block.input, messages) : null;
        if (preview && preview.refuse) { toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: preview.refuse }) }); continue; }
        if (preview && preview.go) sendAt = null;
        const handover = sendGate.fileHandover(block.name, block.input, (id) => require("./attachments").madeName(userId, id));
        // A change on a plan they said yes to in the chat is not asked again (lib/plan-approval.js).
        const asked = !lastTouch && userMcp.isUserMcpTool(block.name) && userMcp.needsMcpConfirmation(userId, block.name) && !require("./plan-approval").take(userId, block.name) ? await userMcp.mcpQuestion(userId, block.name, block.input, { conversation: messages, store: userStore })
          : sendAt ? (preview && preview.question ? preview.question(false) : sendGate.browserSendCard(sendAt)) : handover ? sendGate.fileHandoverCard(handover, sendGate.siteNow(userId)) : null;
        const question = asked && madeAlready ? justDone.secondOne(asked) : asked;
        if (question) {
          if (!pendingSend) { pendingSend = block; pendingSend._spendCard = question; pendingSend._plain = !sendAt; pendingSend._sends = !!sendAt; pendingPreview = preview && preview.question ? preview : null; continue; }
          // More of a connected server's actions in the same step go on the
          // same card as the first, as they do in the chat
          // (lib/confirm-card.js): six events to delete are one question.
          if (pendingSend._plain && !sendAt) { (pendingSend._with = pendingSend._with || []).push({ block, question }); continue; }
          toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: "Not done. One action is put to the user at a time. Raise this one on its own after the first is dealt with." }) });
          continue;
        }
      }
      // Mail only to an address that came from somewhere (lib/recipient-guard.js).
      {
        const madeUp = await require("./recipient-guard").check(userId, block.name, block.input, messages);
        if (madeUp) {
          toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: madeUp }) });
          continue;
        }
      }
      // Money: a click that pays is held for the user's yes, like a send. Over
      // a limit it is refused outright; under the no-questions amount it runs.
      {
        const guardInput = { ...block.input, _userId: userId };
        const intent = spendGuard.spendIntent(block.name, guardInput);
        if (intent && spendGuard.saidNo(messages)) {
          toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: spendGuard.SAID_NO }) });
          continue;
        }
        if (intent) {
          const page = block.name === "sandbox_browse" ? await spendGuard.readCheckout(userId, intent.at, block.input) : spendGuard.lastPage(userId);
          const verdict = await spendGuard.assess({ userId, userStore, toolName: block.name, source: "agent", intent, page });
          if (verdict.action === "refuse") {
            toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: verdict.message }) });
            continue;
          }
          if (verdict.action === "ask") {
            if (!pendingSend) { pendingSend = block; pendingSend._spendCard = verdict.card; pendingSend._spendLedgerId = verdict.ledgerId; continue; }
            toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: "Not done. One purchase is confirmed at a time. Raise this one on its own after the first is dealt with." }) });
            continue;
          }
          block._spendLedgerId = verdict.ledgerId;
        }
      }
      // Something of theirs about to go somewhere plainly dangerous (lib/outbound-guard.js).
      {
        const ob = await outboundGuard.outboundCheck(block.name, block.input, userStore, { job: goal });
        if (ob) {
          if (!pendingSend) { pendingSend = block; pendingSend._spendCard = outboundGuard.card(ob); pendingSend._outbound = { host: ob.host }; continue; }
          toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: "Not done. One action is put to the user at a time. Raise this one on its own after the first is dealt with." }) });
          continue;
        }
      }
      // Defense in depth: refuse a raw mail send through the API proxy, which
      // would otherwise slip past the confirmation above. Force it through the
      // proper tool. Applies even when confirmations are off, so the model stops
      // hand-rolling MIME and uses gmail_send's attachment support. Raw draft
      // writes likewise go through the draft tools.
      const rawMail = sendGate.rawMailRefusal(block.name, block.input);
      if (rawMail) {
        toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: rawMail }) });
        continue;
      }
      const missingInputs = toolScope.missing(block.name, block.input);
      if (missingInputs) {
        toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: missingInputs }) });
        continue;
      }

      // agent_map runs its own sub-loop fleet and must not hold the user
      // mutex for the whole fan-out; each sub's tool calls take the mutex
      // per call, exactly like this loop's own calls below.
      if (block.name === "agent_map") {
        const teamStarted = Date.now();
        const { growth, ...mapOut } = await runAgentMap(userId, platform, chatId, taskId, block.input || {}, model,
          { brief: await require("./projects").brief(userId, projectId, "WORK", { files: false }) });
        // The team's time is not the lead's: it gets its own back.
        teamMs += Date.now() - teamStarted;
        const was = (await getTask(taskId))?.runtime || {};
        const grown = growth ? Object.fromEntries(Object.keys(growth).map((key) => [key, (was.teamGrowth?.[key] || 0) + growth[key]])) : was.teamGrowth;
        await updateTask(taskId, { runtime: { ...was, teamMs, ...(grown ? { teamGrowth: grown } : {}) } });
        toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify(mapOut) });
        continue;
      }

      // Execute tool inside per-user mutex (acquire, run, release)
      const runTool = () => acquireUserMutex(userId, async () => {
        await taskLease.renew(require("./db").supabase, "agent_tasks", taskId);
        // Swap in user context for this tool call
        const freshStore = await UserStore.load(userId);
        swapToCloudStore(freshStore, userId, chatId);
        ctx.activePlatform = platform;

        let toolResult;
        try {
          if (isInternalTool(block.name)) {
            const dupKey = sendDeliveryKey(block.name, block.input);
            if (dupKey && uncertainFiles.has(dupKey)) {
              toolResult = { error: "The previous delivery has no saved receipt. Do not send it again automatically; ask the user whether it arrived." };
            } else if (dupKey && deliveredFiles.has(dupKey)) {
              // Already delivered once this run. Refuse the resend and say so, or
              // the agent loops on the same file until it hits the step cap.
              const label = block.input.path || block.input.file_id || block.input.attachment_id || "that file";
              toolResult = { already_delivered: true, note: `"${label}" was already sent to the user earlier in this task. Do NOT send it again. Once every document the user actually asked for has been delivered once, stop and write your final summary.` };
            } else {
              console.log(`Agent ${taskId} tool: ${block.name}`);
              const input = { ...block.input, _userId: userId, _chatId: chatId };
              toolResult = await handleInternalTool(block.name, input);
              // Its card follows the task's answer, and the LLM is told so (lib/draft-review.js withCardNote).
              if (unsure.length && toolResult && toolResult.success) toolResult.still_unsure = claimsCheck.stillUnsure(unsure);
              const made = require("./draft-shown").madeBy(block.name, toolResult);
              if (made) { shownDraft = made; toolResult = require("./draft-review").withCardNote(toolResult); }
              if (block._spendLedgerId) await spendGuard.ledgerUpdate(block._spendLedgerId, { status: toolResult && toolResult.error ? "failed" : "completed" });
              // Record a successful delivery so the next identical send short-circuits.
              if (dupKey && !require("./task-evidence").resultFailed({ content: toolResult })) deliveredFiles.add(dupKey);

              // Location requests — agents can't prompt for location
              if (toolResult?._needs_location) {
                toolResult = { error: "This tool needs the user's location which isn't available to agents. Use a different approach." };
              }
            }
          } else {
            console.log(`Agent ${taskId} MCP tool: ${block.name}`);
            toolResult = await callMCPTool(block.name, block.input);
            toolResult = toolResult.isError ? { error: "Connected tool returned an error", content: toolResult.content } : toolResult.content || toolResult;
          }
        } catch (e) {
          toolResult = { error: `Tool error: ${e.message}` };
        }

        // Sync back and save
        syncAdapterBack();
        ctx.activeUserStore?.save().catch(() => {});
        cleanupUserContext();

        return toolResult;
      });
      // A step ends within the task's time allowance, and with its Stop: one
      // that waited for the sandbox computer and then read pages one by one
      // ran on past both, and the task never concluded (2026-12-09). Left, it
      // finishes on its own; the task goes on to its answer.
      // The line says each step as it starts, so a long one shows what it is
      // doing rather than the step before it.
      if (!require("./status-feed").isHidden(block.name)) {
        lastStatus = describeAgentProgress(block.name, toolCallCount, [...toolsUsed], model, Date.now() - startTime, block.input);
        showLive(lastStatus);
      }
      let result = await withinAllowance(async () => {
        const first = prefetched.has(block.id) ? await prefetched.get(block.id)
          : block.name === "get_tool_details" ? toolScope.describe(block.input?.tool_name)
          : await runTool();
        // The sandbox computer still being prepared: the task waits for it,
        // saying how far it has got on its line, and then does the step
        // (lib/sandbox.js), saying the step again.
        return require("./sandbox").afterPreparing(userId, first, () => { showLive(lastStatus); return runTool(); }, showLive);
      }, () => startTime + AGENT_TIMEOUT_MS + teamMs + sleptMs(), require("./task-model").currentTask()?.signal);

      // Same tag the chat executor uses, so error rates are measurable with
      // one log query instead of being invisible outside chat.
      if (result && result.error) console.log(`[tool-error] agent ${block.name}: ${String(result.error).substring(0, 200)}`);
      if (block.name === "sandbox_browse" && result && !result.error && require("./browse-engine").engineNow(userId) === "visible") watched = true;

      toolResults.push({
        type: "tool_result",
        tool_use_id: block.id,
        content: require("./tool-result-content").toolResultContent(result) || JSON.stringify(result),
      });
      if (result && result.sign_in_needed && !signInWait) signInWait = { site: result.sign_in_site || "", url: result.sign_in_url || null, opened: result.sign_in_opened !== false };

      await updateTask(taskId, { messages: [...messages, { role: "user", content: [...toolResults] }], tools_used: [...toolsUsed] });

      // Progress update. Fires on the interval, and also right after a document
      // is delivered, so the user knows more is still coming. WhatsApp has no
      // typing indicator (sendTyping is a no-op there), so silence after a file
      // reads as "finished". The min-gap throttle stops either from spamming, so
      // a burst of files yields at most one "still working" line per gap.
      const deliveredNow = !!sendDeliveryKey(block.name, block.input) && result && !result.error && !result.already_delivered;
      const sinceLastPing = Date.now() - lastProgressAt;
      if (((toolCallCount % PROGRESS_INTERVAL === 0) || deliveredNow) && sinceLastPing >= PROGRESS_MIN_GAP_MS) {
        lastProgressAt = Date.now();
        const friendlyStatus = deliveredNow
          ? "Sent that over. Still pulling the rest together, one moment."
          : describeAgentProgress(block.name, toolCallCount, [...toolsUsed], model, Date.now() - startTime, block.input);
        const progressEntry = { text: friendlyStatus, action: progressParts(friendlyStatus, 0).action, tool: block.name, count: toolCallCount, time: new Date().toISOString() };
        await updateTask(taskId, {
          progress: [...(currentTask?.progress || []), progressEntry],
          tools_used: [...toolsUsed],
          messages,
        });
        // The web chat's line moves with every step (showLive above), and so
        // does a chat app's (lib/task-line.js), below the file. Elsewhere it
        // hears by time (stillOnIt), and here only that a file was sent.
        if (platform !== "web" && deliveredNow && !require("./task-line").has(taskId)) await sendToPlatform(platform, chatId, friendlyStatus);
      }
    }

    // A message saying what nothing supports goes back to be put right, once,
    // before the person is asked (lib/claims-check.js). Never a draft: what it
    // says may be their own edit.
    if (pendingSend && !pendingSend._spendCard && !doubtsReturned && !sendGate.DRAFT_SEND_TOOLS.has(pendingSend.name)) {
      const doubts = (await claimsCheck.checkOutbound({ userId, kind: pendingSend.name === "whatsapp_send" ? "send a WhatsApp message" : "send an email", to: pendingSend._chatLabel || pendingSend.input.to, subject: pendingSend.input.subject, body: pendingSend.input.body, recent: messages.slice(-12), input: pendingSend.input, looked: messages }).catch(() => null))?.warnings || [];
      if (doubts.length) {
        doubtsReturned = true;
        console.log(`Agent ${taskId} ${pendingSend.name} sent back to be put right: ${doubts.length} unsupported`);
        toolResults.push({ type: "tool_result", tool_use_id: pendingSend.id, is_error: true, content: claimsCheck.sentBack(doubts) });
        pendingSend = null;
      }
    }

    if (pendingSend) {
      // Save the email as a Gmail draft first, so the user can open it and check
      // the real formatting and attachment before deciding. On "yes" that exact
      // draft is sent; on "no" it is binned. Runs in a mutex/context swap because
      // the pause sits outside the per-tool context.
      let draftId = null;
      // The claims check runs alongside the draft, not after it.
      const claimsPromise = pendingSend._spendCard ? null
        : claimsCheck.checkOutbound({ userId, kind: pendingSend.name === "whatsapp_send" ? "send a WhatsApp message" : "send an email", to: pendingSend._chatLabel || pendingSend.input.to, subject: pendingSend.input.subject, body: pendingSend.input.body, recent: messages.slice(-12), input: pendingSend.input, looked: messages });
      // A draft goes as it stands in Gmail: the card shows that, read live.
      if (!pendingSend._spendCard && sendGate.DRAFT_SEND_TOOLS.has(pendingSend.name)) {
        try {
          await acquireUserMutex(userId, async () => {
            const s = await UserStore.load(userId);
            swapToCloudStore(s, userId, chatId);
            ctx.activePlatform = platform;
            Object.assign(pendingSend.input, await require("./tools/handlers").describeDraft(pendingSend.name, pendingSend.input));
            cleanupUserContext();
          });
        } catch (_) { /* the card says what it was given */ }
      }
      if (!pendingSend._spendCard && /^(gmail_send|gmail_reply|outlook_send|outlook_reply|send_mail|reply_to_mail)$/.test(pendingSend.name)) {
        try {
          draftId = await acquireUserMutex(userId, async () => {
            const s = await UserStore.load(userId);
            swapToCloudStore(s, userId, chatId);
            ctx.activePlatform = platform;
            const d = await require("./tools/handlers").predraft(pendingSend.name, pendingSend.input);
            // The card names who the draft is addressed to, a reply's Cc included.
            if (d && !d.error) { if (d.to) pendingSend.input.to = d.to; if (d.cc) pendingSend.input.cc = d.cc; }
            cleanupUserContext();
            return d && !d.error ? d.draftId : null;
          });
        } catch (_) { draftId = null; }
      }
      // Park the run: save what to send plus everything needed to resume, ask the
      // user in chat, and stop here until they reply (handled in confirmation.js).
      const draftNote = draftId ? `\n\nIt's saved as a draft in ${require("./tools/handlers").predraftHome(pendingSend.name)} so you can open it and check the formatting and attachment before you decide.` : "";
      let claimsNote = "";
      if (claimsPromise) { try { claimsNote = claimsCheck.renderWarnings((await claimsPromise).warnings); } catch { /* none */ } }
      // The pictures that go with a Send come first, and the question says so.
      if (pendingPreview) pendingSend._spendCard = pendingPreview.question(await require("./send-preview").sendPictures(platform, chatId, pendingPreview.shown));
      const together = pendingSend._with ? [{ block: pendingSend, question: pendingSend._spendCard }, ...pendingSend._with] : null;
      let question = together ? require("./confirm-card").together(together.map((t) => t.question))
        : pendingSend._spendCard ? pendingSend._spendCard : sendGate.sendQuestion(pendingSend.name, pendingSend.input, pendingSend._chatLabel, [claimsNote, draftNote]);
      if (pendingSend._sends || [pendingSend, ...(pendingSend._with || []).map((w) => w.block)].some((b) => sendGate.sendsToOthers(b.name, b.input))) {
        const note = await sendGate.firstAskNote(userId, userStore);
        if (note) question += `\n\n${note}`;
      }
      // Waits beside any other question (lib/open-questions.js).
      const waiting = require("./open-questions").add(ctx, userId, {
        isAgent: true, taskId, userId, platform, chatId, goal, model, successCriteria,
        asked: { platform, at: Date.now(), text: String(question) },
        toolName: pendingSend.name, toolInput: pendingSend.input, toolUseId: pendingSend.id,
        isInternal: isInternalTool(pendingSend.name),
        // Every action on the card, in order, when it holds more than one.
        batch: together ? together.map((t) => ({ toolName: t.block.name, toolInput: t.block.input, toolUseId: t.block.id, isInternal: isInternalTool(t.block.name) })) : null,
        messages, otherToolResults: toolResults,
        toolsUsed: [...toolsUsed], createdAt: startTime + sleptMs(), pausedAt: Date.now(),
        draftId, sendAccount: pendingSend.input.account,
        spend: pendingSend._spendLedgerId ? { ledgerId: pendingSend._spendLedgerId } : null,
        outbound: pendingSend._outbound || null,
      });
      await updateTask(taskId, { status: "awaiting_confirmation", messages, tools_used: [...toolsUsed],
        runtime: { ...(currentTask.runtime || {}), budget: budgetSnapshot(), iteration, verification, confirmation: waiting } });
      await sendToPlatform(platform, chatId, question);
      console.log(`Agent ${taskId} paused for send confirmation (${pendingSend.name}, draft=${draftId ? "yes" : "no"})`);
      return;
    }

    // A sign-in page: the job stops and asks in the chat it came from, with the
    // page open on the sandbox computer (pauseForSignIn). Once a site per job;
    // a job the dashboard runs has no chat to ask in, so it says so in its answer.
    if (signInWait && mayAskSignIn(currentTask, signInWait.site)) {
      await pauseForSignIn(signInWait, currentTask, toolResults);
      return;
    }

    // The same failure, iteration after iteration, is not progress: after
    // three the model is told to stop that route and report; after six, to
    // answer now with what it has.
    const stuck = require("./stuck-tools").stuckNote(toolResults, stuckStreak);
    if (stuck) { toolResults.push({ type: "text", text: stuck }); console.log(`Agent ${taskId} stuck: ${stuckStreak.sign} x${stuckStreak.count}`); }
    // Told what is left of its time, work and steps (lib/task-model.js).
    const left = allowanceNote({ elapsedMs: Date.now() - startTime - teamMs - sleptMs(), timeoutMs: AGENT_TIMEOUT_MS, step: iteration, steps: MAX_ITERATIONS, told: allowanceNotes });
    if (left) { allowanceNotes = left.told; toolResults.push({ type: "text", text: left.note }); }
    messages.push({ role: "user", content: toolResults });

    // Save state to Supabase for restart resilience
    await updateTask(taskId, { messages, tools_used: [...toolsUsed] });
  }

  throw Object.assign(new Error("This task reached its step allowance."), { code: "TASK_BUDGET_EXCEEDED" });
}

// --- Cancel agent ---

async function cancelAgent(taskId) {
  await updateTask(taskId, {
    status: "cancelled",
    completed_at: new Date().toISOString(),
  });
  return { success: true };
}

// --- Resume agents on startup ---

async function resumeAgents() {
  const { supabase } = require("./db");
  const { data, error } = await supabase.from("agent_tasks").select("id,user_id,runtime").eq("status", "awaiting_confirmation");
  if (error) throw error;
  const { isLapsed } = require("./confirmation-lifetime");
  const openQuestions = require("./open-questions");
  // Each comes back, oldest first, beside the others (lib/open-questions.js).
  const asked = (row) => row.runtime?.confirmation?.asked?.at || row.runtime?.confirmation?.pausedAt || 0;
  for (const row of [...(data || [])].sort((a, b) => asked(a) - asked(b))) {
    const pending = row.runtime?.confirmation;
    // Only a question still within its day comes back to life after a restart.
    if (!pending || isLapsed(pending)) { await dropConfirmation({ isAgent: true, taskId: row.id }, pending ? "lapsed" : "unresumable"); continue; }
    openQuestions.add(ctx, row.user_id, pending);
  }
  await processPendingTasks();
}

// The question a paused agent asked will not be answered: record that on the
// task so it leaves the waiting list and is never revived.
async function dropConfirmation(pending, reason) {
  if (!pending?.isAgent || !pending.taskId) return;
  const saved = await getTask(pending.taskId).catch(() => null);
  if (!saved || saved.status !== "awaiting_confirmation") return;
  const { droppedNote } = require("./confirmation-lifetime");
  await updateTask(pending.taskId, { status: "cancelled", error: droppedNote(reason), completed_at: new Date().toISOString() });
  require("./browser-job").ended(saved.user_id, pending.taskId, { asked: true });
  console.log(`Agent ${pending.taskId} dropped its unanswered question (${reason})`);
}

// --- Pick up pending tasks created from the dashboard ---

// The LLM's allowance is used up (a daily cap, its credit, a spending cap,
// the month's fair use): nothing can run until it is back, so the task pauses
// with its work kept and says so once in its chat. It waits for as long as
// that takes, looking every half hour with a one-word call (a refused call
// costs nothing), and once the LLM answers it asks the person whether to
// finish it or whether it is no longer needed, never finishing on its own.
const ALLOWANCE_RETRY_MS = 30 * 60 * 1000;
const { allowanceWhy } = require("./task-delivery");
function taskName(task) { return task.title || String(task.goal || "").split("\n")[0].slice(0, 70); }
async function pauseForAllowance(taskId, userId, platform, chatId, error) {
  const task = await getTask(taskId);
  if (!task) return;
  const was = task.runtime?.allowance || null;
  const resetsAt = error.resetsAt && Date.parse(error.resetsAt) > Date.now() ? new Date(error.resetsAt).toISOString() : null;
  const nextTry = resetsAt || new Date(Date.now() + ALLOWANCE_RETRY_MS).toISOString();
  await updateTask(taskId, { status: "blocked", error: "The LLM said its allowance is used up.",
    runtime: { ...(task.runtime || {}), budget: require("./task-model").budgetSnapshot(), allowance: { since: was?.since || new Date().toISOString(), nextTry, resetsAt, told: true, back: false } } });
  if (was?.told || !chatId || !platform || platform === "dashboard") return;
  const store = await UserStore.load(userId);
  try { await sendToPlatform(platform, chatId, `I've paused "${taskName(task)}": ${allowanceWhy(store)}. What it has done so far is kept. When your LLM takes requests again, I'll ask whether you still want it finished.`); }
  catch (e) { console.error(`[allowance] could not say so for ${taskId}:`, e.message); }
}
// Before asking, one look at whether the job still makes sense, by the
// person's own LLM, from the date, what the job was for and what its agents
// found: finish it as it was, change it where something it depends on has
// passed but its aim stands, or drop it where it plainly has no point now.
// Only after a pause of half a day or more; when unsure, finish.
const RESUME_JUDGE_AFTER_MS = 12 * 60 * 60 * 1000;
async function judgeResume(task, store, client, model) {
  const a = task.runtime?.allowance || {};
  if (Date.now() - Date.parse(a.since || task.created_at) < RESUME_JUDGE_AFTER_MS) return { verdict: "finish" };
  const tz = require("./timezone").getUserTimezone(store);
  const at = (d) => new Date(d).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: tz });
  const members = Array.isArray(task.team) ? task.team : [];
  try {
    const res = await createAgentResponse(client, {
      model, max_tokens: 900, effort: "fast",
      system: "A job a person handed their assistant, Closedhand, paused partway when the LLM's allowance ran out. Decide whether finishing it still makes sense now. "
        + "finish: nothing it depends on has passed. "
        + "change: something it depends on has passed (a date, a deadline, a price) but what the person wanted could still be wanted at another time or with fresher information, such as a trip, a purchase, a comparison or research; say what to do instead, such as the same trip on new dates. "
        + "drop: it was tied to one occasion that is now over, such as a dinner booking for a date that has passed, a delivery that has arrived or a meeting that has happened, so redoing it would make no sense. "
        + "When unsure between change and drop, change; when unsure otherwise, finish. "
        + "Reply ONLY with JSON: {\"verdict\": \"finish\" | \"change\" | \"drop\", \"why\": \"for change or drop, one short sentence to the person on what has passed, e.g. The Kyoto dates (14 to 18 Mar) have passed.\", "
        + "\"offer\": \"for change, what to do instead, written to follow 'Shall I ', e.g. redo it for the same trip in April\", \"parts\": [{\"name\": \"<agent name>\", \"job\": \"<that agent's job rewritten for the change>\"}]}"
        + " Give parts only for change, and only for agents listed, rewriting each job that the change affects.",
      messages: [{ role: "user", content: `Now: ${at(Date.now())}\nAsked: ${at(task.created_at)}\nPaused: ${at(a.since || task.created_at)}\n\nThe job:\n${String(task.goal || "").slice(0, 3000)}`
        + (members.length ? `\n\nIts agents:\n${members.map((m) => `${m.name} (${m.status}): ${String(m.job || "").slice(0, 400)}${m.findings ? `\n  found: ${String(m.findings).slice(0, 300)}` : ""}`).join("\n")}` : "") }],
    }, store?.profile?.settings?.llm_provider, { purpose: "resume_check" });
    const text = (res.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    const v = JSON.parse(String(text).match(/\{[\s\S]*\}/)?.[0] || "{}");
    const why = String(v.why || "").trim().slice(0, 300);
    if (v.verdict === "drop" && why) return { verdict: "drop", why };
    if (v.verdict === "change" && why && String(v.offer || "").trim()) {
      const names = new Set(members.map((m) => m.name));
      const parts = (Array.isArray(v.parts) ? v.parts : []).map((p) => ({ name: String(p?.name || ""), job: String(p?.job || "").trim() })).filter((p) => names.has(p.name) && p.job);
      return { verdict: "change", why, offer: String(v.offer).trim().replace(/[.?!]+$/, "").slice(0, 300), parts };
    }
  } catch (e) { console.warn(`[allowance] could not look at ${task.id} before asking: ${e.message}`); }
  return { verdict: "finish" };
}
// The person agreed to a change (Closedhand's suggestion, or their own
// words): the agents whose jobs changed run again, the rest keep what they
// found, and Closedhand starts the job again with the change in front of it.
function changedTask(task, change) {
  const parts = change.parts || [];
  const team = Array.isArray(task.team) ? task.team.map((m) => {
    const now = parts.find((p) => p.name === m.name);
    return now && now.job !== m.job ? { ...m, job: now.job, status: "waiting", key: null, findings: null, error: null } : m;
  }) : task.team;
  return {
    status: "pending", messages: [], team,
    pending_notes: [...(task.pending_notes || []), resumeNote(task), { note: `The person agreed to change the job: ${change.offer}. Do it that way.`, time: new Date().toISOString() }],
    runtime: { ...(task.runtime || {}), teamDone: false, confirmation: null },
  };
}
// The person's own change, in their words: each agent's job rewritten for it
// by their LLM, for a team made on the dashboard (a team made in chat is
// planned again by Closedhand anyway).
async function partsForChange(task, words) {
  if (!Array.isArray(task.team) || !task.team.length || task.runtime?.teamSource !== "dashboard") return [];
  try {
    const store = await UserStore.load(task.user_id);
    const { client } = getUserLLMClient(task.user_id, store);
    const model = resolveUserModel(task.user_id, task.runtime?.modelTier || "default", store);
    const res = await createAgentResponse(client, { model, max_tokens: 900, effort: "fast",
      system: "Rewrite each agent's job for the change the person asked for. Keep a job as it is when the change does not touch it. Reply ONLY with JSON: {\"parts\": [{\"name\": \"<agent name>\", \"job\": \"<job>\"}]}",
      messages: [{ role: "user", content: `The change: ${words}\n\nThe agents:\n${task.team.map((m) => `${m.name}: ${m.job}`).join("\n")}` }] }, store?.profile?.settings?.llm_provider, { purpose: "resume_change" });
    const text = (res.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    const parts = JSON.parse(String(text).match(/\{[\s\S]*\}/)?.[0] || "{}").parts;
    return Array.isArray(parts) ? parts.map((p) => ({ name: String(p?.name || ""), job: String(p?.job || "").trim() })).filter((p) => p.job) : [];
  } catch (e) { console.warn(`[allowance] could not rewrite the agents of ${task.id}: ${e.message}`); return []; }
}
// Is a reply to "finish it?" about that job (a change to make) or a new
// message about something else? Asked of the person's LLM, briefly.
async function resumeReplyIsChange(userId, pending, reply) {
  try {
    const { client, model } = require("./llm").getInternalClient(userId, ctx.activeUserStore);
    const res = await require("./task-model").modelCall(client, { model, max_tokens: 5, effort: "fast",
      system: "You check one thing for a personal assistant. It asked the person a question about a job; reply yes if their message tells it how to change or carry on that job, no if the message is about something else. Reply with only yes or no.",
      messages: [{ role: "user", content: `The question: ${String(pending.asked?.text || "").slice(0, 800)}\n\nTheir message: ${String(reply).slice(0, 800)}` }] }, { purpose: "resume_reply", timeoutMs: 8000 });
    return /^\s*yes/i.test((res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join(""));
  } catch (_) { return false; }
}

// The LLM is answering again: ask before finishing. In the chat the task came
// from, as a yes or no (resumeAgentAfterConfirmation, kind "resume"); a task
// made on the dashboard shows Finish it on its card instead.
async function askToFinish(task, store, verdict = { verdict: "finish" }) {
  const a = task.runtime?.allowance || {};
  const since = new Date(a.since || task.created_at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: require("./timezone").getUserTimezone(store) });
  const chat = task.chat_id && task.platform && task.platform !== "dashboard";
  // Plainly pointless now: dropped, never deleted, so what it found stays
  // with the task, and the person is told why.
  if (verdict.verdict === "drop") {
    await updateTask(task.id, { status: "cancelled", error: `Dropped: ${verdict.why}`, completed_at: new Date().toISOString(),
      runtime: { ...(task.runtime || {}), allowance: { ...a, back: true, dropped: verdict.why } } });
    if (chat) await sendToPlatform(task.platform, task.chat_id, `I've dropped "${taskName(task)}": ${verdict.why} Ask me again if you still want it.`);
    return;
  }
  const change = verdict.verdict === "change" ? { why: verdict.why, offer: verdict.offer, parts: verdict.parts || [] } : null;
  if (!chat) {
    await updateTask(task.id, { runtime: { ...(task.runtime || {}), allowance: { ...a, back: true, change } } });
    return;
  }
  // Asked now, beside any other question waiting (lib/open-questions.js).
  const stopped = `"${taskName(task)}" stopped partway on ${since} when ${allowanceWhy(store).replace(/^your LLM provider says its allowance is used up$/, "its allowance ran out")}.`;
  const question = require("./confirm-card").shape({ title: "Your LLM is working again", lead: change ? `${stopped} ${change.why} Shall I ${change.offer}?` : `${stopped} Shall I finish it now, or is it no longer needed?`,
    reply: change ? `Reply "yes" to do that, or "no" to drop it. Or tell me what to change.` : `Reply "yes" to finish it, or "no" to drop it.` });
  const pending = { isAgent: true, kind: "resume", change, taskId: task.id, userId: task.user_id, platform: task.platform, chatId: task.chat_id,
    goal: task.goal, model: task.model, asked: { platform: task.platform, at: Date.now(), text: question }, createdAt: Date.parse(task.created_at), pausedAt: Date.now() };
  require("./open-questions").add(ctx, task.user_id, pending);
  await updateTask(task.id, { status: "awaiting_confirmation", runtime: { ...(task.runtime || {}), allowance: { ...a, back: true }, confirmation: pending } });
  await sendToPlatform(task.platform, task.chat_id, question);
}
// What a task carried on after a pause is told, so a job that waited a long
// time says so where something it depends on has passed.
function resumeNote(task) {
  const since = new Date(task.runtime?.allowance?.since || task.created_at).toISOString().slice(0, 10);
  return { note: `This was asked on ${since}. It paused when the LLM's allowance ran out, and the person has now said to finish it. If anything it depends on has passed or changed since (dates, prices, availability), say so plainly in the answer.`, time: new Date().toISOString() };
}
// Paused tasks whose time to look again has come: one tiny call to the LLM
// chosen now; when it answers, the person is asked.
async function retryPaused() {
  try {
    const { supabase } = require("./db");
    const { data, error } = await supabase.from("agent_tasks").select("*").eq("status", "blocked");
    if (error) throw error;
    for (const t of data || []) {
      const a = t.runtime?.allowance;
      if (!a || a.back || !(Date.parse(a.nextTry || "") <= Date.now())) continue;
      const store = await UserStore.load(t.user_id);
      try {
        const { client } = getUserLLMClient(t.user_id, store);
        const model = resolveUserModel(t.user_id, t.runtime?.modelTier || "default", store);
        await withTaskRun({ userId: t.user_id, taskId: t.id, kind: "allowance_check" }, () => createAgentResponse(client,
          { model, max_tokens: 5, messages: [{ role: "user", content: "Reply with OK." }] }, store?.profile?.settings?.llm_provider, { purpose: "allowance_check", timeoutMs: 30000 }));
      } catch (e) {
        // Still used up, or not answering: look again later.
        const { error: laterError } = await supabase.from("agent_tasks").update({ runtime: { ...(t.runtime || {}), allowance: { ...a, nextTry: new Date(Date.now() + ALLOWANCE_RETRY_MS).toISOString() } } }).eq("id", t.id).eq("status", "blocked");
        if (laterError) console.error(`[allowance] could not note ${t.id}:`, laterError.message);
        continue;
      }
      try {
        const { client } = getUserLLMClient(t.user_id, store);
        const verdict = await judgeResume(t, store, client, resolveUserModel(t.user_id, t.runtime?.modelTier || "default", store));
        await askToFinish(t, store, verdict);
      } catch (e) { console.error(`[allowance] could not ask about ${t.id}:`, e.message); }
    }
  } catch (e) { console.error("[allowance] paused tasks:", e.message); }
}
setInterval(retryPaused, 60000).unref();

async function processPendingTasks() {
  try {
    const { supabase } = require("./db");
    const pending = await taskLease.recoverable(supabase, "agent_tasks");

    for (const task of pending) {
      console.log(`Processing pending dashboard task ${task.id}: ${peek(task.goal)}`);

      const model = task.model;

      // runAgent atomically claims the pending row before preparation.

      // Fire and forget
      runAgent(task.id, task.user_id, task.platform, task.chat_id, task.goal, model, task.success_criteria).catch((err) => {
        console.error(`Dashboard agent ${task.id} crashed:`, err.message);
      });
    }
  } catch (e) {
    console.error("Failed to process pending tasks:", e.message);
  }
}

// The database is the cross-service wake-up channel. Claims also make this a restart recovery poll.
setInterval(processPendingTasks, 2000).unref();
// Whatever finishes delivers its own answer at once (deliverFinished is called
// where each is saved). This only tries again what could not be sent, and
// picks up what a restart left behind.
setInterval(() => require("./task-delivery").deliverFinished(), 20000).unref();

module.exports = {
  _withinAllowance: withinAllowance, buildAgentSystemPrompt, startAgent, cancelAgent, resumeAgents, processPendingTasks, resumeAgentAfterConfirmation, dropConfirmation, runMapSub, pauseForAllowance, retryPaused, askToFinish, judgeResume, changedTask, resumeReplyIsChange };

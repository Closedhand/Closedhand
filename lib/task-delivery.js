// Durable completion notices. An uncertain transport result is never auto-repeated;
// a send refused before anything left (the chat app reconnecting) waits and goes
// again once it is back, so an answer is never lost to a moment offline.
const { createHash } = require("crypto");
const { responsePresentation } = require("./response-presentation");
// Heads an answer that waited for its chat app, written here so it is always
// said: when it was finished, and why it comes now.
const LATE_MS = 10 * 60 * 1000;
const { APP_NAMES } = require("./one-chat");
function lateNote(row, platform, store, now = Date.now()) {
  const at = Date.parse(row.completed_at || "");
  if (!(now - at >= LATE_MS)) return "";
  const { eventWhen, getUserTimezone } = require("./timezone");
  return `_Finished ${eventWhen(new Date(at).toISOString(), getUserTimezone(store))}, while Closedhand couldn't reach ${APP_NAMES[platform] || "this chat"}._`;
}
async function deliverOnce(db, info, send) {
  const key = createHash("sha256").update(JSON.stringify([info.platform, info.chatId])).digest("hex");
  const { error: insertError } = await db.from("task_deliveries").insert({ task_table: info.table, task_id: info.id,
    user_id: info.userId, destination: key, platform: info.platform, chat_id: String(info.chatId), message: info.message });
  if (insertError && insertError.code !== "23505") throw insertError;
  // Supabase updates must precede filters.
  const update = fields => db.from("task_deliveries").update(fields).eq("task_table", info.table).eq("task_id", info.id).eq("destination", key);
  const { data, error } = await update({ status: "sending", updated_at: new Date().toISOString() }).eq("status", "pending").select();
  if (error) throw error;
  if (!data?.length) return;
  const message = info.late && insertError ? `${info.late}\n\n${data[0].message}` : data[0].message;
  let receipt;
  try {
    receipt = await send(info.platform, info.chatId, message);
    if (receipt?.error || receipt?.isError) throw new Error("Delivery returned an error");
  }
  catch (error) {
    const { error: saveError } = await update({ status: error.notSent ? "pending" : "uncertain", error: String(error.message).slice(0, 300) }).eq("status", "sending");
    if (saveError) throw saveError;
    return;
  }
  const { error: saveError } = await update({ status: "sent", receipt: receipt == null ? null : JSON.stringify(receipt), updated_at: new Date().toISOString() }).eq("status", "sending");
  if (saveError) throw saveError;
  return message;
}
// A task that ended with nothing to show says what it was, what stopped it in
// plain words, and how to start it again. "The details are on your dashboard"
// sent people looking for an explanation that was not there (failedNote). A
// routine on a schedule or set off by something tries again by itself, so it
// says that instead (goAgain).
function goAgain(row) {
  const config = row.runtime?.config || {};
  return (!row.automation_id || config.run_once ? null
    : config.trigger_type === "scheduled" ? "It will try again at its next scheduled time."
    : config.trigger_type === "event" ? "It will try again next time." : null) || `Say "try again" and I'll start it fresh.`;
}
function failedNote(row, store = null) {
  const config = row.runtime?.config || {};
  const asked = String((row.automation_id && config.name) || row.goal || row.task_prompt || "").split(/\n\[Picking up work/)[0].replace(/\s+/g, " ").trim();
  const what = asked.length > 90 ? asked.slice(0, 90).replace(/\s+\S*$/, "") + "…" : asked;
  return `I couldn't finish ${what ? `"${what}"` : "that"}: ${stopReason(row.error, store)}. ${goAgain(row)}`;
}
// The LLM's allowance was used up (lib/task-model.js): a paused task
// (lib/agents.js) and a routine's note say why in the same words.
const ALLOWANCE_USED = /LLM said its allowance is used up/i;
function allowanceWhy(store) {
  return require("./included-ai").inUse(store?.profile?.settings) ? `this month's use of ${require("./included-ai").llm({ llm: store?.profile?.settings?.included_ai?.name })} has reached its fair-use limit` : "your LLM provider says its allowance is used up";
}
// What stopped a task, in plain words. The clock and the work one task may do
// are separate limits, both called an allowance: a task stopped by its work
// allowance after four minutes was once told it ran out of time. The
// dashboard's couldNotFinish says the same.
function stopReason(error, store = null) {
  const text = String(error?.message ?? error ?? "");
  // The provider unavailable for now (502, 503, 504) is the connection too:
  // one such read "something went wrong partway through".
  return [502, 503, 504].includes(error?.status) || /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network/i.test(text) ? "the connection to the LLM provider kept dropping"
    : ALLOWANCE_USED.test(text) ? (store ? allowanceWhy(store) : "your LLM's allowance ran out")
    : /LLM kept asking to slow down/i.test(text) ? "your LLM kept asking it to slow down"
    : /time allowance|timed out|timeout/i.test(text) ? "it ran out of time"
    : /allowance|budget/i.test(text) ? "it reached the work allowance for one task"
    : /stopped|cancel/i.test(text) ? "it was stopped"
    : "something went wrong partway through";
}

// Chat carries more than this only as a shortened version (a safety net for
// an answer that came out too long; it never makes a report).
const REPORT_LENGTH = 3500;

// The page a run made with save_report, if it made one: a background agent's
// run or a saved agent's. Whether a run warranted a page was the run's
// judgement, made when its work was done.
async function reportFor(db, row, table = "agent_tasks") {
  const { data, error } = await db.from("reports").select("id").eq(table === "automation_runs" ? "automation_run_id" : "task_id", row.id).limit(1);
  if (error) { console.error("[task-delivery] report lookup failed:", error.message); return null; }
  return data?.[0]?.id || null;
}

// An answer nobody gets in a chat (a task set to answer only on the
// dashboard), or one too long for a chat, which gets a short version, is kept
// as the run's page: it is on Pages, and the chat links the page. A task's
// card leaves the Agents tab after a week; a page stays.
async function answerPage(db, row, table, report, destinations, store = null) {
  // A task's answer going nowhere else, or a job set for once (a task too)
  // sending only to the dashboard, is kept as a page.
  const onlyHere = !destinations.length && (table === "agent_tasks" || !!row.runtime?.config?.run_once);
  if (!report || !(onlyHere || report.length > REPORT_LENGTH)) return null;
  const title = table === "automation_runs" ? (row.runtime?.config || {}).name : row.title || row.goal;
  return require("./chat-tables").keepAsPage(row.user_id, report, { title, run: { table, id: row.id }, db, store,
    reason: onlyHere ? "A task's answer, kept only here" : "An answer too long for a chat" })
    .catch((e) => { console.error("[task-delivery] no page for the answer:", e.message); return null; });
}

// A run's answer with a table too big for a phone's picture, going to a chat
// app, is kept as the run's page with the table laid out
// (lib/chat-tables.js).
async function tablePage(row, table, report, destinations, store = null) {
  const tables = require("./chat-tables");
  if (!report || !tables.needsPage(report) || !destinations.some((d) => tables.CHAT_APPS.has(d.platform))) return null;
  const title = table === "automation_runs" ? (row.runtime?.config || {}).name : row.title || row.goal;
  return tables.keepAsPage(row.user_id, report, { title, run: { table, id: row.id }, copy: report.length <= REPORT_LENGTH, store })
    .catch((e) => { console.error("[task-delivery] no page for the table:", e.message); return null; });
}

async function reportDigest(report, platform, userId, store, reportId = null) {
  if (!report) return "I could not complete that task. The details are on your dashboard.";
  const links = require("./dashboard-links");
  const withReport = async (text, lead) => !reportId || new RegExp(`/page/${reportId}`).test(String(text)) ? text : text + "\n\n" + await links.reportLinkNotice(platform, reportId, lead);
  // Ordinary answers need no second model call; a chat app gets a table as
  // lines when it is sent (messaging.js).
  if (platform === "dashboard" || report.length <= REPORT_LENGTH) return withReport(report);
  let digest;
  try {
    const { client, model } = require("./llm").getInternalClient(userId, store);
    const response = await require("./agent-context").createAgentResponse(client, { model, max_tokens: 800,
      system: "Write a useful phone digest of the whole report. Preserve key findings, exact numbers, dates and unresolved outcomes. Lead with the answer; use short lists or labelled comparisons when helpful. Do not invent completed actions or omit important caveats.\n" + responsePresentation(platform),
      messages: [{ role: "user", content: report }] }, store?.profile?.settings?.llm_provider, { purpose: "delivery_digest", timeoutMs: 20000 });
    digest = require("./task-evidence").textOf(response.content).trim();
  } catch (error) { console.error("[task-delivery] digest unavailable:", error.code || "provider_error"); }
  // The chat carries the answer; the full version is the run's page, which
  // every answer too long for a chat gets (answerPage), or the dashboard card
  // when that page could not be made.
  const text = digest || report.slice(0, 2400) + (report.length > 2400 ? "\n[The rest continues at the link below.]" : "");
  return reportId ? withReport(text, "full") : text + "\n\n" + await links.agentLinkNotice(platform, "Full result");
}
async function destinationsFor(db, table, row) {
  if (table === "agent_tasks") return row.platform === "dashboard" ? [] : [{ platform: row.platform, chatId: row.chat_id }];
  const config = row.runtime?.config || {};
  const wants = config.output_destinations || ["chat_platforms"];
  // "Email" sends the results to the person's own inbox (lib/own-email.js),
  // named after the agent; "Dashboard only" sends nothing anywhere.
  const email = wants.includes("email") ? [{ platform: "own_email", chatId: String(config.name || "Your agent's results").slice(0, 120) }] : [];
  if (!wants.includes("chat_platforms")) return email;
  const { data: profile, error } = await db.from("profiles").select("settings").eq("id", row.user_id).single();
  if (error) throw error;
  const settings = profile?.settings || {};
  const selected = (settings.pulse_settings || {}).deliveryPlatforms || [];
  const { data: links, error: linkError } = await db.from("chat_links").select("platform, platform_user_id").eq("user_id", row.user_id);
  if (linkError) throw linkError;
  const destinations = selected.map(p => {
    const link = (links || []).find(l => l.platform === (typeof p === "string" ? p : p.platform));
    return link && { platform: link.platform, chatId: link.platform_user_id };
  }).filter(Boolean);
  if (!destinations.length && row.platform !== "dashboard" && row.chat_id !== "dashboard") destinations.push({ platform: row.platform, chatId: row.chat_id });
  if (config.output_urgent) for (const d of settings.pulse?.deliveryPlatforms || []) {
    if (d.platform && d.chatId) destinations.push(d);
  }
  return [...new Map([...destinations, ...email].map(d => [JSON.stringify([d.platform, String(d.chatId)]), d])).values()];
}
// An answer whose chat app was offline waits, out of the way of the others,
// and is tried again every half minute for a day.
const RETRY_WAITING_MS = 30000;
const WAIT_AT_MOST_MS = 24 * 60 * 60 * 1000;
let polling = false;
let askedAgain = false;
let retriedAt = 0;
async function deliverFinished() {
  // Asked while a pass is under way: an answer queued since then may be one
  // that pass has already looked past, so another pass follows it.
  if (polling) { askedAgain = true; return; }
  polling = true;
  try {
    const { supabase: db } = require("./db");
    if (Date.now() - retriedAt >= RETRY_WAITING_MS) {
      retriedAt = Date.now();
      for (const table of ["agent_tasks", "automation_runs"]) {
        const { error } = await db.from(table).update({ delivery_status: "pending" }).eq("delivery_status", "waiting");
        if (error) throw error;
      }
      await require("./task-line").sweep(db).catch((e) => console.error("[task-delivery] lines left:", e.message));
    }
    for (const table of ["agent_tasks", "automation_runs"]) {
      const { data: rows, error } = await db.from(table).select("*").eq("delivery_status", "pending").limit(10);
      if (error) throw error;
      for (const row of rows || []) {
        const destinations = await destinationsFor(db, table, row);
        // Context-sensitive transports need the same isolated user context as chat.
        await require("./context").runWithInheritedContext(async () => {
          const store = await require("../user-store").UserStore.load(row.user_id);
          require("./storage").swapToCloudStore(store, row.user_id, row.chat_id);
          const report = row.result || row.full_report;
          const reportId = await reportFor(db, row, table) || await tablePage(row, table, report, destinations, store) || await answerPage(db, row, table, report, destinations, store);
          // A routine or task in a project reports there: with its emoji, and
          // kept in the project's own conversation (lib/projects.js).
          const projectId = table === "automation_runs" ? (row.runtime?.config || {}).project_id : row.runtime?.projectId || null;
          const project = projectId ? (await require("./projects").warm(row.user_id)).find((p) => p.id === projectId && p.emoji) || null : null;
          // A step of a goal's plan, started by itself, says which step it is (lib/goal-steps.js).
          const opening = table === "agent_tasks" && row.runtime?.goalStep ? await require("./goal-steps").lead(row).catch(() => "") : "";
          // A routine whose LLM allowance is still used up from its last run
          // has already said so: it is said once, not at every run until it is back.
          const toldAlready = !report && row.automation_id && ALLOWANCE_USED.test(String(row.error || ""))
            && ALLOWANCE_USED.test(String((await db.from("automation_runs").select("error").eq("automation_id", row.automation_id).eq("user_id", row.user_id)
              .lt("created_at", row.created_at).order("created_at", { ascending: false }).limit(1)).data?.[0]?.error || ""));
          let sentText = null, sentVia = null;
          for (const dest of toldAlready ? [] : destinations) {
            require("./context").activePlatform = dest.platform;
            const { data: existing, error: existingError } = await db.from("task_deliveries").select("id")
              .eq("task_table", table).eq("task_id", row.id).eq("platform", dest.platform).eq("chat_id", String(dest.chatId)).limit(1);
            if (existingError) throw existingError;
            // Avoid paying to summarise a previously queued/delivered destination.
            const message = existing?.length ? "" : await require("./task-model").withTaskRun({ userId: row.user_id, taskId: row.id, kind: "delivery", budget: require("./task-model").makeBudget(row.runtime?.budget, store.profile?.settings?.agent_budget || {}) }, async () => {
              if (!report) return failedNote(row, store);
              return reportDigest(report, dest.platform, row.user_id, store, reportId);
            });
            const own = project && message && message.trimStart().startsWith(project.emoji) ? message.trimStart().slice(project.emoji.length).trimStart() : message;
            // A word in another script comes with its meaning (lib/term-meanings.js).
            const said = await require("./term-meanings").withMeanings(opening && own ? `${opening}\n\n${own}` : own, { userId: row.user_id });
            const marked = project && said ? `${project.emoji} ${said.trimStart()}` : said;
            // The web chat's live progress line for this task goes as the result
            // lands, whichever app it came from (lib/agents.js showLive).
            try { require("./web-chat-ws").sendToUser(String(row.user_id), { type: "agent_progress", taskId: row.id, done: true }); } catch (_) { /* no open page */ }
            // So does a chat app's (lib/task-line.js): the answer comes as a message of its own.
            if (table === "agent_tasks") await require("./task-line").gone(row).catch(() => {});
            // A draft the task made or changed follows, with its review page (lib/draft-review.js).
            // In parts, each starts with the project's emoji (lib/follow-on.js markEach).
            const inParts = (t) => (project && t ? require("./follow-on").markEach(require("./follow-on").withBreaks(t), project.emoji) : require("./follow-on").withBreaks(t));
            const shown = marked && report ? await require("./draft-review").withReview(inParts(marked), row.runtime?.shownDraft || null, { userId: row.user_id, platform: dest.platform, chatId: dest.chatId }) : inParts(marked);
            // Could not read something on a site they are signed out of: where to sign in follows (lib/signed-out.js).
            const signedIn = marked && report ? require("./signed-out").withSignInLine(shown, require("./signed-out").foundIn(row.messages)) : shown;
            // Sent to the sandbox computer: with its link (lib/signed-out.js).
            const withDraft = signedIn ? await require("./signed-out").withSandboxLink(signedIn) : signedIn;
            // Read in the browser on their Mac: said (lib/mac-read.js).
            const told = marked && report ? require("./mac-read").withMacLine(withDraft, row.messages) : withDraft;
            // As every message is sent (messaging.js), so the copy the
            // conversation keeps reads the same: kept with its em dashes, the
            // web chat's catch-up took it for one it had missed and showed the
            // answer a second time (2026-12-10).
            const asSent = told ? require("./stock-phrases").noStockPhrases(require("./plain-dashes").noEmDashes(told)) : told;
            const sent = await deliverOnce(db, { table, id: row.id, userId: row.user_id, ...dest, message: asSent, late: lateNote(row, dest.platform, store) }, require("./messaging").sendToPlatform);
            if (sent && !sentText) { sentText = sent; sentVia = dest.platform; }
            // The messages a reply handed this task (and what was added while
            // it ran) are answered now: marked so where they were sent.
            if (sent && dest.platform === "whatsapp_linked" && row.runtime?.request?.refs) {
              try { require("./platforms/whatsapp-linked").markAnswered(row.runtime.request.refs); } catch (_) { /* the answer went; the mark is a courtesy */ }
            }
          }
          // What the person was sent belongs in the conversation too: the
          // model then knows "those hotels" without a lookup, and reopening
          // the conversation shows the result. Under the user's lock, so a
          // reply being written at the same moment is not overwritten.
          // A routine something arriving set off keeps that item with its
          // message, as a Pulse nudge does (conversation.js aboutRecent); a
          // task keeps where it read the specifics its answer gives.
          const sources = table === "agent_tasks" && report ? require("./task-sources").sourcesFor(report, row.messages, row.goal) : [];
          const about = table === "automation_runs" && row.triggered_by === "event" && row.input_context
            ? [{ text: String(row.input_context).slice(0, 1500) }] : sources.length ? sources : null;
          // Asked in the main chat about a project, the answer is kept in both:
          // only in the project's, it was gone from the chat after a reload.
          // What it looked up stays with its answer for the messages that follow (lib/looked-up.js).
          if (sentText && table === "agent_tasks") require("./looked-up").note(row.user_id, sentText, row.messages, { timezone: require("./timezone").getUserTimezone(store) });
          const inPlace = !!(project && row.runtime?.inPlace);
          // What it answers, in the person's own words, kept with the answer and
          // filed for recall as any exchange is (lib/conversation.js). Filed only
          // when the chat itself answered, what took most work was never found again.
          const asked = table === "agent_tasks" && report ? String(row.runtime?.request?.goal || row.goal || "").slice(0, 2000) : "";
          if (sentText && project) await require("./projects").said(row.user_id, project, sentText, { copied: inPlace, asked });
          if (sentText && (!project || inPlace)) await require("./user-mutex").acquireUserMutex(row.user_id, async () => {
            const current = await require("../user-store").UserStore.load(row.user_id);
            // A task that ended without doing all it was asked leaves the next
            // step with them, so their answer is never taken for chat (lib/engine.js).
            const unfinished = table === "agent_tasks" && row.status !== "completed";
            current.conversations.push({ role: "assistant", content: sentText, ...(asked ? { asked } : {}), ...(sentVia ? { via: sentVia } : {}), ...(about ? { about } : {}), ...(unfinished ? { unfinished: true } : {}), ...(inPlace ? { filedTo: project.id, ts: new Date().toISOString() } : {}) });
            current.markDirty("conversations");
            await current.save();
            if (asked) require("./conversation").indexExchanges(row.user_id, current.activeThreadId, [{ asked, answered: sentText, at: new Date().toISOString() }])
              .catch((e) => console.warn(`[Conversation] a task's answer not filed: ${e.message}`));
          });
          // A step of a goal's plan done as a task (lib/goal-steps.js) is
          // ticked once its result is in.
          if (table === "agent_tasks" && row.runtime?.goalStep) await require("./goal-steps").ran(row).catch((e) => console.error("[task-delivery] step not ticked:", e.message));
        });
        const { data: receipts, error: receiptError } = await db.from("task_deliveries").select("status").eq("task_table", table).eq("task_id", row.id);
        if (receiptError) throw receiptError;
        const waited = Date.now() - new Date(row.completed_at || row.created_at || row.started_at || 0).getTime();
        const status = (receipts || []).every(r => r.status === "sent") ? "sent"
          : (receipts || []).some(r => r.status === "pending") && waited < WAIT_AT_MOST_MS ? "waiting" : "uncertain";
        const { error: doneError } = await db.from(table).update({ delivery_status: status }).eq("id", row.id).eq("delivery_status", "pending");
        if (doneError) throw doneError;
      }
    }
  } catch (error) { console.error("[task-delivery] recovery:", error.message); }
  finally {
    polling = false;
    if (askedAgain) { askedAgain = false; deliverFinished(); }
  }
}
module.exports = { deliverOnce, lateNote, reportDigest, deliverFinished, destinationsFor, failedNote, goAgain, stopReason, allowanceWhy, reportFor, answerPage };

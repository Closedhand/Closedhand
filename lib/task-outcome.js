const { textOf, evidenceFrom, CARRIED_ON } = require("./task-evidence");
const { stopReason } = require("./task-delivery");

const NOTHING = /\[\[nothing\]\]/gi;
const NOTHING_TO_TELL = "It ran and found nothing to tell you.";
const MAY_BE_NOTHING = " If the task says to stay silent when there is nothing to tell, and there is nothing, write only [[nothing]].";
// Someone who starts a run by hand is waiting for it: that one shows its
// steps in the chat and says when it found nothing.
const STARTED_BY_HAND = ["manual", "chat", "quick_run"];
// A routine's run on its timetable, or set off by something: it runs again by itself.
const byItself = (row) => !!row?.automation_id && !STARTED_BY_HAND.includes(row.triggered_by);

// What the routine's last run that was sent said, so a run that stopped
// early doesn't tell the person the same again.
async function lastTold(row) {
  const { data, error } = await require("./db").supabase.from("automation_runs").select("full_report")
    .eq("automation_id", row.automation_id).eq("user_id", row.user_id).eq("delivery_status", "sent")
    .lt("created_at", row.created_at).not("full_report", "is", null).neq("full_report", NOTHING_TO_TELL)
    .order("created_at", { ascending: false }).limit(1);
  if (error) console.warn(`[task-outcome] could not read the last run: ${error.message}`);
  return data?.[0]?.full_report || null;
}

// A task that ran out of time with nothing written yet still has its evidence:
// one small call, outside the exhausted budget and with no tools, turns that
// into the answer. Before this, a run that had gathered 81 sale records and
// never got to write them up failed with an empty result.
async function writeUpFromEvidence(row, evidence, error) {
  if (!evidence.length) return null;
  try {
    const { getInternalClient } = require("./llm");
    const { UserStore } = require("../user-store");
    const userStore = await UserStore.load(row.user_id);
    const { client, model } = getInternalClient(row.user_id, userStore);
    if (!client) return null;
    // The evidence is a list of tool calls and results; it goes in as JSON,
    // not as a template string, which turned every entry into "[object Object]".
    const shown = JSON.stringify(evidence, null, 1).slice(0, 60000);
    // A reply's goal is only the reply; the message it answered rides in the
    // request context, and without it the question itself is missing.
    const context = (row.runtime?.request?.context || []).map(m => `${m.role}: ${typeof m.content === "string" ? m.content : JSON.stringify(m.content)}`).join("\n").slice(0, 6000);
    // A routine that runs again by itself keeps to its own rules on when to
    // speak: one watching for a table once messaged that there was none.
    const told = byItself(row) ? await lastTold(row).catch(() => null) : null;
    const routine = !byItself(row) ? "" : ` This is a routine that runs again by itself: keep to what the task says about when to message and what to leave out.${told ? " Leave out what it has already told them, below." : ""} If the evidence covers everything the task asked it to check, or all but what it has already said it could not check, and`
      + ` there is nothing the task would message about, write only [[nothing]].${told ? `\n\nALREADY TOLD THEM:\n${told.slice(0, 3000)}` : ""}`;
    // Lead with what it confirmed. A write-up once listed every failed fetch
    // with its HTTP status and address, eight paragraphs of machinery for a
    // person who wanted five hotel prices. A task that was to make or change
    // something says whether it was made: one asked to put a different racket
    // into a photo reported the pixel ranges it had measured on the way.
    const prompt = `The task below stopped early (${stopReason(error)}). Write the final answer for the user now, from the evidence gathered and nothing else, at the question's size. If the task was to make or change something (a picture, a file, a message, a booking), say first, plainly, whether it was made or done, never the working steps, measurements or coordinates that went into it. Otherwise first what was found that answers it, with the figures and where they came from. Then, in one sentence, what could not be found, in plain words, never web addresses, error codes, page or step names; then, if there is one, one concrete way to get the rest (another kind of source, a narrower question). Plain sentences, no headings, and several options, dates or prices each on a line of their own, never strung through a sentence. If the evidence answers nothing, say so in a sentence and what it does show.${routine}\n\nTASK:\n${row.goal || row.runtime?.config?.task_prompt || ""}${context ? "\n\nWHAT THE USER WAS REPLYING TO AND SAID BEFORE:\n" + context : ""}\n\nEVIDENCE GATHERED (tool calls and their results, JSON):\n${shown}`;
    const ask = () => {
      let timer;
      return Promise.race([
        client.messages.create({ model, max_tokens: 2000, effort: "fast", messages: [{ role: "user", content: prompt }] }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("write-up timed out")), 60000); }),
      ]).finally(() => clearTimeout(timer));
    };
    // A dropped connection gets two more tries, as every other model call
    // does: a task stopped by its step allowance once ended with nothing
    // because this one call met a reset connection.
    const response = await ask().catch((error) => require("./sleep-watch").retryNetwork(error, ask, { pauses: [3000, 10000] }));
    const text = (response.content || []).filter(b => b.type === "text").map(b => b.text).join("\n").trim();
    return text || null;
  } catch (e) {
    console.warn(`[task-outcome] could not write up ${row.id}: ${e.message}`);
    return null;
  }
}

// The answer a stopped task wrote is its last turn that called no tools: the
// model thought it was finished. Text beside a tool call is only what it was
// about to do; a task once stopped with a full answer drafted and sent its
// last such line, a note that it still had to check its figures, instead.
// Nor is a line that is all in square brackets: that is one of Closedhand's own
// notes in the conversation, which a model once gave back as its answer.
function writtenAnswer(messages) {
  return [...messages].reverse().find(m => m.role === "assistant" && textOf(m.content).trim()
    && !/^\[[^\[\]]*\]$/.test(textOf(m.content).trim())
    && !(Array.isArray(m.content) && m.content.some(b => b.type === "tool_use"))) || null;
}

// The task's own turns, from the request on. A task carried on from a chat
// holds the conversation before it, and one stopped before it wrote anything
// once sent the message the person had replied to as its findings. Carried
// on, it starts with the chat's messages as sent, the request's last among
// them holding the note it was carried on with, so the request began as many
// messages before that note as it had. Found by its words, a request of "Ok
// go" (sent with the turn's context in front) matched an older "Ok good..."
// and a stopped task quoted a draft written before it as its findings.
function ownTurns(messages, goal, request) {
  let start = -1;
  const chat = request?.chat;
  if (chat) {
    const note = chat.note || CARRIED_ON;
    const at = messages.findIndex(m => m.role === "user" && textOf(m.content).includes(note));
    const asked = (request.messages || []).length;
    start = at >= 0 ? at - (asked - 1) : (chat.messages || []).length - asked;
    if (!(start > 0 && messages[start]?.role === "user")) start = -1;
  }
  if (start < 0 && goal) start = messages.findLastIndex(m => m.role === "user" && textOf(m.content).includes(goal));
  return start > 0 ? messages.slice(start) : messages;
}

async function saveInterrupted(table, id, error) {
  const { supabase } = require("./db");
  const { data: row, error: readError } = await supabase.from(table).select("*").eq("id", id).single();
  if (readError) throw readError;
  const messages = ownTurns(row?.messages || [], row?.goal, row?.runtime?.request);
  const evidence = evidenceFrom(messages, 12000);
  const answer = writtenAnswer(messages);
  let report = evidence.length && answer ? "This task stopped before completion. These written findings have not been fully checked.\n\n" + textOf(answer.content) : null;
  if (!report) {
    const written = await writeUpFromEvidence(row, evidence, error);
    if (written) report = `This stopped before it finished: ${stopReason(error)}. What it found:\n\n` + written;
  }
  // Unfinished, it says how to go again, as a task that failed outright does (lib/task-delivery.js failedNote).
  // A routine on a timetable that has nothing to tell stays silent, stopped or not.
  const silent = byItself(row) && !!report && report.search(NOTHING) !== -1;
  if (silent) report = NOTHING_TO_TELL;
  else if (report) report = `${report.replace(NOTHING, "").trim()}\n\n${require("./task-delivery").goAgain(row)}`;
  const runtime = { ...(row.runtime || {}), budget: require("./task-model").budgetSnapshot() };
  const status = report ? "partial" : "failed";
  const updates = { status, error: String(error.message).slice(0, 1000), runtime, completed_at: new Date().toISOString(), delivery_status: silent ? "sent" : "pending" };
  updates[table === "agent_tasks" ? "result" : "full_report"] = report;
  await require("./task-lease").update(supabase, table, id, updates);
  if (!silent) require("./task-delivery").deliverFinished();
  return { status, result: report, silent, error: error.message };
}
module.exports = { NOTHING, NOTHING_TO_TELL, MAY_BE_NOTHING, STARTED_BY_HAND, saveInterrupted, writtenAnswer, ownTurns, writeUpFromEvidence };

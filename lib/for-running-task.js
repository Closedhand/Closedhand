// A message about a task that is still running goes to that task. "18:30 will
// be too early, what options are there?" came while a task was moving a table
// to 18:30: it was handed to a new task, the first one finished the move two
// minutes later, and the new one, not knowing, said the booking was unchanged
// (2026-12-26). Asked beside the check for careful thought (lib/engine.js),
// only while a task is running, one short call to the support model. No
// answer, and the message is answered as any other.
const SYSTEM = "You check one thing for a personal assistant that has tasks running in the background. The person has just sent a message. Is it about one of those tasks: a correction or a change to it (another time, place or amount, something to add, skip or do differently), a fact that changes how it should be done, or a question whose answer it should settle before going on? Reply with that task's number only. Reply 0 when the message is about something else, only asks how a task is going, asks to stop or cancel one, is thanks or small talk, or when you are not sure.";

const question = ({ userMessage, lastAssistant = "", tasks }) => `Tasks running now:\n${tasks.map((t, i) => `${i + 1}. ${String(t.goal || t.title || "").replace(/\s+/g, " ").slice(0, 600)}`).join("\n")}\n\nAssistant's message before theirs: ${String(lastAssistant || "(none)").slice(-600)}\n\nPerson's message: ${String(userMessage).slice(0, 3000)}`;

// The running task this message is for, or null.
async function taskFor({ userId, store, userMessage, lastAssistant = "" }) {
  if (!String(userMessage || "").trim()) return null;
  try {
    const tasks = (await require("./agents-store").getActiveTasks(userId)).filter((t) => t.status === "running" || t.status === "pending");
    if (!tasks.length) return null;
    const { client, model } = require("./llm").getInternalClient(userId, store);
    const res = await require("./task-model").modelCall(client, { model, max_tokens: 5, effort: "fast", system: SYSTEM,
      messages: [{ role: "user", content: question({ userMessage, lastAssistant, tasks }) }] }, { purpose: "for-running-task", timeoutMs: 6000 });
    const n = /^\s*#?(\d+)\b/.exec(require("./model-wire").responseText(res) || "");
    return (n && tasks[Number(n[1]) - 1]) || null;
  } catch (e) {
    console.warn(`[for-running-task] ${e.message}`);
    return null;
  }
}

// Hands it over. The task reads it before its next step (lib/agents.js).
// What to say to the person, or null when the task had finished by then.
async function passOn(userId, task, userMessage) {
  const said = await require("./tools/handlers").handleInternalTool("agent_note", { _userId: userId, task_id: task.id, note: String(userMessage) });
  if (!said || said.error) return null;
  return `Got it. I've passed that to the job I'm on, and I'll answer here once it's taken it in.`;
}

module.exports = { taskFor, passOn, question, SYSTEM };

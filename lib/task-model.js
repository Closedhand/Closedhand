// Per-task accounting includes workers, preparation, retries and verification.
const { AsyncLocalStorage } = require("async_hooks");
const scope = new AsyncLocalStorage();
function makeBudget(saved = {}, limits = {}) {
  return { input: saved.input || 0, output: saved.output || 0, calls: saved.calls || 0,
    cachedRead: saved.cachedRead || 0, cachedWrite: saved.cachedWrite || 0, toolCalls: saved.toolCalls || 0,
    maxToolCalls: limits.tool_calls || 200, reservedInput: 0, reservedOutput: 0, startedAt: saved.startedAt || Date.now(),
    maxInput: limits.input_tokens || 2000000, maxOutput: limits.output_tokens || 100000,
    durationMs: limits.duration_ms || 15 * 60 * 1000 };
}
// Time the computer slept is given back to every task under way: one was cut
// short at its last step by a quarter of an hour with the lid closed
// (2026-12-29).
const live = new Map(); // budget -> how many runs hold it
require("./sleep-watch").onWake((gap) => { for (const b of live.keys()) { b.startedAt += gap; b.sleptMs = (b.sleptMs || 0) + gap; } });
function sleptMs() {
  require("./sleep-watch").check();
  return scope.getStore()?.budget?.sleptMs || 0;
}
function withTaskRun(meta, fn) {
  const parent = scope.getStore();
  const budget = meta.budget || parent?.budget || makeBudget();
  live.set(budget, (live.get(budget) || 0) + 1);
  const over = () => { const n = live.get(budget) - 1; if (n > 0) live.set(budget, n); else live.delete(budget); };
  let out;
  try { out = scope.run({ ...parent, ...meta, budget }, fn); } catch (e) { over(); throw e; }
  if (typeof out?.then === "function") out.then(over, over); else over();
  return out;
}
function budgetSnapshot() {
  const b = scope.getStore()?.budget;
  return b ? { input: b.input, output: b.output, calls: b.calls, cachedRead: b.cachedRead, cachedWrite: b.cachedWrite, toolCalls: b.toolCalls, startedAt: b.startedAt } : {};
}
async function modelCall(client, params, options = {}) {
  return callPaced(client, params, options);
}
// Background work told to slow down (a per-minute limit, a spike, a busy
// moment) waits it out and asked again, as long as it asks or a little
// longer each time, so an agent never loses its work to it; the time spent
// waiting is given back to the task's time allowance. A reply that never
// came while others ran on the same model is a server working through a
// queue (a model on the computer itself): one fewer runs at once and it asks
// again. A used-up allowance is not waited for: it ends the call, named.
const WAIT_TOTAL_MS = 10 * 60 * 1000;
const WAIT_STEP_MS = 60 * 1000;
const WAIT_TRIES = 12;
async function callPaced(client, params, options = {}) {
  const capacity = require("./llm-capacity");
  const active = scope.getStore();
  const k = capacity.key(active?.userId, params.model);
  const estimated = Math.ceil(JSON.stringify([params.system, params.messages, params.tools]).length / 4);
  const onLimits = (limits) => capacity.observe(k, limits, estimated);
  // Only background work waits (options.pace, set by createAgentResponse):
  // a check inside a chat turn answers in seconds or not at all.
  if (!options.pace) return callOnce(client, params, { ...options, onLimits });
  let waited = 0; let askedAgain = false;
  for (let attempt = 0; ; attempt++) {
    try {
      return await callOnce(client, params, { ...options, onLimits });
    } catch (error) {
      if (error.allowance) {
        throw Object.assign(new Error("The LLM said its allowance is used up."), { code: "ALLOWANCE_USED", status: error.status, providerCode: error.code || null, resetsAt: error.resetsAt || null });
      }
      // Something else is ready to use in its place (options.once): neither
      // waited out nor asked again.
      if (options.once) throw error;
      const lost = error.code === "MODEL_TIMEOUT" || error.stalled;
      const queued = lost && capacity.running(k) > 1;
      // A reply that never came with nothing else on the model is one request
      // lost on the way: asked once more. A task once lost six minutes of work
      // to one such call, between calls that each answered in seconds.
      if (lost && !queued && !askedAgain && !active?.signal?.aborted) {
        askedAgain = true;
        console.log("[model] No reply in time; asking once more.");
        continue;
      }
      // A failure on the way (the provider unreachable or unavailable for
      // now) passes: waited out as a slow-down is, within the same ten
      // minutes, never the end of the task. One such, just after a call was
      // asked again, once ended a task half done.
      const passing = !lost && require("./sleep-watch").isNetworkError(error);
      if (!error.waitable && !queued && !passing) throw error;
      if (active?.signal?.aborted) throw error;
      if (!passing) capacity.refused(k);
      const pause = queued ? 0 : Math.min(WAIT_STEP_MS, error.retryAfterMs ?? Math.min(WAIT_STEP_MS, 2000 * 2 ** attempt) + Math.floor(Math.random() * 500));
      if (attempt >= WAIT_TRIES || waited + pause > WAIT_TOTAL_MS) {
        if (passing) throw error;
        throw Object.assign(new Error("The LLM kept asking to slow down."), { code: "PROVIDER_BUSY", status: error.status });
      }
      console.log(`[model] ${queued ? "No reply while others ran on this model; asking again with fewer at once" : passing ? `Provider not reached; trying again in ${Math.round(pause / 1000)}s` : `Provider asked to slow down; waiting ${Math.round(pause / 1000)}s`}.`);
      await pauseFor(pause, active?.signal);
      waited += pause;
      if (active?.budget) active.budget.startedAt += pause;
    }
  }
}
function pauseFor(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error("Task was stopped"), { code: "TASK_STOPPED" }));
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); reject(Object.assign(new Error("Task was stopped"), { code: "TASK_STOPPED" })); };
    signal?.addEventListener("abort", stop, { once: true });
  });
}
async function callOnce(client, params, options = {}) {
  require("./sleep-watch").check();
  const active = scope.getStore(); const b = active?.budget;
  const estimated = Math.ceil(JSON.stringify([params.system, params.messages, params.tools]).length / 4);
  const reservedOutput = params.max_tokens || 4096;
  const remaining = b ? b.durationMs - (Date.now() - b.startedAt) : Infinity;
  if (b && remaining <= 0) {
    throw Object.assign(new Error("This task reached its time allowance. Keep the findings gathered so far."), { code: "TASK_BUDGET_EXCEEDED" });
  }
  if (b && (b.input + b.reservedInput + estimated > b.maxInput || b.output + b.reservedOutput + reservedOutput > b.maxOutput)) {
    const error = new Error("This task reached its work allowance. Keep the findings gathered so far.");
    error.code = "TASK_BUDGET_EXCEEDED"; throw error;
  }
  if (b) { b.reservedInput += estimated; b.reservedOutput += reservedOutput; }
  const controller = new AbortController();
  let cancelRequest;
  const abort = () => { controller.abort(); cancelRequest?.(Object.assign(new Error("Task was stopped"), { code: "TASK_STOPPED" })); };
  if (active?.signal?.aborted) controller.abort();
  active?.signal?.addEventListener("abort", abort, { once: true });
  const started = Date.now(); let timer; let response; let failed = false; let refusedCall = false;
  try {
    return response = await Promise.race([
      new Promise((_, reject) => { cancelRequest = reject; if (active?.signal?.aborted) abort(); }),
      // Written out as it comes, so a call that never starts is told from one
      // still writing (lib/model-wire.js stallWatch); nothing is shown of it.
      client.messages.create(params, { signal: controller.signal, onLimits: options.onLimits, onText: () => {} }),
      new Promise((_, reject) => { timer = setTimeout(() => {
        controller.abort(); const error = new Error("Model request timed out"); error.code = "MODEL_TIMEOUT"; reject(error);
      }, Math.max(1, Math.min(options.timeoutMs || 180000, remaining))); }),
    ]);
  } catch (error) {
    // A network failure gets two more tries before the task gives up; a
    // stopped task or a request that already ran out of time does not.
    if (active?.signal?.aborted || error.code === "TASK_STOPPED" || error.code === "MODEL_TIMEOUT" || error.stalled) { failed = true; throw error; }
    try { return response = await require("./sleep-watch").retryNetwork(error, () => client.messages.create(params, { signal: controller.signal, onLimits: options.onLimits, onText: () => {} }), { pauses: [3000, 10000] }); }
    catch (again) { failed = true; refusedCall = !!(again.waitable || again.allowance); throw again; }
  }
  finally {
    clearTimeout(timer);
    active?.signal?.removeEventListener("abort", abort);
    const u = response?.usage || {};
    if (b) {
      b.reservedInput -= estimated; b.reservedOutput -= reservedOutput; b.calls++;
      // An interrupted request can still cost money. Reserve its estimated
      // input against the task allowance; do not pretend it was billed usage.
      b.cachedRead += u.cache_read_input_tokens || u.prompt_tokens_details?.cached_tokens || 0;
      b.cachedWrite += u.cache_creation_input_tokens || 0;
      // Input is what the provider read afresh, counted the same for every
      // provider. Anthropic counts cache reads apart from input_tokens;
      // OpenAI-style replies, and the ones model-wire converts, count them
      // inside. A task on DeepSeek once spent its allowance on 2M tokens, 1.6M
      // of them cached, where the same work on Claude counts about 430K.
      const inside = u.input_includes_cache || u.prompt_tokens != null;
      const cachedInside = inside ? (u.cache_read_input_tokens || u.prompt_tokens_details?.cached_tokens || 0) : 0;
      // A call the provider refused (slow down, allowance used up) read
      // nothing and is not billed, so it costs the allowance nothing.
      if (!refusedCall) {
        b.input += Math.max(0, (u.input_tokens ?? u.prompt_tokens ?? estimated) - cachedInside);
        b.output += u.output_tokens ?? u.completion_tokens ?? (failed ? reservedOutput : 0);
      }
    }
    if (active?.userId) {
      try {
        const { supabase } = require("./db");
        const { error } = await supabase.from("task_model_calls").insert({
          user_id: active.userId, task_id: active.taskId || null, kind: active.kind || "agent",
          purpose: options.purpose || active.purpose || "work", model: response?.model || params.model,
          input_tokens: u.input_tokens || u.prompt_tokens || 0, output_tokens: u.output_tokens || u.completion_tokens || 0,
          cache_read_tokens: u.cache_read_input_tokens || u.prompt_tokens_details?.cached_tokens || 0,
          cache_write_tokens: u.cache_creation_input_tokens || 0,
          reasoning_tokens: u.reasoning_tokens || 0, cost_usd_ticks: u.cost_in_usd_ticks ?? null, duration_ms: Date.now() - started,
          status: refusedCall ? "refused" : failed ? "failed_usage_unknown" : response?.usage ? "success" : "success_usage_unknown",
        });
        if (error) console.error("[task-metrics] write failed:", error.message);
        // Beside the chat's own line ("LLM API response"), so a job's cost
        // reads from the log as the chat's does.
        console.log(`[task-call] ${active.kind || "agent"} ${String(active.taskId || "").slice(0, 8)} ${options.purpose || active.purpose || "work"}: cache_read=${u.cache_read_input_tokens || u.prompt_tokens_details?.cached_tokens || 0}, cache_write=${u.cache_creation_input_tokens || 0}, input=${u.input_tokens || u.prompt_tokens || 0}, output=${u.output_tokens || u.completion_tokens || 0}`);
        if (active.leaseOwner) {
          const { error: checkpointError } = await supabase.rpc("checkpoint_task_budget", {
            p_table: active.kind === "automation" ? "automation_runs" : "agent_tasks", p_id: active.taskId,
            p_owner: active.leaseOwner, p_budget: budgetSnapshot() });
          if (checkpointError) console.error("[task-metrics] checkpoint failed:", checkpointError.message);
        }
      } catch (error) { console.error("[task-metrics] unavailable:", error.message); }
    }
  }
}
function countToolCall() {
  require("./sleep-watch").check();
  const active = scope.getStore(); const b = active?.budget;
  if (active?.signal?.aborted) throw Object.assign(new Error("Task was stopped"), { code: "TASK_STOPPED" });
  if (b && Date.now() - b.startedAt > b.durationMs) {
    throw Object.assign(new Error("This task reached its time allowance."), { code: "TASK_BUDGET_EXCEEDED" });
  }
  if (b && ++b.toolCalls > b.maxToolCalls) {
    throw Object.assign(new Error("This task reached its tool allowance."), { code: "TASK_BUDGET_EXCEEDED" });
  }
}
// How much of the work allowance is spent, 0 to 1: the largest of what it has
// read, written and called.
function workShare() {
  const b = scope.getStore()?.budget;
  return b ? Math.max(b.input / b.maxInput, b.output / b.maxOutput, b.toolCalls / b.maxToolCalls) : 0;
}
// Nothing told an agent how much time it had. Past the halfway mark it hears
// what is left once; near the end it is told to answer with what it has.
// Whichever runs out first counts, the clock, the work allowance or the
// steps: a task once spent its work allowance in four minutes, another its
// steps in nine, and a routine its last step on one date of fifteen, warned
// of none of them. Returns { told, note }, or null with nothing to say.
function allowanceNote({ elapsedMs, timeoutMs, step, steps, told = 0 }) {
  const time = elapsedMs / timeoutMs, work = workShare(), taken = step / steps;
  const share = Math.max(time, work, taken);
  const minutesLeft = Math.max(0, Math.round((timeoutMs - elapsedMs) / 60000)), stepsLeft = steps - step;
  const left = share === time ? `about ${minutesLeft} minute${minutesLeft === 1 ? "" : "s"} of your time allowance remain`
    : share === taken ? `${stepsLeft} step${stepsLeft === 1 ? "" : "s"} of your step allowance remain`
    : `about ${Math.max(0, Math.round((1 - work) * 100))}% of your work allowance remains`;
  if (share >= 0.85 && told < 2) return { told: 2, note: `Note from the system: ${left}. Make no more tool calls. Write the final answer now from what you have, and say what was not checked.` };
  if (share >= 0.6 && told < 1) return { told: 1, note: `Note from the system: ${left}. If the evidence already answers the question, write the answer now; spend what is left only on something that would change it, not on confirming it another way.` };
  return null;
}
// A turn that ends without a usable answer, cut off by the output limit even
// after more room or with nothing written, is not the end of the work. The
// loop asks for the step again with this note instead of passing nothing to
// the quality check as if it were a finished answer.
function unfinishedTurn(response, finalText) {
  if (response?.stop_reason === "max_tokens") return "Your last reply was cut off by the length limit before it was finished, so none of it was kept. Do that step again in smaller pieces: shorter code, fewer things in one tool call, or a long document written in parts.";
  if (!String(finalText || "").trim()) return "You stopped without writing anything. Write the complete answer now from what you have found.";
  return null;
}
// Adds a note for the model as the next user turn, joining the tool results
// already there rather than sending two user turns in a row.
function addNote(messages, text) {
  const last = messages[messages.length - 1];
  if (last?.role === "user" && Array.isArray(last.content)) last.content.push({ type: "text", text });
  else messages.push({ role: "user", content: [{ type: "text", text }] });
}
// Why a reply that should have been JSON could not be read, for the log:
// cut off at the output limit even with more room, or written as something
// else. Never its words, which come from the person's mail.
function unreadReason(response, text) {
  return response?.stop_reason === "max_tokens" ? "cut off at the output limit" : `not JSON (${String(text || "").length} characters)`;
}

// Work a run starts that outlives it (a watch for the person to sign in) is
// not that run: inside it, its writes were checked against a lease the run
// no longer held and refused, and a task seen signed in never carried on
// (2026-12-09).
function outsideTask(fn) { return scope.exit(fn); }
module.exports = { sleptMs, countToolCall, workShare, allowanceNote, makeBudget, withTaskRun, outsideTask, budgetSnapshot, modelCall, unreadReason, unfinishedTurn, addNote, currentTask: () => scope.getStore() };

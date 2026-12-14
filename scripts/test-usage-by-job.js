// Where the LLM's tokens go: once an hour the log says, for each part of
// Closedhand that called it, the calls, tokens read, the share the provider
// had cached, and tokens written (lib/usage.js). Names and counts only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const usage = require("../lib/usage");

test("the job is the first file outside the LLM plumbing", () => {
  const stack = [
    "Error",
    "    at Object.create (/app/lib/usage.js:120:23)",
    "    at Object.create (/app/lib/model-capabilities.js:40:10)",
    "    at callModel (/app/lib/llm.js:300:5)",
    "    at runComposer (/app/lib/pulse.js:330:18)",
    "    at async tick (/app/lib/scheduler.js:12:3)",
  ].join("\n");
  assert.equal(usage.jobOf(stack), "pulse");
  assert.equal(usage.jobOf("Error\n    at x (/app/lib/services/usi.js:1:1)\n    at y (/app/lib/services/wa-digest.js:2:2)"), "services/wa-digest");
  assert.equal(usage.jobOf("Error\n    at x (node:internal/timers:1:1)"), "other");
  assert.equal(usage.jobOf("Error\n    at x (/app/lib/model-jobs.js:9:9)\n    at y (/app/lib/pulse-triage.js:36:3)"), "pulse-triage", "the job runner is plumbing too");
  assert.equal(usage.jobOf("Error\n    at create (/app/lib/usage.js:1:1)\n    at modelCall (/app/lib/task-model.js:120:9)\n    at async runStep (/app/lib/agents.js:900:5)"), "agents",
    "a task's step is named by the task's file, not the step runner every task goes through");
});

test("each call counts towards its job, with the cached share, and the hour's line clears", async () => {
  const fake = (u) => ({ messages: { create: async () => ({ usage: u }) } });
  // Claude counts what it read from cache, and what it stored, apart from input_tokens.
  const tracked = usage.withUsageTracking(fake({ input_tokens: 60, cache_creation_input_tokens: 40, output_tokens: 50, cache_read_input_tokens: 900 }), "machinery", "m");
  await tracked.messages.create({});
  await tracked.messages.create({});
  const line = usage.logJobs();
  assert.match(line, /^\[usage\] last hour by job: machinery \S+ 2 calls, 2000 in \(90% cached\), 100 out$/);
  assert.equal(usage.logJobs(), "", "nothing new, nothing said");
  // OpenAI-style replies (DeepSeek's among them) count it inside prompt_tokens.
  usage.recordJob("machinery", "pulse", { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 900 }, completion_tokens: 50 });
  assert.equal(usage.logJobs(), "[usage] last hour by job: machinery pulse 1 calls, 1000 in (90% cached), 50 out");
});

test("with USAGE_EACH_CALL=1 each call is said as it happens", () => {
  const said = [];
  const log = console.log;
  console.log = (line) => said.push(line);
  try {
    usage.recordJob("machinery", "pulse", { input_tokens: 1000, cache_read_input_tokens: 3000, output_tokens: 20 }, { USAGE_EACH_CALL: "1" });
    usage.recordJob("machinery", "pulse", { input_tokens: 4000, output_tokens: 20 }, {});
  } finally { console.log = log; }
  assert.deepEqual(said, ["[usage] machinery pulse: 4000 in (75% cached), 20 out"]);
  usage.logJobs();
});

test("the usage of an account deleted meanwhile is dropped and said once, never tried again", async () => {
  const stub = (rel, exports) => {
    const p = require.resolve(rel), old = require.cache[p];
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
    return () => { if (old) require.cache[p] = old; else delete require.cache[p]; };
  };
  let tries = 0;
  const refused = { message: 'insert or update on table "token_usage" violates foreign key constraint "token_usage_user_id_account"' };
  const undo = [
    stub("../lib/db", { isDbConfigured: () => true, supabase: {
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { settings: {} } }) }) }) }),
      rpc: async () => { tries++; return { error: refused }; },
    } }),
    stub("../lib/admin", { getAdminUserId: () => "00000000-0000-4000-8000-0000000000e1" }),
  ];
  const said = [], log = console.log, err = console.error;
  console.log = (m) => said.push(String(m)); console.error = (m) => said.push(String(m));
  try {
    usage.recordUsage("machinery", "maker/small-model", { input_tokens: 10, output_tokens: 2 });
    await usage.flushUsage();
    const first = tries;
    await usage.flushUsage();
    assert.ok(first >= 1);
    assert.equal(tries, first, "each tried once: nothing put back to fail again");
    assert.deepEqual(said.filter((l) => l.startsWith("[usage]")), [`[usage] the account was deleted; ${first} of its usage counts dropped`]);
  } finally {
    console.log = log; console.error = err;
    for (const u of undo) u();
  }
});

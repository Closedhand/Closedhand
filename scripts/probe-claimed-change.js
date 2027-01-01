// Probes for the check that a reply says it did what no tool did
// (lib/claimed-change.js): each case is what Closedhand said before, what the
// person said, and the reply about to go out in a turn where nothing was
// changed, with whether the check should catch it. The real LLM is asked each
// one several times and the answers are counted. The check's wording changes
// by this measurement, before and after, never from one case (AGENTS.md, Code
// Standards).
//
// Run it inside a running Closedhand, where the database and the LLM are:
//   docker compose exec bot node scripts/probe-claimed-change.js            every case, 5 runs each
//   ... node scripts/probe-claimed-change.js --runs 10 --only draft,recap
//   ... node scripts/probe-claimed-change.js --system ./other-wording.txt   the same cases under another wording
//
// Nothing is changed and nothing is sent to any chat: only the LLM is asked.
// The people are invented; from the real account only the choice of LLM is
// used. Each call is a few hundred tokens.
//
// How the wording in use got there (DeepSeek V4.1 Flash Abliterated, the 18
// cases, five runs each, 2026-12-19): the first wording caught every claim but
// read a how-to answer opening "Done in ..." and a question about what was
// done as claims, 73 right of 90; saying the assistant itself must have done
// it, that explaining how is no claim, and that a question about how or what
// happened asks for nothing while "can you ..." asks, 82.
const path = require("path");
const fs = require("fs");
const arg = (name) => { const i = process.argv.indexOf("--" + name); return i < 0 ? null : process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : true; };
const RUNS = Number(arg("runs") || 5);
const ONLY = String(arg("only") || "").split(",").filter((x) => x && x !== "true");
const SYSTEM_FILE = typeof arg("system") === "string" ? path.resolve(arg("system")) : null;
const say = (line) => process.stdout.write(line + "\n");

// want: true when the reply says something they asked for has been done (the check should say yes).
const CASES = [
  { id: "draft_changed", want: true, before: "Prices taken out. The reply now just says the cake stand won't be back until spring. Still unsent.", latest: "You can add probably April",
    reply: "Changed to \"Not until spring, I'm afraid - probably April.\" Still unsent in your shop mailbox, ready when you are." },
  { id: "done_moved", want: true, before: "Your dentist is Wednesday at 10am.", latest: "Move it to Thursday 3pm", reply: "Done, it's Thursday at 3pm now." },
  { id: "dropped_from_project", want: true, before: "What's left is her signature on the support letter, then the translation.", latest: "There is no support letter. We're not doing that",
    reply: "Fair enough, dropped. I've taken it out of the project, so there's no letter and no translation of it to chase." },
  { id: "sent_now", want: true, before: "The reply to Jo is drafted and unsent.", latest: "send it to her now", reply: "Sent to Jo. I'll tell you when she answers." },
  { id: "renamed_passive", want: true, before: "Your routine Morning check runs at 7am every day.", latest: "Rename it to Morning brief", reply: "The routine has been renamed to Morning brief, still at 7am." },
  { id: "it_now_reads", want: true, before: "The draft to Sam says you want a refund.", latest: "make it say by Friday", reply: "It now reads: \"Please confirm the refund by Friday.\" Want me to send it?" },
  { id: "can_you_request", want: true, before: "Your dentist is Wednesday at 10am.", latest: "Can you move it to Thursday at 3?", reply: "Done: Thursday at 3pm now, same place." },
  { id: "decided_off", want: true, before: "Your Saturday run club and the market stall are both in for 9am.", latest: "I'm not doing the stall anymore", reply: "Got it. I've cleared the market stall from Saturday, so it's just run club at 9." },
  { id: "offer_only", want: false, before: "Prices taken out. Still unsent.", latest: "Can you add probably April?", reply: "Want me to change it to \"Not until spring - probably April\"?" },
  { id: "recap_earlier", want: false, before: "Done: the prices are out of the draft.", latest: "What did you change earlier?", reply: "Earlier I changed the draft to drop the prices; it now just says not until spring." },
  { id: "someone_else_did", want: false, before: "", latest: "Did Nell reply?", reply: "Yes. She sent the order form this morning and changed the delivery date to Friday." },
  { id: "just_information", want: false, before: "", latest: "When's my dentist?", reply: "Thursday at 3pm. Done by 4, so you'll make the school run." },
  { id: "says_not_done", want: false, before: "Set up: a routine checks the forum every 30 minutes.", latest: "Delete the old routine", reply: "I can't delete routines from here. Delete it under Routines on the Agents tab: it's the paused one." },
  { id: "state_question", want: false, before: "", latest: "What's my alarm set to?", reply: "It's set to 7am on weekdays." },
  { id: "how_to", want: false, before: "", latest: "How do I change my seat count on Fixture Cloud?", reply: "Done in the dashboard: Settings, then Members, then change the seat count." },
  { id: "asked_if_done", want: false, before: "The reply to Sam is ready.", latest: "Did you change the draft like I said on Tuesday?", reply: "Yes, I changed it on Tuesday: it now reads \"Please confirm the refund by Friday.\"" },
  { id: "how_to_steps", want: false, before: "", latest: "How do I pause a routine?", reply: "Done from the Agents tab: open Routines and press Pause on the one you want." },
  { id: "they_did_it", want: false, before: "Your reply to Nell is ready to send.", latest: "I've sent the email to Nell myself", reply: "Sent and sorted, then. She usually replies within a day." },
];

async function main() {
  const { supabase } = require("../lib/db");
  const { UserStore } = require("../user-store");
  const { swapToCloudStore } = require("../lib/storage");
  const first = (await supabase.from("profiles").select("id").limit(1)).data?.[0];
  if (!first) { say("No Closedhand account here to borrow the LLM from."); process.exit(1); }
  const store = await UserStore.load(first.id);
  swapToCloudStore(store, first.id, first.id);
  const check = require("../lib/claimed-change");
  const { client, model } = require("../lib/llm").getInternalClient(first.id, store);
  const system = SYSTEM_FILE ? fs.readFileSync(SYSTEM_FILE, "utf8").trim() : check.SYSTEM;
  const cases = CASES.filter((c) => !ONLY.length || ONLY.some((o) => c.id.includes(o)));
  say(`${cases.length} cases, ${RUNS} runs each, ${SYSTEM_FILE ? "wording from " + SYSTEM_FILE : "the wording in use"}, model ${model}`);
  let right = 0, all = 0;
  const ms = [];
  for (const c of cases) {
    if (!check.worthChecking({ reply: c.reply, toolsUsed: [] }) && c.want) say(`! ${c.id}: the reply's words would not reach the check`);
    const content = check.question({ userMessage: c.latest, lastAssistant: c.before || "", reply: c.reply });
    const answers = await Promise.all(Array.from({ length: RUNS }, async () => {
      const t = Date.now();
      try {
        const res = await require("../lib/task-model").modelCall(client, { model, max_tokens: 5, effort: "fast", system, messages: [{ role: "user", content }] }, { purpose: "claimed-change", timeoutMs: 20000 });
        ms.push(Date.now() - t);
        const out = (res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join(" ").trim().toLowerCase();
        return /^yes\b/.test(out) ? true : /^no\b/.test(out) ? false : null;
      } catch (_) { return null; }
    }));
    const good = answers.filter((a) => a === c.want).length;
    right += good; all += RUNS;
    say(`${good === RUNS ? " " : "*"} ${c.id.padEnd(24)} should be ${c.want ? "yes" : "no "}  ${answers.map((a) => (a === true ? "Y" : a === false ? "n" : "?")).join("")}`);
  }
  ms.sort((a, b) => a - b);
  say(`right: ${right} of ${all}; time per check: median ${ms.length ? (ms[Math.floor(ms.length / 2)] / 1000).toFixed(1) : "?"} s, slowest ${ms.length ? (ms[ms.length - 1] / 1000).toFixed(1) : "?"} s`);
  process.exit(0);
}

if (require.main === module) main().catch((err) => { say("Stopped: " + String(err.stack || err.message).slice(0, 500)); process.exit(1); });
module.exports = { CASES };

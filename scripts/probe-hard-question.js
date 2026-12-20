// Probes for the check that a message needs careful thought
// (lib/hard-question.js): each case is a message, invented, with whether the
// stronger model should take it. The real LLM is asked each one several times
// and the answers counted, with how long the check takes. The check's wording
// changes by this measurement, never from one case (AGENTS.md, Code Standards).
//
// Run it inside a running Closedhand, where the database and the LLM are:
//   docker compose exec bot node scripts/probe-hard-question.js            every case, 5 runs each
//   ... node scripts/probe-hard-question.js --runs 10 --only tax,thanks
//   ... node scripts/probe-hard-question.js --system ./other-wording.txt
//
// Nothing is changed and nothing is sent to any chat: only the LLM is asked.
const path = require("path");
const fs = require("fs");
const arg = (name) => { const i = process.argv.indexOf("--" + name); return i < 0 ? null : process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : true; };
const RUNS = Number(arg("runs") || 5);
const ONLY = String(arg("only") || "").split(",").filter((x) => x && x !== "true");
const SYSTEM_FILE = typeof arg("system") === "string" ? path.resolve(arg("system")) : null;
const say = (line) => process.stdout.write(line + "\n");

// want: true when the stronger model should answer it.
const CASES = [
  { id: "incorporate", want: true, latest: "I'm a sole trader on about £38k and my partner earns £14k. Should I incorporate next year or stay as I am? Walk me through it." },
  { id: "rent_rise", want: true, latest: "My landlord says he's putting the rent up 12% from next month, but our fixed term runs to March. Can he do that, and what should I say back?" },
  { id: "overpay_or_save", want: true, latest: "We've £20k saved, £180k left on a 4.9% fixed mortgage, and an easy-access account paying 5%. Overpay or keep saving? Think it through properly." },
  { id: "job_offers", want: true, latest: "Three offers: £52k fully remote, £60k three days a week in London with a 90 minute commute, or £48k plus equity at a startup. Time with the kids matters most. Which one and why?" },
  { id: "jet_lag_plan", want: true, latest: "I land in Tokyo on Saturday evening for a 9am meeting on Monday. How should I plan sleep and light to be sharp for it?" },
  { id: "visa_risk", want: true, latest: "Could the spouse visa be refused if I put myself down as unemployed while my wife supports me? What evidence would help?" },
  { id: "why_bill_up", want: true, latest: "Our electricity bill went from £90 to £160 a month though we use the same. Work out the likely reasons and what to check." },
  { id: "contract_clause", want: true, before: "Here's clause 9: the supplier may vary prices on 30 days' notice; the customer may terminate within 14 days of such notice without penalty.", latest: "So if they gave notice on the 1st and I only saw it on the 20th, am I stuck with the new price?" },
  { id: "plan_week", want: true, latest: "I've got the Hartley pitch Thursday, two school runs a day, a dentist Wednesday and I want three gym sessions in. Plan my week so nothing clashes and I'm not wrecked by Thursday." },
  { id: "compare_cars", want: true, latest: "Should we lease an electric car at £320 a month or keep our 2015 diesel? We do about 9,000 miles a year and can charge at home." },
  { id: "debug_spreadsheet", want: true, latest: "My budget sheet says I'm £400 over every month but my bank balance keeps going up. What could be wrong with how I set it up?" },
  { id: "negotiate", want: true, latest: "A buyer offered £410k on our house listed at £450k; similar ones sold for £430-440k. How should I respond to get the best price without losing them?" },
  { id: "thanks", want: false, before: "Done: the reminder is set for 7pm.", latest: "thanks!" },
  { id: "capital", want: false, latest: "What's the capital of Australia?" },
  { id: "find_email", want: false, latest: "Find the email from Fixture Bistro about Saturday's booking" },
  { id: "remind_me", want: false, latest: "Remind me to call Mum at 6" },
  { id: "weather", want: false, latest: "Will it rain in Hexley tomorrow?" },
  { id: "send_reply", want: false, before: "Your reply to Sam is drafted and unsent.", latest: "send it" },
  { id: "whats_on", want: false, latest: "What's on my calendar today?" },
  { id: "convert", want: false, latest: "How much is 250 euros in pounds?" },
  { id: "spell", want: false, latest: "How do you spell accommodation?" },
  { id: "move_meeting", want: false, latest: "Move my 3pm with Tess to 4" },
  { id: "short_fact", want: false, latest: "When does the clocks change in March?" },
  { id: "greeting", want: false, latest: "morning! anything I need to know today?" },
];

async function main() {
  const { supabase } = require("../lib/db");
  const { UserStore } = require("../user-store");
  const { swapToCloudStore } = require("../lib/storage");
  const first = (await supabase.from("profiles").select("id").limit(1)).data?.[0];
  if (!first) { say("No Closedhand account here to borrow the LLM from."); process.exit(1); }
  const store = await UserStore.load(first.id);
  swapToCloudStore(store, first.id, first.id);
  const check = require("../lib/hard-question");
  const { client, model } = require("../lib/llm").getInternalClient(first.id, store);
  const system = SYSTEM_FILE ? fs.readFileSync(SYSTEM_FILE, "utf8").trim() : check.SYSTEM;
  const cases = CASES.filter((c) => !ONLY.length || ONLY.some((o) => c.id.includes(o)));
  say(`${cases.length} cases, ${RUNS} runs each, ${SYSTEM_FILE ? "wording from " + SYSTEM_FILE : "the wording in use"}, model ${model}`);
  let right = 0, all = 0;
  const ms = [];
  for (const c of cases) {
    const content = check.question({ userMessage: c.latest, lastAssistant: c.before || "" });
    const answers = await Promise.all(Array.from({ length: RUNS }, async () => {
      const t = Date.now();
      try {
        const res = await require("../lib/task-model").modelCall(client, { model, max_tokens: 5, effort: "fast", system, messages: [{ role: "user", content }] }, { purpose: "hard-question", timeoutMs: 20000 });
        ms.push(Date.now() - t);
        const out = (res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join(" ").trim().toLowerCase();
        return /^yes\b/.test(out) ? true : /^no\b/.test(out) ? false : null;
      } catch (_) { return null; }
    }));
    const good = answers.filter((a) => a === c.want).length;
    right += good; all += RUNS;
    say(`${good === RUNS ? " " : "*"} ${c.id.padEnd(22)} should be ${c.want ? "yes" : "no "}  ${answers.map((a) => (a === true ? "Y" : a === false ? "n" : "?")).join("")}`);
  }
  ms.sort((a, b) => a - b);
  say(`right: ${right} of ${all}; time per check: median ${ms.length ? (ms[Math.floor(ms.length / 2)] / 1000).toFixed(1) : "?"} s, slowest ${ms.length ? (ms[ms.length - 1] / 1000).toFixed(1) : "?"} s`);
  process.exit(0);
}

if (require.main === module) main().catch((err) => { say("Stopped: " + String(err.stack || err.message).slice(0, 500)); process.exit(1); });
module.exports = { CASES };

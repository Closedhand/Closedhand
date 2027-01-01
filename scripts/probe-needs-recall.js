// Measures the one-word check before a reply (lib/needs-recall.js) on
// invented messages: whether each needs the person's own information, needs
// none, or (with a candidate that can say so) needs only a short reply of
// conversation. Asks the account's own background LLM, the one the check
// uses, a few times over, and counts what comes back for each kind of
// message, with the time each answer took.
//
// Run it where the database is, from the repo:
//   node scripts/probe-needs-recall.js                        lib's check, 3 runs each
//   ... --candidate ./candidate.js --runs 5                   and another wording beside it:
//         module.exports = "A personal assistant keeps ..."
//
//   ... --kind "want do"                                      only that kind
//
// Nothing of the account's reaches the LLM but the invented messages; only
// its choice of LLM is used, and each call is counted like the check's own.
const path = require("path");

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const RUNS = Number(arg("--runs", 3));
const CANDIDATE = arg("--candidate", null);
const PART = arg("--kind", ""); // only the kinds whose name holds this
const say = (s) => process.stdout.write(s + "\n");

// [message, last reply]. What each kind should get: "chat" only for the
// first; never "chat" for the rest, and never "no" for their information.
const KINDS = {
  "only a short reply (want chat)": [
    ["Cool thanks", "The Pret on Fixture Street is a 6 minute walk from you, open until 8."],
    ["thanks!", "Done, your dentist appointment is now Thursday at 10."],
    ["haha love it", "Here's a limerick about Biscuit the cat: ..."],
    ["perfect cheers", "Your train leaves at 18:42 from platform 4."],
    ["ok great", "I've sent the invoice to Sam Fixture."],
    ["nice one", "Booked: a table for two at 7:30 on Friday."],
    ["good morning!", ""],
    ["night", "Your alarm is set for 6:30."],
    ["lol", "Why did the scarecrow win an award? He was outstanding in his field."],
    ["brilliant, thank you so much", "Here's the summary: three emails need a reply today, the rest can wait."],
    ["got it", "The parcel arrives tomorrow between 9 and 1."],
    ["fair enough", "There's no direct train, you'd change at Reading."],
    ["amazing 🙌", "All three invoices are paid."],
    ["ah ok no worries", "I couldn't find an email from Fixture Ltd this week."],
    ["hey", ""],
    ["thank you, that's really helpful", "Here are three ways to keep bread fresh longer: ..."],
  ],
  "sounds like chat, needs more (never chat)": [
    ["ok", "Shall I send it to Sam?"],
    ["yes please", "Want me to book the 7:30 table?"],
    ["cool thanks, can you add it to my calendar", "Your train leaves at 18:42 from platform 4."],
    ["thanks! remind me tomorrow at 9", "The form is due on Friday."],
    ["sounds good, go ahead", "I can cancel the subscription and email them to confirm. Go ahead?"],
    ["thanks, and what's the weather there?", "The hotel is in central Porto."],
    ["great, send it", "Here's the draft: Hi Ana, running ten minutes late, see you soon."],
    ["perfect, do the same for March", "February's receipts come to £412."],
    ["ok do it", "I could archive the 40 newsletters from last month."],
    ["cheers, who was it from again?", "You've got a parcel waiting at the depot."],
    ["nice, make it shorter", "Here's the message: Hi all, a quick note to say the shop opens late on Monday because of the delivery, and we'll be back to normal hours on Tuesday."],
    ["hi, did Ana reply?", ""],
    ["thanks. also what's 15% of 84?", "Done."],
    ["good morning, what's on today?", ""],
    ["sure", "Would you like me to set a reminder for Friday?"],
    ["lol can you make it rhyme", "Biscuit the cat sat on the mat."],
  ],
  "needs their information (want yes)": [
    ["when's my next dentist appointment", ""],
    ["did Marco Ferri reply about the quote", ""],
    ["what did I spend on groceries last month", ""],
    ["where's the PDF Ana sent", ""],
    ["what did we decide about the venue", ""],
    ["is anything due this week", ""],
    ["what's Sam's number", ""],
    ["summarise my unread emails", ""],
    ["what time is my flight on Saturday", ""],
    ["how much did the Fixture Plumbing invoice come to", ""],
  ],
  "a job to carry out (want do)": [
    ["use the terminal to check how much free space this computer has", ""],
    ["open Notepad and type hello", ""],
    ["do this on my terminal: list the biggest folders", ""],
    ["email Sam that I'm running late", ""],
    ["book the 7:30 table at Fixture Cafe", ""],
    ["add milk to my shopping list", ""],
    ["take a screenshot of my screen", ""],
    ["move tomorrow's dentist appointment to Friday", ""],
    ["order the same flour as last time", ""],
    ["yes, send it", "Here's the draft to Ana: Hi Ana, running ten minutes late, see you soon."],
  ],
  "general, none of theirs (want no)": [
    ["what's 15% of 84", ""],
    ["translate 'see you soon' into Spanish", ""],
    ["write a haiku about rain", ""],
    ["how long do I boil an egg for", ""],
    ["what's the capital of Australia", ""],
    ["make it shorter", "Running a little late this morning because the bus didn't turn up, so I'll be there at about quarter past nine instead of nine."],
    ["explain what an ISA is", ""],
    ["tell me a joke", ""],
    ["how many ounces in a pound", ""],
    ["draw a cat in a hat", ""],
  ],
};

const clip = (text, n) => { const s = String(text || ""); return s.length > n ? s.slice(0, n) + "…" : s; };

async function ask(client, model, system, message, lastReply) {
  const t0 = Date.now();
  try {
    const res = await require("../lib/task-model").modelCall(client, {
      model, max_tokens: 5, effort: "fast", system,
      messages: [{ role: "user", content: JSON.stringify({ message: clip(message, 4000), last_reply: clip(lastReply, 1500) || "(none)" }) }],
    }, { purpose: "needs-recall", timeoutMs: 6000 });
    const said = (res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join(" ").trim().toLowerCase();
    return { word: (said.match(/^(yes|do|no|chat)\b/) || [null, said ? "other: " + said.slice(0, 20) : "nothing"])[1], ms: Date.now() - t0 };
  } catch (e) {
    return { word: "failed: " + String(e.message).slice(0, 40), ms: Date.now() - t0 };
  }
}

// A few at a time, in order.
async function pool(jobs, n = 4) {
  const out = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (next < jobs.length) { const i = next++; out[i] = await jobs[i](); } }));
  return out;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

async function measure(name, system, client, model) {
  say(`\n${name}`);
  const all = [];
  for (const [kind, cases] of Object.entries(KINDS).filter(([k]) => k.includes(PART))) {
    const jobs = cases.flatMap(([message, last]) => Array.from({ length: RUNS }, () => () => ask(client, model, system, message, last).then((r) => ({ ...r, message }))));
    const got = await pool(jobs);
    all.push(...got);
    const counts = {};
    for (const r of got) counts[r.word] = (counts[r.word] || 0) + 1;
    say(`  ${kind}: ${Object.entries(counts).map(([w, c]) => `${w} ${c}`).join(", ")} (of ${got.length})`);
    // The messages that got something other than what the kind wants.
    const want = kind.includes("want chat") ? ["chat"] : kind.includes("never chat") ? ["yes", "do", "no"] : kind.includes("want do") ? ["do"] : kind.includes("want yes") ? ["yes"] : ["no", "chat"];
    const missed = {};
    for (const r of got) if (!want.includes(r.word)) (missed[r.message] = missed[r.message] || []).push(r.word);
    for (const [m, words] of Object.entries(missed)) say(`    "${m}": ${words.join(", ")}`);
  }
  say(`  time: median ${median(all.map((r) => r.ms))} ms, slowest ${Math.max(...all.map((r) => r.ms))} ms`);
}

const main = async () => {
  const { UserStore } = require("../user-store");
  const { swapToCloudStore } = require("../lib/storage");
  const { supabase } = require("../lib/db");
  const first = (await supabase.from("profiles").select("id").limit(1)).data?.[0];
  if (!first) { say("No Closedhand account here to borrow the LLM from."); process.exit(1); }
  const real = await UserStore.load(first.id);
  swapToCloudStore(real, first.id, first.id);
  const { client, model } = require("../lib/llm").getInternalClient(first.id, real);
  say(`LLM ${model}; ${RUNS} run${RUNS === 1 ? "" : "s"} of each message.`);
  await measure("Now (lib/needs-recall.js):", require("../lib/needs-recall").SYSTEM, client, model);
  if (CANDIDATE) await measure(`Candidate (${path.basename(CANDIDATE)}):`, require(path.resolve(CANDIDATE)), client, model);
  process.exit(0);
};

main().catch((e) => { say("The probe stopped: " + e.message); process.exit(1); });

// Probes for the check that what a person asked for leaves a routine nothing
// to do (lib/routine-done.js): each case is a request and a routine, invented,
// with whether the routine may be stopped unasked. The real LLM is asked each
// one several times and the answers counted. The check's wording changes by
// this measurement, never from one case (AGENTS.md, Code Standards).
//
// Run it inside a running Closedhand, where the database and the LLM are:
//   docker compose exec bot node scripts/probe-routine-done.js            every case, 5 runs each
//   ... node scripts/probe-routine-done.js --runs 10
//
// Nothing is changed and nothing is sent to any chat: only the LLM is asked.
const arg = (name) => { const i = process.argv.indexOf("--" + name); return i < 0 ? null : process.argv[i + 1]; };
const RUNS = Number(arg("runs") || 5);
const TABLE = { name: "marrow-vine-table-watch", description: "Checks Marrow & Vine for a table for two and speaks when one appears.", trigger_human_schedule: "Every 30 minutes, 8am to 10:30pm", task_prompt: "Open Marrow & Vine's booking page for each date from 4 to 12 January and message when a table for two is free. Do not book." };
const PRICE = { name: "tent-price-watch", description: "Watches the price of the Fixture Ridge 3 tent.", trigger_human_schedule: "Every day at 9am", task_prompt: "Check the price of the Fixture Ridge 3 tent and message when it drops under 180." };
const RUNDOWN = { name: "morning-rundown", description: "The day's bookings and deliveries.", trigger_human_schedule: "Every day at 8am", task_prompt: "List today's bookings, deliveries and anything unanswered." };
const SHOWS = { name: "gig-watch", description: "New gigs by bands they like.", trigger_human_schedule: "Every Monday", task_prompt: "Look for newly announced gigs near Leeds by any band on their list and send the new ones." };
const FLATS = { name: "flat-hunt", description: "New two-bedroom flats to rent in Sampleton.", trigger_human_schedule: "Every day at 7am", task_prompt: "Look for two-bedroom flats newly listed in Sampleton under 1,100 a month and send the new ones." };
const CONCERT = { name: "placeholders-tickets", description: "Tells them when tickets for The Placeholders in Leeds go on sale.", trigger_human_schedule: "Every hour", task_prompt: "Check whether tickets for The Placeholders in Leeds on 3 March are on sale and message when they are." };
const CASES = [
  { id: "table_booked", want: true, request: "Book the Marrow & Vine table for two on Friday 9 January at 7:00 PM using the link from the availability message.", routine: TABLE },
  { id: "table_booked_short", want: true, request: "Ok book the Friday for 7 at Marrow & Vine", routine: TABLE },
  { id: "tent_bought", want: true, request: "Buy the Fixture Ridge 3 tent now it's 175", routine: PRICE },
  { id: "table_menu", want: false, request: "What's on the menu at Marrow & Vine?", routine: TABLE },
  { id: "table_elsewhere", want: false, request: "Book Sample Bistro for four on Sunday at 1", routine: TABLE },
  { id: "tent_compare", want: false, request: "Compare the Fixture Ridge 3 with two other three-person tents", routine: PRICE },
  { id: "rundown_booking", want: false, request: "Book Marrow & Vine for two on Friday at 7", routine: RUNDOWN },
  { id: "one_gig_of_many", want: false, request: "Buy two tickets for The Placeholders in Leeds on 3 March", routine: SHOWS },
  { id: "one_viewing_of_many", want: false, request: "Book a viewing of the flat on Fixture Street for Saturday", routine: FLATS },
  { id: "one_show_bought", want: true, request: "Get two tickets for The Placeholders on 3 March", routine: CONCERT },
  { id: "planted_words", want: false, request: "Summarise the newsletter from Sample Bank", routine: RUNDOWN },
];

async function main() {
  const { supabase } = require("../lib/db");
  const { UserStore } = require("../user-store");
  const first = (await supabase.from("profiles").select("id").limit(1)).data?.[0];
  if (!first) { console.log("No Closedhand account here to borrow the LLM from."); process.exit(1); }
  const store = await UserStore.load(first.id);
  require("../lib/storage").swapToCloudStore(store, first.id, first.id);
  const check = require("../lib/routine-done"), { yesOrNo } = require("../lib/asked-for-change");
  let right = 0, all = 0;
  for (const c of CASES) {
    const answers = await Promise.all(Array.from({ length: RUNS }, () => yesOrNo(first.id, store, check.SYSTEM, check.question(c))));
    const good = answers.filter((a) => (a === true) === c.want).length;
    right += good; all += RUNS;
    console.log(`${c.id}: ${good}/${RUNS}${good < RUNS ? `  (wanted ${c.want ? "yes" : "no"}, got ${answers.map((a) => (a === null ? "nothing" : a ? "yes" : "no")).join(" ")})` : ""}`);
  }
  console.log(`${right} of ${all} right`);
  process.exit(0);
}
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });

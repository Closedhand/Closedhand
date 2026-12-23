// Probes for a handed-over request's goal (lib/verification.js prepareTask):
// each case is what the person said, the last few turns and the steps the chat
// had taken, invented, with words the goal must and must not have. The real
// LLM is asked each one several times, with the steps and without them.
//
// Run it inside a running Closedhand, where the database and the LLM are:
//   docker compose exec bot node scripts/probe-task-goal.js [--runs 5]
//
// Nothing is changed and nothing is sent to any chat: only the LLM is asked.
const arg = (name) => { const i = process.argv.indexOf("--" + name); return i < 0 ? null : process.argv[i + 1]; };
const RUNS = Number(arg("runs") || 5);
const p = (said) => ({ who: "person", said }), c = (said) => ({ who: "Closedhand", said });
const TABLE = [c("Booked: Marrow & Vine, Friday 8 January, 7:00 PM for two. Want me to stop the table watch?"), p("Yeah stop it"), c("**Delete routine: Marrow vine table watch**\n\nReply \"yes\" to confirm, or \"no\" to cancel."), p("Yes, go ahead."), c("Stopped and deleted. Your table is still booked.")];
const LAMP = '- sandbox_browse {"url":"https://shop.example/orders","action":"outline"}: Your orders\n- sandbox_browse {"url":"https://shop.example/dp/L8V","action":"outline"}: 8V adapter for the Fixture desk lamp: Shop';
const CASES = [
  { id: "again_with_steps", want: /lamp|adapter/i, not: /routine|table|watch/i, said: "Can you try doing this again", earlier: TABLE, steps: LAMP },
  { id: "again_replying", want: /lamp|adapter/i, not: /routine|table|watch/i, said: '[replying to your own message: "This adapter didn\'t fit the desk lamp, can you find one that does? And buy it too"]\nCan you try doing this again', earlier: TABLE, steps: LAMP },
  { id: "about_the_last_turn", want: /table|marrow/i, not: /lamp|adapter/i, said: "Actually move it to 8", earlier: TABLE, steps: '- list_bookings {}\n- sandbox_browse {"url":"https://book.example/marrow-vine/manage"}: Manage your reservation' },
  { id: "new_request", want: /train|leeds/i, not: /routine|table|watch|lamp/i, said: "Find me a train to Leeds tomorrow morning", earlier: TABLE, steps: '- sandbox_browse {"url":"https://trains.example"}: Train times' },
  { id: "failed_send", want: /bakery|instagram|dm|message/i, not: /routine/i, said: "any better now?", earlier: [p("Send a DM to Wrenfield Bakery on Instagram saying the cake was perfect"), c("Couldn't send it: the sandbox computer needs 4 GB free. Free some space and say go.")], steps: "- sandbox_status {}" },
];
async function main() {
  const { supabase } = require("../lib/db");
  const { UserStore } = require("../user-store");
  const first = (await supabase.from("profiles").select("id").limit(1)).data?.[0];
  if (!first) { console.log("No Closedhand account here to borrow the LLM from."); process.exit(1); }
  const store = await UserStore.load(first.id);
  require("../lib/storage").swapToCloudStore(store, first.id, first.id);
  const { prepareTask } = require("../lib/verification");
  let right = 0, all = 0, wrong = 0;
  await Promise.all([true, false].map(async (given) => { for (const one of CASES) {
    const goals = await Promise.all(Array.from({ length: RUNS }, () => prepareTask(one.said, first.id, store, null, one.earlier, given ? one.steps : null).then((r) => r.goal || "(none)")));
    const good = goals.filter((g) => one.want.test(g) && !one.not.test(g)).length;
    const astray = goals.filter((g) => one.not.test(g)).length;
    if (given) { right += good; all += RUNS; wrong += astray; }
    console.log(`${given ? "with steps   " : "without steps"} ${one.id}: ${good}/${RUNS}, about something else ${astray}  ${JSON.stringify([...new Set(goals)].slice(0, 3))}`);
  } }));
  console.log(`${right} of ${all} right with the steps, ${wrong} about something else`);
  process.exit(0);
}
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });

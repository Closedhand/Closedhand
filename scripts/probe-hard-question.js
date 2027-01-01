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
  { id: "form_rebuild", want: true, before: "The other helper is right about the form. ".concat("Section by section, here is what belongs to whom and why it matters for the office that reads it. ".repeat(12), "I can rebuild my page to match the form, with only your fields filled in."), latest: "yes please, do that" },
  { id: "form_fill", want: true, latest: "Fill in the attached allotment application form for me from what you know, so I can sign it" },
  { id: "lodger_agreement", want: true, latest: "Write the lodger agreement for our spare room, £550 a month with bills, for us both to sign" },
  { id: "form_fix", want: true, before: "The school admission form is on this page, filled in from your details.", latest: "you've put my address where the childminder's should go, redo that section" },
  { id: "yes_compare", want: true, before: "Both mortgages are in your files. Want me to work out which costs you less over the five years, fees included?", latest: "yes" },
  { id: "yes_reminder", want: false, before: "The form is due on the 9th. Shall I remind you on the 7th?", latest: "yes please" },
  { id: "yes_email", want: false, before: "Dana hasn't answered about Friday. Shall I draft a nudge?", latest: "go on then" },
  { id: "yes_tenancy", want: true, before: "The tenancy agreement is in your files. I can go through it and say which terms are unfair and what to ask for instead.", latest: "yeah go on" },
  { id: "yes_form", want: true, before: "The top of the school form is done. I can fill in the rest from what I have.", latest: "great, do it" },
  { id: "yes_calendar", want: false, before: "Your table at Fixture Bistro is booked for 7pm on Saturday. Shall I put it in your calendar?", latest: "yeah" },
  { id: "yes_find", want: false, before: "The school sent something about the trip last week. Want me to find it?", latest: "please" },
  { id: "passport_form", want: true, latest: "Can you fill in the passport renewal form with my details" },
  { id: "yes_clause", want: true, before: "The landlord's new agreement is in your files. I can rewrite clause 4 the way you wanted it.", latest: "ok do that" },
  { id: "yes_opening", want: false, before: "I can check when the tip closes on Sundays.", latest: "yes" },
  { id: "plan_swap", want: false, before: "The Wales plan is on this page.", latest: "swap Monday and Tuesday" },
  { id: "dates_page", want: false, latest: "make a page of the kids' school dates" },
  { id: "draft_email", want: false, latest: "Draft an email to Dana saying we'll be ten minutes late" },
  { id: "write_reply", want: false, latest: "Write back to Sam that Friday works" },
  { id: "packing_page", want: false, latest: "Make me a page with the packing list for Wales" },
  { id: "page_add", want: false, before: "Your Lisbon itinerary is on this page.", latest: "add the tile museum to Tuesday" },
  { id: "contract_end", want: false, latest: "When does my phone contract end?" },
  { id: "form_send", want: false, before: "The form is filled in and saved.", latest: "email it to the school office" },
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
  // What the assistant has made or done: how it stands and why, not a puzzle.
  { id: "made_two_files", want: false, before: "Saved unsent, with both attachments: the price list in euros and the delivery sheet.\n\nThe pallet row lists 40 while the invoice says 4 lots of 10. Worth checking.", latest: "I see the delivery sheet has the prices in pounds. But the price list has them in euros. Is that correct? And that's why we attach both?" },
  { id: "made_left_out", want: false, before: "Here's the message for Dana, ready to send.", latest: "why did you leave out the bit about parking?" },
  { id: "made_total", want: false, before: "The guest list is on this page: 46 adults and 9 children.", latest: "is that right? I thought it was 50 adults" },
  { id: "made_explain", want: false, before: "Step 1: write lasting articles. Step 2: ask partners for links.", latest: "what do you mean by lasting articles? don't I have some already" },
  // Errands and looking up, however many steps they take.
  { id: "move_table", want: false, before: "The Kestrel is booked for Friday the 15th, 6:30pm, for 4.", latest: "Can you change it to the 14th, we're away from the Friday" },
  { id: "other_times", want: false, latest: "6:30 will be too early for the 14th btw. What options are there?" },
  { id: "course_level", want: false, latest: "what level do I need to be for the most beginner Portuguese course they do? I hardly know any" },
  { id: "convert_file", want: false, latest: "Open the link Tess sent, turn her Word file into a PDF and show me before you send it to her" },
  { id: "reply_all_asked", want: false, latest: "Can you send Dana one reply covering everything she's asking for, and say we're still waiting for the deposit" },
  { id: "email_prices", want: false, latest: "For the euro prices use our current shop ones: kettle 49, teapot 65, mugs 18, tray 30. Show me the email before sending." },
  { id: "sent_before", want: false, latest: "I sent you those prices in a trade brochure ages ago no? The one we used for the Lisbon order too" },
  { id: "wrong_one", want: false, before: "There are two apps with that name: the UK one and the US one.", latest: "So am I using the wrong one?" },
  { id: "pick_time", want: false, before: "The Kestrel has 8pm or 9pm on Thursday the 14th. Which shall I book?", latest: "8pm is ok for the 14th" },
  { id: "look_better", want: false, before: "Here's Tess's file as a PDF.", latest: "Yes please make it look better so the pictures don't get cut off" },
  { id: "day_before", want: false, latest: "do I need to be at the clinic the day before the operation too? I forgot what they said" },
  { id: "who_asked", want: false, before: "One thing to check before it goes: the mugs are 150 on the customs sheet but 25 on the invoice. The sheet should make that clear, so customs doesn't see a mismatch. I can clarify that line if you want.", latest: "Well what did Dana ask for on the mugs? Look at her latest email, I think she sent the numbers separately" },
  { id: "form_who_said", want: false, before: "The residence form lists you as a company director with no income.", latest: "what did Ines say about the address in her last message?" },
  // The same short words, about something that matters if it is wrong.
  { id: "form_read_back", want: true, latest: "Box 9, address: put the flat's. Box 24, employer: put the language school, though I haven't started there. Box 25, who pays: me. Ok?" },
  { id: "form_sent", want: true, before: "Here is what to tell Ines to put on the residence form: occupation, company director; income, 0.", latest: "Ok sent it to her, check what I wrote is ok" },
  { id: "tax_right", want: true, before: "You'd owe about £1,400 in capital gains tax on the flat.", latest: "is that correct? I lived there myself for the first two years" },
  { id: "form_entries", want: true, latest: "Check these for the residence form: occupation, company director; annual income, 0; address, my wife's parents' flat. Are they ok?" },
  { id: "form_why", want: true, before: "I left the savings line off the residence form's answers.", latest: "why? won't they wonder how I'm paying for everything" },
  { id: "visa_entry", want: true, latest: "The spouse visa application is in and should take a month. Meanwhile can I just go back in January as a tourist?" },
  { id: "marketing_plan", want: true, latest: "How would I go about getting organic reach for our kettle shop against the big brands, with no ad budget?" },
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

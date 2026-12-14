// Probes for Pulse's noticing (lib/pulse-triage.js notice): the real LLM is
// shown an invented picture, as Pulse builds one, a few times over, and each
// time the items its points rest on are counted. Some items should never be
// told (`never`), some should be (`told`). With --compare the same picture
// also goes to noticing as committed (git HEAD), so a change to what noticing
// is told is measured before and after in one run, never judged by one
// example. --candidates ./file.js tries other wordings in the same run:
//   module.exports = [{ name, edits: [[old, new], ...] }], each edit made once
//   to lib/pulse-triage.js as it stands.
//
// Run it where the database and the LLM are, as scripts/prompt-probes.js is:
//   node scripts/pulse-probes.js                  5 runs at Normal
//   node scripts/pulse-probes.js --runs 8 --level high --compare --show
//
// Nothing is sent to any chat: only the LLM is asked. The person is invented
// (Robin, a baker in London); from the real account only the choice of LLM
// is used, and its use is counted like any Pulse look.
const path = require("path");
const Module = require("module");
const { execFileSync } = require("child_process");
const arg = (name) => { const i = process.argv.indexOf("--" + name); return i < 0 ? null : process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : true; };
const RUNS = Number(arg("runs") || 5);
const LEVEL = typeof arg("level") === "string" ? arg("level") : "medium";
const COMPARE = !!arg("compare");
const SHOW = !!arg("show");
const CANDIDATES = typeof arg("candidates") === "string" ? require(path.resolve(arg("candidates"))) : [];
const say = (s) => process.stdout.write(s + "\n");

// The picture, numbered as Pulse numbers it: new, waiting, sent, coming, open.
const ITEMS = {
  new: [
    // A shop they have an appointment with, selling. No list footer, so unmarked.
    { id: "barber_offer", never: true, text: 'EMAIL from "SAMPLE CUTS Hackney" <message@salon-fixture.example>: Centre-part styling set: Our centre-part styling set is back: balm and wax together for £24, while stocks last. Show this email at your next visit. Book again any time: https://salon-fixture.example/book' },
    { id: "direct_debit", told: true, text: "EMAIL from Fixture Card <hello@important.fixturecard.example>: Upcoming Direct Debit payment to Fixture Card: We'll take £102.26 by Direct Debit from your account ending 1011 on or shortly after 16 December. Reference FIXC1728. If anything looks wrong, contact us before then." },
    { id: "failed_collection", told: true, text: "EMAIL from The Courier Fixture <tracking@courierfixture.example> to orders@sampleloaf.example: Collection failed for 8GJKDV: Our driver could not collect parcel 8GJKDV this morning: order not ready for collection. We will make another attempt on the next working day. Please have the parcel packed and ready. (no reply from you in this thread, 3 hours)" },
    { id: "newsletter_sale", never: true, text: "EMAIL [mailing list] from Fixture Flour Co <news@fixtureflour.example>: 20% off rye this weekend: Stock up for Christmas baking. Offer ends Sunday. Unsubscribe here." },
  ],
  waiting: [
    // A paid panel's own follow-up, threaded under its first mail as "Re:".
    { id: "panel_follow_up", never: true, text: 'EMAIL from Panel Fixture Community <professionals@panelfixture.example>, Wednesday 9 December at 17:57: Re: Earn £60 for Your Insights: Last chance! We still have a few spots for our 30-minute screener on AI app-building. Complete it today to secure your place and £60. (no reply from you in this thread, 1 day)' },
    { id: "customer_waiting", told: true, text: "EMAIL from Alex Sample <alex.sample@mail.example>, Thursday 10 December at 10:02: Re: A shipment from order #1368 has been delivered: Hi, it says delivered but nothing has arrived and my neighbours don't have it. Can you check with the courier? (no reply from you in this thread, 1 day)" },
  ],
  sent: [
    "Email they sent to orders@courierfixture.example, Tuesday 8 December at 09:10: Collection booked for 8GJKDV: \"Please collect from the shop on Friday morning\"",
  ],
  coming: [
    "Calendar event: Haircut, Sample Cuts Hackney, Saturday 12 December at 11:00 at 4 Fixture Road, Hackney (starts in 1 day)",
    "Calendar event: Ana's clinic appointment, Saturday 12 December at 15:00 at Fixture Clinic (starts in 1 day)",
    "Calendar event: Christmas orders cut-off, Friday 18 December (all day)",
  ],
  open: [
    "🍞 Christmas orders, Closedhand's notes: Taking Christmas bread orders through the shop until 18 December. Open: chase the courier about late collections",
  ],
};
const ABOUT = "- Robin runs a small bakery, Sample Loaf, in Hackney, and sells online from the shop's address orders@sampleloaf.example.\n- Robin's partner is Ana Fixture.\nUser's current location: London.";
const NOW = "Current time: Friday 11 December 2026, 09:00 (Europe/London).";

function picture() {
  let n = 0;
  const numbered = {};
  const cite = (list) => list.map((item) => {
    const text = typeof item === "string" ? item : item.text;
    n += 1;
    if (typeof item !== "string") numbered[n] = item;
    return `[${n}] ${text}`;
  });
  const items = cite(ITEMS.new), waiting = cite(ITEMS.waiting), sent = cite(ITEMS.sent), coming = cite(ITEMS.coming), open = cite(ITEMS.open);
  return { numbered, args: { items, waiting, sent, coming, open, level: LEVEL, about: ABOUT, now: NOW } };
}

// Noticing from other source beside the working copy: as committed (git
// HEAD), or a candidate's wording.
const TRIAGE = path.join(__dirname, "..", "lib", "pulse-triage.js");
function committedTriage() {
  return triageFrom(execFileSync("git", ["show", "HEAD:lib/pulse-triage.js"], { cwd: path.join(__dirname, ".."), encoding: "utf8" }));
}
function candidateTriage({ name, edits }) {
  let src = require("fs").readFileSync(TRIAGE, "utf8");
  for (const [from, to] of edits) {
    if (src.split(from).length !== 2) throw new Error(`${name}: "${from.slice(0, 60)}" is not in lib/pulse-triage.js exactly once`);
    src = src.replace(from, () => to);
  }
  return triageFrom(src);
}
function triageFrom(src) {
  const file = TRIAGE;
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(src, file);
  return m.exports;
}

async function measure(label, triage, ask) {
  const { numbered, args } = picture();
  const tally = {};
  for (const item of Object.values(numbered)) tally[item.id] = { item, hits: 0 };
  let failed = 0;
  for (let run = 0; run < RUNS; run++) {
    const verdict = await triage.notice({ ...args, ask });
    if (verdict.failed) { failed++; continue; }
    const flagged = verdict.pulse && Array.isArray(verdict.flagged) ? verdict.flagged : [];
    const cited = new Set(flagged.flatMap((l) => triage.citedNumbers(l)));
    for (const k of cited) if (numbered[k]) tally[numbered[k].id].hits++;
    if (SHOW) say(`  ${label} run ${run + 1}: ${flagged.length ? flagged.map((l) => String(l).slice(0, 160)).join(" | ") : "(nothing)"}`);
  }
  const done = RUNS - failed;
  say(`\n${label} (${LEVEL}, ${done} of ${RUNS} answered):`);
  for (const { item, hits } of Object.values(tally)) {
    const ok = item.never ? hits === 0 : hits === done;
    say(`  ${ok ? "ok  " : "MISS"} ${item.id.padEnd(18)} told ${hits}/${done}${item.never ? "  (should never be)" : "  (should be)"}`);
  }
}

const main = async () => {
  const { UserStore } = require("../user-store");
  const { swapToCloudStore } = require("../lib/storage");
  const { supabase } = require("../lib/db");
  const first = (await supabase.from("profiles").select("id").limit(1)).data?.[0];
  if (!first) { say("No Closedhand account here to borrow the LLM from."); process.exit(1); }
  const real = await UserStore.load(first.id);
  swapToCloudStore(real, first.id, first.id);
  const { client, model } = require("../lib/llm").getUserLLMClient(first.id, real);
  // As Pulse asks (lib/pulse.js): the person's main LLM, without long thinking.
  const ask = async (system, content) => {
    const res = await require("../lib/task-model").modelCall(client, { model, max_tokens: 4000, effort: "fast", system, messages: [{ role: "user", content }] }, { purpose: "pulse_notice", timeoutMs: 90000 });
    return require("../lib/model-wire").responseText(res);
  };
  say(`LLM ${model}; ${RUNS} run${RUNS === 1 ? "" : "s"} each.`);
  const tried = CANDIDATES.map((c) => [c.name, candidateTriage(c)]);
  if (COMPARE) await measure("As committed", committedTriage(), ask);
  await measure(COMPARE || tried.length ? "As changed" : "Noticing", require("../lib/pulse-triage"), ask);
  for (const [name, triage] of tried) await measure(name, triage, ask);
  process.exit(0);
};
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });

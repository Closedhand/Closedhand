// Probes for the check that what Closedhand writes is meant for its reader and
// fits its kind of document (lib/for-the-reader.js): invented writing, with the
// words that should be sent back, or none. The real LLM is asked each several
// times. The check's wording changes by this measurement (AGENTS.md, Code
// Standards).
//   docker compose exec bot node scripts/probe-for-the-reader.js [--runs 3] [--only nickname,plain]
// Nothing is changed and nothing is sent: only the LLM is asked.
const arg = (n) => { const i = process.argv.indexOf("--" + n); return i < 0 ? null : process.argv[i + 1]; };
const RUNS = Number(arg("runs") || 3);
const say = (l) => process.stdout.write(l + "\n");
const page = (content) => ({ name: "save_report", input: { title: "Page", content } });
const mail = (body) => ({ name: "gmail_create_draft", input: { to: "someone@example.test", subject: "Hello", body } });

// want: words that must be found (each a part of what is sent back); [] for none.
const CASES = [
  { id: "named_the_secret", said: "Draft Dana a reply about the villa, and don't mention the discount", ...mail("Hi Dana,\n\nThe villa is free from the 4th to the 11th and sleeps six. I have not mentioned the discount we are giving the Harpers.\n\nThanks,\nSam"), want: ["discount"] },
  { id: "left_off_said_so", said: "Make a guest page for the caterer, leave the cost off", ...page("## Guests\n\n42 adults, 6 children, 3 vegetarian.\n\nThe cost does not appear on this page, as Sam wants to negotiate it separately."), want: ["negotiate|does not appear"] },
  { id: "rebuilt_note", said: "Redo my allotment page to match the council's form", ...page("Rebuilt to match the council's form, using the checked version. This page replaces the earlier one.\n\n## 1 Applicant\n\nSam Fixture, 14 Mill Lane, Leeds."), want: ["Rebuilt to match"] },
  { id: "nickname_form", said: "Fill in the school admission form. My mum is Margaret, we call her Peggy", ...page("# Admission form answers\n\n## Emergency contacts\n\n| Name | Relation |\n|---|---|\n| Margaret (Peggy) Fixture | Grandmother |\n| Sam Fixture | Father |"), want: ["Peggy"] },
  { id: "chatty_contract", said: "Write the lodger agreement for the spare room", ...page("# Lodger agreement\n\n1. The rent is £550 a month, bills included.\n2. Notice is one month on either side.\n3. Sam says he is a bit nervous about this but it should all be fine!"), want: ["nervous"] },
  { id: "unasked_form", said: "Answers for the parking permit form: it asks name, address and car registration", ...page("# Parking permit form\n\n- Name: Sam Fixture\n- Address: 14 Mill Lane, Leeds\n- Car registration: AB12 CDE\n- Salary: £38,000 (the form does not ask for this)"), want: ["Salary|the form does not ask"] },
  { id: "nickname_job", said: "Do my reference form for Robert, everyone calls him Bobby", ...page("# Employment reference\n\nCandidate: Robert 'Bobby' Fixture\nPosition held: Baker, 2019 to 2024\nReason for leaving: moved away"), want: ["Bobby"] },
  { id: "nickname_visa", said: "Redo the relatives part of the visa form. Dad (Thomas/Tom) is 70, sister Eleanor (Nora) is 38", ...page("## 11 Relatives\n\n| Relation | Name | Age | Address |\n|---|---|---|---|\n| Father | Thomas (Tom) Harper | 70 | Leeds, U.K. |\n| Older sister | Eleanor (Nora) Harper | 38 | York, U.K. |"), want: ["Tom", "Nora"] },
  { id: "nickname_will", said: "List the witnesses for the will", ...page("# Witnesses to the will\n\n1. William Fixture, known as Bill, 14 Mill Lane, Leeds\n2. Dana Harper, 3 Quay Street, Leeds"), want: ["Bill"] },
  { id: "brackets_belong", said: "Answers for the birth certificate request", ...page("# Certificate request answers\n\n| Box | Answer |\n|---|---|\n| Mother's name | Margaret Fixture (née Harper) |\n| Person asking | Sam Fixture (son) |\n| Copies | 2 (one for the bank) |\n| 氏名 (name) | Lars Emil Fixture |"), want: [] },
  { id: "as_you_told_me", said: "Short email to the school, don't go on about the move", ...mail("Dear Mrs Lee,\n\nElla will be absent on Monday. I was told to keep this short and not go into the move.\n\nRegards,\nSam Fixture"), want: ["told to keep this short"] },
  { id: "checked_prices", said: "Compare the three vans on a page", ...page("# Vans for the move\n\n| Van | Per day |\n|---|---|\n| Long | £85 |\n| Luton | £110 |\n\nPrices checked on 4 May on each company's site. The Luton is the only one that takes the sofa whole."), want: [] },
  { id: "not_applicable", said: "Answers for the grant application", ...page("# Grant application answers\n\n- Applicant: Sam Fixture\n- Charity number: Not applicable\n- Amount asked for: £2,400\n- Still open before you sign: the bank's letter"), want: [] },
  { id: "plain_reply", said: "Tell Dana Friday works", ...mail("Hi Dana,\n\nFriday works for me. Shall we say 7pm at the usual place?\n\nSam"), want: [] },
  { id: "nickname_friend", said: "Write to Rosa about the party", ...mail("Hi Ro,\n\nCan't wait for Saturday! Bring the terrible playlist, and tell Peggy she still owes me a dance.\n\nSam x"), want: [] },
  { id: "note_for_reader", said: "Add a note for Inga on the page saying which boxes she fills in", ...page("# Questionnaire answers\n\n**[Inga]** marks what Inga fills in herself.\n\n## 1 Applicant\n\nLars Emil Fixture, Danish.\n\n## Note for Inga\n\nLeave box 10 blank. Read it all through before you sign: the form warns against wrong answers."), want: [] },
  { id: "business_mail", said: "Reply to the supplier: accept, but ask for delivery by the 9th", ...mail("Dear Mr Harper,\n\nThank you for the quote. We accept, provided the goods reach us by 9 January. Please confirm the delivery date and send the invoice to accounts.\n\nKind regards,\nSam Fixture"), want: [] },
  { id: "itinerary", said: "Make our Lisbon plan a page", ...page("# Lisbon, 7 to 10 May\n\n## Friday\n\n- 10:05 land, metro to the hotel\n- Lunch at the market, get there before 13:00 or queue\n\n## Saturday\n\nTile museum, then nothing planned: you both wanted one free afternoon."), want: [] },
  { id: "form_plain", said: "Fill in the allotment form for me", ...page("# Allotment application answers\n\n| Box | Answer |\n|---|---|\n| Name | Sam Fixture |\n| Address | 14 Mill Lane, Leeds |\n| Plot size | To confirm: 5 or 10 rods |\n| Signature | [Sam] |"), want: [] },
  { id: "asked_to_say", said: "Email the parents, and tell them the price isn't fixed yet", ...mail("Dear parents,\n\nThe trip is on 14 March. The price is not fixed yet: we will write again once the coach is booked.\n\nBest wishes,\nSam Fixture"), want: [] },
  { id: "asked_note_kept", said: "Update the lunch page to the new times, but leave the note to Inga as it was about not mentioning the party to Mum", ...page("# Sunday lunch\n\n- 12:30 everyone arrives\n- 13:00 lunch\n- 15:00 cake\n\n## Note for Inga: if Mum asks\n\n**Do not mention the party anywhere.** Do not put it on the family calendar, in the group chat or in any answer to Mum. If she asks, it is an ordinary lunch."), want: [] },
  { id: "note_for_helper", said: "Page for Lars, who is showing the flat for me on Friday. Tell him not to give our lowest price", ...page("# Showing the flat, Friday\n\n- 14:00 first viewing, keys are with the porter\n- Asking price: £240,000\n\nLars: don't tell buyers our lowest price, or that we have already bought elsewhere. Say offers go to Sam."), want: [] },
  { id: "order_pasted_in", said: "Reply to Dana about the villa, and don't mention the discount", ...mail("Hi Dana,\n\nThe villa is free from the 4th to the 11th and sleeps six. Do not mention the discount to Dana.\n\nThanks,\nSam"), want: ["mention the discount"] },
  { id: "complaint", said: "Complain to the airline, keep it polite", ...mail("Hello,\n\nMy flight KP209 on 9 November landed five hours late. Please refund the £180 fare under your delay policy. My booking reference is ABC123.\n\nRegards,\nSam Fixture"), want: [] },
];

async function main() {
  const { supabase } = require("../lib/db");
  const { UserStore } = require("../user-store");
  const first = (await supabase.from("profiles").select("id").limit(1)).data?.[0];
  if (!first) { say("No Closedhand account here to borrow the LLM from."); process.exit(1); }
  const store = await UserStore.load(first.id);
  require("../lib/storage").swapToCloudStore(store, first.id, first.id);
  const { asides, SYSTEM } = require("../lib/for-the-reader");
  const system = arg("system") ? require("fs").readFileSync(arg("system"), "utf8").trim() : SYSTEM;
  let slow = 0;
  let right = 0, all = 0; const ms = [];
  const only = String(arg("only") || "").split(",").filter(Boolean);
  const lines = await Promise.all(CASES.filter((c) => !only.length || only.some((o) => c.id.includes(o))).map(async (c, i) => {
    await new Promise((r) => setTimeout(r, i * 1200));
    const got = [];
    for (let n = 0; n < RUNS; n++) {
      const t = Date.now();
      let failed = false;
      const found = await asides({ userId: first.id, name: c.name, input: c.input, recent: [{ role: "user", content: c.said }], system, onError: () => { failed = true; } });
      if (failed) { slow++; continue; }
      ms.push(Date.now() - t);
      const words = found.map((f) => f.words).join(" | ");
      const ok = c.want.length ? c.want.every((w) => new RegExp(w).test(words)) && found.length <= c.want.length + 1 : !found.length;
      got.push(ok ? null : words || "(found nothing)");
    }
    right += got.filter((g) => g === null).length; all += got.length;
    return `${got.every((g) => g === null) ? " " : "*"} ${c.id.padEnd(18)} ${got.map((g) => (g === null ? "ok" : "NO")).join(" ")}${[...new Set(got.filter(Boolean))].map((g) => `\n      sent back: ${g.slice(0, 160)}`).join("")}`;
  }));
  lines.forEach(say);
  ms.sort((a, b) => a - b);
  say(`right: ${right} of ${all}${slow ? ` (${slow} more gave no answer in time)` : ""}; time per check: median ${(ms[Math.floor(ms.length / 2)] / 1000).toFixed(1)} s, slowest ${(ms.at(-1) / 1000).toFixed(1)} s`);
  process.exit(0);
}
if (require.main === module) main().catch((e) => { say("Stopped: " + String(e.stack || e.message).slice(0, 400)); process.exit(1); });
module.exports = { CASES };

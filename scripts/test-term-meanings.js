// A word in another script, in a reply written in the person's own, comes with
// its meaning the first time. Replies asked to do it still went out with
// Japanese terms bare (a visa form's word for "not employed"), as if the
// person read Japanese.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const t = require("../lib/term-meanings");

const REPLY = "Your form says 無職 and the ward sends a 住民税 (residence tax) bill; the residence tax (住民税) is yearly. Ask for a 課税証明書. 無職 again, and Москва.";
const answer = (meanings) => async () => JSON.stringify({ meanings });

test("only the terms with no meaning beside them are asked about, and none they wrote themselves", () => {
  assert.deepEqual(t.bare(REPLY, "what does my form say?"), ["無職", "課税証明書", "Москва"]);
  assert.deepEqual(t.bare(REPLY, "is 無職 right for me?"), ["課税証明書", "Москва"], "theirs needs none");
  assert.deepEqual(t.bare("All done, no other words here.", "hi"), []);
});

test("each meaning goes after the term's first use, and nothing else in the reply changes", async () => {
  const out = await t.withMeanings(REPLY, { theirMessage: "what does my form say?", ask: answer({ "無職": "not employed", "課税証明書": "tax certificate", "Москва": "Moscow" }) });
  assert.equal(out, "Your form says 無職 (not employed) and the ward sends a 住民税 (residence tax) bill; the residence tax (住民税) is yearly. Ask for a 課税証明書 (tax certificate). 無職 again, and Москва (Moscow).");
});

test("a meaning that is missing, in the wrong script or far too long is left out; no answer leaves the reply as it was", async () => {
  const out = await t.withMeanings(REPLY, { theirMessage: "what does my form say?", ask: answer({ "無職": "むしょく", "課税証明書": "x".repeat(80) }) });
  assert.equal(out, REPLY);
  assert.equal(await t.withMeanings(REPLY, { theirMessage: "what does my form say?", ask: async () => { throw new Error("timed out"); } }), REPLY);
  assert.equal(await t.withMeanings(REPLY, { theirMessage: "what does my form say?", ask: async () => "not json" }), REPLY);
});

test("a reply in their own non-Latin language is left alone", async () => {
  let asked = false;
  const ask = async () => { asked = true; return "{}"; };
  assert.equal(await t.withMeanings("無職のままで大丈夫です。住民税は来年です。", { theirMessage: "無職のままでいいですか？", ask }), "無職のままで大丈夫です。住民税は来年です。");
  assert.equal(asked, false);
});

test("every reply, task result and nudge goes through it", () => {
  assert.match(read("lib/engine.js"), /finalText = await require\("\.\/term-meanings"\)\.withMeanings\(finalText, \{ userId, theirMessage: typeof userMessage === "string" \? userMessage : "" \}\);\n\s*\/\/ A reply in a project starts with its emoji/, "before the emoji, so every part is marked after");
  assert.match(read("lib/task-delivery.js"), /const said = await require\("\.\/term-meanings"\)\.withMeanings\(/);
  assert.match(read("lib/pulse.js"), /text = await require\("\.\/term-meanings"\)\.withMeanings\(text, \{ userId \}\);/);
});

// A term is a whole run of the script, never a unit on a number nor part of a
// longer term: a form's fields came out as 氏名 (counter for people) (full
// name) and 就職年 (year)月 (month)日 (date of employment).
test("a unit on a number is no term, and a meaning goes after the whole term only", () => {
  const { bare, place } = require("../lib/term-meanings");
  const reply = "**氏名 (full name):** Kit Fixture\n**就職年月日 (date of employment):** 2024年5月23日\nRent: __円, 3名 living there. 名 alone is a counter.";
  assert.deepEqual(bare(reply), ["名"], "only 名 on its own, not 年 月 日 円 on numbers");
  const out = place(reply, [["名", "counter for people"]]);
  assert.match(out, /\*\*氏名 \(full name\):\*\*/, "氏名 untouched");
  assert.match(out, /3名 living/, "3名 untouched");
  assert.match(out, /名 \(counter for people\) alone/);
  assert.match(out, /2024年5月23日/);
});

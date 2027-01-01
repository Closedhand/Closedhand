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

// A page reads as a reply does: a form filled in on one had its field names
// in Japanese only. Meanings already there in the shapes a page uses count:
// past bold marks, after the sentence a term is part of, in the next table
// cell. A line written in Japanese, to be copied as it is, is not glossed word
// by word.
test("a page's terms: meanings it already has count, a Japanese line is left whole", () => {
  const { bare } = require("../lib/term-meanings");
  const page = [
    "**（１）① 初めて会った時期** (when you first met), **場所** (where):",
    "| Field | Meaning | Answer |",
    "|---|---|---|",
    "| 国籍・地域 | nationality and region | 英国 (United Kingdom) |",
    "| （３）申請人の日本語の理解 | how well: □難しい＝通訳が必要 (hard, interpreter needed) | Kit |",
    "| （５）方法 | how | 独学で勉強しています。来日後に学校 (on my own; school after arriving) |",
    "> 2023年7月にHingeで知り合い、同年8月に初めて会いました。",
    "> (We met on Hinge in July 2023.)",
    "Circle 姉妹 if your sister came.",
  ].join("\n");
  assert.deepEqual(bare(page), ["姉妹"]);
  const fs = require("node:fs"), path = require("node:path");
  const handlers = fs.readFileSync(path.join(__dirname, "..", "lib/tools/handlers.js"), "utf8");
  assert.match(handlers, /const content = await require\("\.\.\/term-meanings"\)\.withMeanings\([^\n]*\{ userId, theirMessage: theirLatest\(userId\), page: true \}\);/, "a page made");
  assert.match(handlers, /toolInput\.new_content = await require\("\.\.\/term-meanings"\)\.withMeanings\(toolInput\.new_content, \{ userId: reportUserId, theirMessage: theirLatest\(reportUserId\), page: true \}\);/, "and a page revised");
});

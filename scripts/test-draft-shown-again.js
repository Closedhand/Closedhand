// A draft still waiting in a chat comes with its card when a later reply
// tells the person it is waiting (lib/draft-review.js shownAgain). These are
// the parts decided without the mailbox or the LLM.
// Run: node scripts/test-draft-shown-again.js
const assert = require("assert");
const review = require("../lib/draft-review");

(async () => {
  let failed = 0;
  const t = async (name, fn) => { try { await fn(); console.log("ok -", name); } catch (e) { failed++; console.log("FAIL -", name, "\n ", e.message); } };
  const where = { userId: "u1", platform: "whatsapp_linked", chatId: "c1", store: null };

  await t("no word list decides it: a reply in any language reaches the check", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "..", "lib", "draft-review.js"), "utf8");
    const body = src.slice(src.indexOf("async function shownAgain"), src.indexOf("\n}\n", src.indexOf("async function shownAgain")));
    assert.doesNotMatch(body, /\.test\(text\)/, "no pattern over the reply's words");
  });

  await t("a draft whose card is in the message just before is not shown twice", async () => {
    const reply = "The email to Tess is still a draft. Say send and it goes.";
    const before = "**Re: Order**\n**To:** Tess <tess@harbour-sports.example>\n\nReact 👍 to send, or read it first:\nhttps://quiet-owl-12.example.test/draft/7a1c0000-0000-4000-8000-00000000f1a1";
    assert.strictEqual(await review.shownAgain(reply, { ...where, lastAssistant: before }), reply);
  });

  await t("the check asks one thing and answers yes or no", () => {
    assert.match(review.TELLS, /Does it tell the person that an email draft is waiting for them/);
    assert.match(review.TELLS, /Reply with only yes or no\.$/);
  });

  if (failed) { console.log(failed + " failed"); process.exit(1); }
  console.log("all passed");
  process.exit(0);
})();

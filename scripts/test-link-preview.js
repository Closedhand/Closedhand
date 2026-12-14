// Closedhand's own links in WhatsApp carry a preview Closedhand writes from
// what it knows, never fetched (lib/link-preview.js): a draft's review page
// shows the draft's subject and opening words, a page its title.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const preview = require("../lib/link-preview");

const BASE = "https://robin.closedhand.example";
const DRAFT = "4d2c8e1a-0000-4000-8000-00000000c001";
const PAGE = "4d2c8e1a-0000-4000-8000-00000000c002";

test("only Closedhand's own links at the personal URL are previewed, the first of them", () => {
  assert.deepEqual(preview.ownLink(`React 👍 to send, or read it first:\n${BASE}/draft/${DRAFT}`, BASE), { url: `${BASE}/draft/${DRAFT}`, kind: "draft", id: DRAFT });
  assert.deepEqual(preview.ownLink(`Tokyo trip: ${BASE}/page/${PAGE.toUpperCase()} and ${BASE}/draft/${DRAFT}`, `${BASE}/`), { url: `${BASE}/page/${PAGE.toUpperCase()}`, kind: "page", id: PAGE });
  assert.equal(preview.ownLink(`https://elsewhere.example/draft/${DRAFT}`, BASE), null, "another site's link");
  assert.equal(preview.ownLink(`${BASE}/page/${PAGE}/edit`, BASE), null);
  assert.equal(preview.ownLink(`${BASE}/draft/${DRAFT}`, null), null, "no personal URL, no preview");
});

test("an opening is one line, cut at a word", () => {
  assert.equal(preview.opening("Hi Dana,\n\nFriday's delivery will be with you by 7am."), "Hi Dana, Friday's delivery will be with you by 7am.");
  const long = preview.opening("Hi Dana, " + "the rye is ready ".repeat(20));
  assert.equal(long, "Hi Dana, " + "the rye is ready ".repeat(8) + "the…");
});

test("a draft's review link previews its subject and opening words; a page, its title", async () => {
  const review = require("../lib/draft-review");
  assert.match(read("lib/draft-review.js"), /if \(error\) \{ console\.error\("\[draft-review\] could not record a link:", error\.message\); return null; \}\n\s*notePreview\(id, draft\);\n\s*return \{ id, url, draft \};/, "kept as the link is made");
  const note = new Function("require", "shownWording", read("lib/draft-review.js").match(/const PREVIEWS = new Map\(\);[\s\S]*?\nconst previewOf = .*;/)[0] + " return { notePreview, previewOf };")((m) => require(m.replace(/^\.\//, "../lib/")), review.shownWording);
  const long = "Hi Dana,\n\nFriday's delivery will be with you by 7am. " + "More about the order. ".repeat(30);
  note.notePreview(DRAFT, { subject: "Friday  delivery", body: long });
  assert.deepEqual(note.previewOf(DRAFT.toUpperCase()), { title: "Friday delivery", description: preview.opening(long) });
  // A short one is shown whole on its card, so its preview does not say it again.
  note.notePreview(DRAFT, { subject: "Friday delivery", body: "Hi Dana,\n\nFriday's delivery will be with you by 7am.\n\nThanks,\nRobin" });
  assert.deepEqual(note.previewOf(DRAFT), { title: "Friday delivery", description: "" });
  assert.equal(typeof review.previewOf, "function");
  const page = await preview.previewFor(`Your plan: ${BASE}/page/${PAGE}`, BASE, { pageTitle: async (id) => (id === PAGE ? "Tokyo trip" : null) });
  assert.equal(page["matched-text"], `${BASE}/page/${PAGE}`);
  assert.equal(page.title, "Tokyo trip");
  assert.equal(await preview.previewFor(`${BASE}/page/${PAGE}`, BASE, { pageTitle: async () => null }), null, "a page it cannot name goes without one");
  assert.equal(await preview.previewFor(`${BASE}/draft/${DRAFT}`, BASE, { pageTitle: async () => null }), null, "a draft not kept in this process goes without one");
});

test("WhatsApp sends the preview with the part that holds the link, and none otherwise", () => {
  const wa = read("lib/platforms/whatsapp-linked.js");
  assert.match(wa, /return \(chunk\) => preview && chunk\.includes\(preview\["matched-text"\]\) \? \{ linkPreview: preview \} : NO_PREVIEW;/);
  assert.match(wa, /const preview = await previewed\(text, base\);\n\s*let last = null;\n\s*for \(const chunk of chunks\) last = remember\(await _sock\.sendMessage\(jid, \{ text: chunk, \.\.\.preview\(chunk\) \},/);
  assert.match(wa, /\{ text, edit: ownKey\(jid, sentId\), \.\.\.\(await previewed\(text, base\)\)\(text\) \}/, "and when the live message becomes it");
  assert.match(wa, /supabase\.from\("reports"\)\.select\("title"\)\.eq\("id", id\)\.eq\("user_id", _ownerUserId\)/, "a page's title, of this person's pages");
  // The picture is the fist from the brand set in place, never a copy of it.
  assert.match(read("lib/link-preview.js"), /sharp\(path\.join\(__dirname, "\.\.", "webapp", "public", "fist\.png"\)\)/);
});

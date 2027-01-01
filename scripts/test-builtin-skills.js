const { test } = require('node:test');
const assert = require('node:assert/strict');
const skills = require('../lib/skills');
skills.loadAllSkills();
test('a skill for a service follows that service being connected', () => {
  const connected = new Set(['shopify']);
  const store = { isConnected: service => connected.has(service) };
  let prompt = skills.getSkillsForPrompt(store, 'shopify sales this week');
  assert.match(prompt, /--- SKILL: Check Shopify sales and stock ---/);
  connected.clear();
  assert.doesNotMatch(skills.getSkillsForPrompt(store, 'shopify sales this week'), /--- SKILL: Check Shopify sales and stock ---/);
});
test('browser Instagram instructions require no ads connection', () => {
  const prompt = skills.getSkillsForPrompt({ isConnected: () => false }, 'comment on my instagram post');
  assert.match(prompt, /--- SKILL: Comment and message on Instagram ---/);
  assert.match(prompt, /sandbox_browse/);
});
// Deleting their comment, the task liked the post first (report c5d67b81): the
// skill says how to delete a comment of theirs and never to touch a heart, and
// sends a signed-out browser to the sign-in page rather than stopping.
test('the Instagram skill deletes a comment by its own menu, never touches a heart, and signs in rather than stops', () => {
  const md = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'skills/instagram-web/SKILL.md'), 'utf8');
  assert.match(md, /## Never touch a heart/);
  assert.match(md, /never click a heart, a "Like" or an "Unlike" unless the\nuser asked for a like/);
  assert.match(md, /## 4\. Deleting a comment of the user's/);
  assert.match(md, /only say it is gone once the comment is no\nlonger there/);
  assert.match(md, /https:\/\/www\.instagram\.com\/accounts\/login\//);
  assert.doesNotMatch(md, /say so and stop/);
  // Run on a page that was not instagram.com's own, reading its cookies threw
  // and the step failed (setup run, 2026-12-07).
  assert.match(md, /try \{ m = document\.cookie\.match\(\/ds_user_id=\(\\d\+\)\/\); \} catch \(_\) \{\}/);
});
// Asked to message someone they already had a conversation with, the task
// went to their profile again and again, which had no Message button
// (setup run, 2026-12-08): the inbox comes first, and pop-ups are closed.
test('the Instagram skill messages someone from the inbox first, and closes pop-ups on the way', () => {
  const md = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'skills/instagram-web/SKILL.md'), 'utf8');
  assert.match(md, /## 5\. Sending a direct message\n\nStart from the inbox/);
  assert.match(md, /https:\/\/www\.instagram\.com\/direct\/inbox\//);
  assert.match(md, /Don't go through their profile/);
  assert.match(md, /## Pop-ups on the way/);
  assert.match(md, /never pick an\noption in one/);
  // Cookie dialogs are declined by the browser itself, on every page
  // (browser_helper.py _clear_in_the_way), so the skill says nothing of them,
  // least of all a button that accepts them.
  assert.doesNotMatch(md, /## Cookie and consent banners/);
  assert.doesNotMatch(md, /Allow all cookies/);
  const prompt = skills.getSkillsForPrompt({ isConnected: () => false }, 'send a dm on instagram to sample.bakery');
  assert.match(prompt, /--- SKILL: Comment and message on Instagram ---/);
});

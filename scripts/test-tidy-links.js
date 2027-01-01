// Links as short as their pages allow (lib/tidy-links.js). Google is a
// stand-in; invented addresses only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { tidyLinks, tidyLink } = require("../lib/tidy-links");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const none = async () => { throw new Error("nothing to ask"); };

test("tracking tags go, and everything else in an address stays as it was", async () => {
  const same = ["https://example.com/a?id=7&page=2#top", "https://example.com/a?sig=a%2Fb%3D&Expires=9", "https://example.com/utm_source=x", "https://example.com/?my_utm_source=1"];
  for (const link of same) assert.equal(tidyLink(link), link);
  assert.equal(tidyLink("https://example.com/a?utm_source=x&utm_medium=y"), "https://example.com/a");
  assert.equal(tidyLink("https://example.com/a?utm_source=x&id=7&fbclid=abc#top"), "https://example.com/a?id=7#top");
  assert.equal(tidyLink("https://example.com/a?id=7&gclid=abc&page=2"), "https://example.com/a?id=7&page=2");
  assert.equal(tidyLink("https://www.google.com/url?q=https://example.com/b%3Futm_source%3Dx&sa=D"), "https://example.com/b");
  assert.equal(tidyLink("https://www.google.com/url?q=javascript:alert(1)"), "https://www.google.com/url?q=javascript:alert(1)");
  assert.equal(await tidyLinks("Read [it](https://example.com/a?utm_source=x), or https://example.com/b?utm_source=y. `curl https://example.com/?utm_source=z`", { get: none }),
    "Read [it](https://example.com/a), or https://example.com/b. `curl https://example.com/?utm_source=z`");
});

const google = (url, asked = []) => async (at, opts = {}) => {
  asked.push(at);
  if (!at.includes("batchexecute")) return { text: async () => '<c-wiz data-n-a-sg="SIGN" data-n-a-ts="1790000000">' };
  assert.match(decodeURIComponent(opts.body), /garturlreq.*1790000000.*SIGN/);
  return { text: async () => `)]}'\n\n${JSON.stringify([["wrb.fr", "Fbv4je", JSON.stringify(["garturlres", url, 1])]])}\n` };
};

test("a Google News link becomes the article's own, asked for once", async () => {
  const asked = [], get = google("https://wire.example.com/story/?a=1&b=2&utm_source=g", asked);
  const long = "https://news.google.com/rss/articles/CBMiAAA_-1?oc=5";
  assert.equal(await tidyLinks(`A story: ${long}\nAgain ${long}`, { get }), "A story: https://wire.example.com/story/?a=1&b=2\nAgain https://wire.example.com/story/?a=1&b=2");
  await tidyLinks(long, { get });
  assert.equal(asked.length, 2, "the page and its answer, then remembered");
});

test("whatever Google does, the link still opens the article", async () => {
  const link = (n) => `https://news.google.com/rss/articles/CBMiBBB${n}?oc=5`;
  const broken = [none, async () => ({ text: async () => "Before you continue" }), google("javascript:alert(1)"), google("https://news.google.com/home"), google(null)];
  for (const [n, get] of broken.entries()) assert.equal(await tidyLinks(link(n), { get }), link(n));
  assert.equal(await tidyLinks(link(1), { get: google("https://wire.example.com/late") }), link(1), "not asked again at once");
});

test("Pulse writes from the article's link, and WhatsApp gets every link tidied, but never in the person's own messages", () => {
  const pulse = read("lib/pulse.js"), wa = read("lib/platforms/whatsapp-linked.js");
  assert.match(pulse, /l\.includes\("NEWS on "\) \? require\("\.\/tidy-links"\)\.tidyLinks\(l\) : l/);
  assert.match(pulse, /const flaggedText = await require\("\.\/tidy-links"\)\.tidyLinks\(/);
  assert.equal(wa.split('await require("../tidy-links").tidyLinks(').length - 1, 3, "a message, a caption and a changed message");
  assert.match(wa, /async function sendAsPerson[\s\S]{0,300}formatWhatsApp\(text\)/);
});

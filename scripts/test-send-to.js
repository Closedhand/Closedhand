// Who a message goes to, on the card before Send: read from the page, from the
// conversation the message box is in. Instagram's card once said "Press Send"
// and named no one (report 4f27969d), and asked who, the reply named someone
// from the list of other chats beside the conversation.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { parseHTML } = require("linkedom");
const { READ_PAGE, card } = require("../lib/send-preview");

async function read(html) {
  const { window, document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  // A page laid out: everything here is on screen.
  window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 100, height: 20, top: 0, left: 0 });
  const context = vm.createContext({ document, location: { href: "https://www.instagram.com/direct/t/1/" },
    getComputedStyle: () => ({ visibility: "visible", display: "block" }), FileReader: class {} });
  return vm.runInContext(`(${READ_PAGE})()`, context);
}

const LIST = `<nav><h2>Messages</h2><a href="/direct/t/9/"><span>C</span><span>C sent an attachment</span></a><a href="/direct/t/1/"><span>closedhand.ai</span></a></nav>`;

test("the conversation's own label names who it goes to", async () => {
  const page = await read(`${LIST}<main><div aria-label="Messages in conversation with closedhand.ai"><p>older message</p></div>
    <div contenteditable="true">Bet you didn't see that coming.</div></main>`);
  assert.deepEqual([...page.fields], ["Bet you didn't see that coming."]);
  assert.equal(page.to, "closedhand.ai");
});

test("else the heading over the conversation, never one from the list of other chats beside it", async () => {
  const page = await read(`${LIST}<section><header><span>closedhand.ai</span><span>Active 2h ago</span></header>
    <div><p>older message</p></div><footer><div contenteditable="true">hello there</div></footer></section>`);
  assert.equal(page.to, "closedhand.ai");
  const whatsapp = await read(`<div id="side"><header>Chats</header><span>Mum</span></div>
    <div id="main"><header><span>Sam Taylor</span></header><footer><div contenteditable="true">On my way</div></footer></div>`);
  assert.equal(whatsapp.to, "Sam Taylor");
});

test("nothing that names the conversation, nothing said; and the card names it only when found", async () => {
  const page = await read(`${LIST}<section><div><p>older message</p></div><div contenteditable="true">hi</div></section>`);
  assert.equal(page.to, null, "the list's 'Messages' heading is no one");
  assert.match(card({ site: "instagram.com", to: "closedhand.ai", text: "hi", files: [] }, null), /^\*\*Press Send to closedhand\.ai on instagram\.com\*\*/);
  assert.match(card({ site: "instagram.com", to: null, text: "hi", files: [] }, null), /^\*\*Press Send on instagram\.com\*\*/);
});

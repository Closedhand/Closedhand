// A step opened in place (a form, a choice, a detail, a window over a list)
// is a step inside the dashboard, never a page of its own: its way out puts
// the person back where they were, and closing the dashboard leaves none open
// (webapp/public/in-place.js). Every such step in the app uses it.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

function page() {
  const body = { name: "body" };
  const document = { body, activeElement: body };
  const el = (name) => ({ name, isConnected: true, focus() { document.activeElement = this; } });
  const window = { scrollY: 0, scrollTo({ top }) { window.scrollY = top; } };
  vm.runInNewContext(read("webapp/public/in-place.js"), { window, document });
  return { window, document, el, inPlace: window.inPlace };
}

test("Back puts the person where they were, scrolled and focused, and a step opened twice keeps the first place", () => {
  const { window, document, el, inPlace } = page();
  const tile = el("tile"); tile.focus(); window.scrollY = 640;
  let closed = 0;
  inPlace.open("connection", () => closed++);
  document.activeElement = el("field"); window.scrollY = 1400;
  inPlace.open("connection", () => closed++);
  inPlace.back("connection");
  assert.equal(window.scrollY, 640);
  assert.equal(document.activeElement, tile);
  assert.equal(inPlace.isOpen("connection"), false);
  assert.equal(closed, 0, "Back is said by the step's own close; it does not close it again");
});

test("a named opener is where focus goes back, for browsers that never focus a clicked button", () => {
  const { window, document, el, inPlace } = page();
  const opener = el("Use anonymously");
  inPlace.open("anonymous", () => {}, opener);
  document.activeElement = el("Pay"); window.scrollY = 300;
  inPlace.back("anonymous");
  assert.equal(document.activeElement, opener);
});

test("an opener can be found again when it is needed, for a list drawn again meanwhile", () => {
  const { document, el, inPlace } = page();
  const drawnAgain = el("Edit, drawn again");
  inPlace.open("project-form", () => {}, () => drawnAgain);
  inPlace.back("project-form");
  assert.equal(document.activeElement, drawnAgain);
});

test("closing the dashboard closes every step, newest first, without taking focus from the chat, and one that declines stays", () => {
  const { window, document, el, inPlace } = page();
  const order = [];
  window.scrollY = 100;
  const field = el("models"); field.focus();
  inPlace.open("llm", () => { order.push("llm"); inPlace.back("llm"); });
  window.scrollY = 900;
  inPlace.open("anonymous", () => { order.push("anonymous"); /* a payment on its way: stays */ });
  inPlace.open("memory", () => { order.push("memory"); inPlace.back("memory"); });
  const chat = { name: "chat box" }; document.activeElement = chat;
  inPlace.leave();
  assert.deepEqual(order, ["memory", "anonymous", "llm"]);
  assert.equal(document.activeElement, chat, "focus stays in the web chat the dashboard closed over");
  assert.equal(window.scrollY, 100, "opened again, it is where it was before the steps");
  assert.equal(inPlace.isOpen("anonymous"), true);
  assert.equal(inPlace.isOpen("llm"), false);
  inPlace.forget("anonymous");
  assert.equal(inPlace.isOpen("anonymous"), false);
});

test("every step opened in place says how it closes, and its close puts the person back", () => {
  const dashboard = read("webapp/views/dashboard.html");
  // Each step: opened with a name, and closed by the code that shuts it.
  for (const name of ["llm", "railway", "wallet-password", "wallet-card", "wallet-address", "rename", "memory", "tell", "agent", "mac", "run", "paste"]) {
    assert.match(dashboard, new RegExp(`inPlace\\.open\\('${name}', `), `${name} opens as a step`);
    assert.match(dashboard, new RegExp(`inPlace\\.(back|forget)\\('${name}'\\)`), `${name} says when it is shut`);
  }
  assert.match(read("webapp/public/connection-catalogue.js"), /window\.inPlace\.open\('connection',\(\)=>closeSetup\(true\)\);/);
  assert.match(read("webapp/public/connection-catalogue.js"), /back\.onclick=\(\)=>closeSetup\(true\);/);
  assert.match(read("webapp/public/projects.js"), /window\.inPlace\.back\("project-form"\);/);
  assert.match(read("webapp/public/account-number-claim.js"), /window\.inPlace\.open\('anonymous', function \(\) \{ if \(!busy && !waiting\) show\(false\); \}, \$\('url-anonymous'\)\);/, "but a payment on its way keeps it open");
  // A filter change closes a detail without pulling focus back to its row.
  assert.match(dashboard, /function setMemoryFilter\(filter\) \{[\s\S]{0,300}closeMemoryPanel\(\);/);
  assert.match(dashboard, /if \(back\) inPlace\.back\('memory'\); else inPlace\.forget\('memory'\);/);
  // The web chat closes them all when the dashboard closes, whichever way it closes.
  assert.match(read("webapp/views/index.html"), /window\.closeDashSlide = function\(\) \{[\s\S]{0,400}if \(inside\.inPlace\) inside\.inPlace\.leave\(\);/);
  assert.doesNotMatch(read("webapp/views/index.html") + dashboard, /closeProjectForms|closeConnectionSetup/, "one way, not one per step");
  // Setup's steps have their way back too: Back from Google's first step, Back
  // from a project of your own to the quick sign-in, Cancel on Microsoft's code.
  const setup = read("webapp/views/setup.html");
  assert.match(setup, /\$\("#g-back"\)\.addEventListener\("click", function \(\) \{ if \(gStep > 1\) \{ gStep--; gSave\(\); gRender\(\); \} else gLeaveSteps\(\); \}\);/);
  assert.doesNotMatch(setup, /\$\("#g-back"\)\.style\.display = gStep === 1 \? "none"/, "Back shows on the first step");
  assert.match(setup, /<div class="g-own-actions">\n\s+<button class="cta" type="button" id="g-start">Set up your Google project<\/button>\n\s+<button class="quiet-link" type="button" id="g-own-back" hidden>Back<\/button>\n\s+<\/div>/);
  assert.match(setup, /function gLeaveOwn\(\) \{ _gOwn = false; gRender\(\); inPlace\.back\("google-own"\); \}/);
  assert.match(setup, /<button class="skip" type="button" id="m-cancel">Cancel<\/button>/);
  assert.match(setup, /function msCancel\(\) \{ clearInterval\(_msTimer\); _msTimer = null; msShow\("intro"\); inPlace\.back\("microsoft-code"\); \}/);
  // Loaded before anything that uses it.
  for (const view of ["webapp/views/dashboard.html", "webapp/views/setup.html"]) {
    const html = read(view);
    assert.ok(html.indexOf('<script src="/in-place.js"></script>') > 0 && html.indexOf('<script src="/in-place.js"></script>') < html.indexOf('<script src="/account-number-claim.js"></script>'), view);
  }
});

test("Connect to Google: Back from the first step returns to the pitch, and Back from a project of your own to the quick sign-in", () => {
  const setup = read("webapp/views/setup.html");
  const start = setup.indexOf("  // --- Connect to Google, six steps inside the card ---"), end = setup.indexOf("  // The file the console gives you");
  const { document, inPlace } = page();
  const nodes = {};
  const $ = (sel) => nodes[sel] ||= { sel, value: "", hidden: false, isConnected: true, style: {}, on: {}, attrs: {},
    classList: { toggle() {}, add() {}, remove() {} }, getAttribute(n) { return this.attrs[n] || null; }, setAttribute(n, v) { this.attrs[n] = v; },
    addEventListener(type, fn) { this.on[type] = fn; }, focus() { document.activeElement = this; } };
  const press = (sel) => $(sel).on.click.call($(sel), { preventDefault() {} });
  const ctx = { $, $all: () => [], inPlace, needsField() {}, navigator: {}, setTimeout() {}, localStorage: { getItem: () => null, setItem() {} } };
  vm.runInNewContext(setup.slice(start, end), ctx);
  ctx.gLoad("fixture");
  // Own project, the steps: Back on step one is there, and goes back to the pitch.
  press("#g-start");
  assert.equal(ctx.gStep, 1);
  assert.notEqual($("#g-back").style.display, "none", "Back shows on the first step");
  press("#g-back");
  assert.equal(ctx.gStep, 0);
  assert.equal($("#g-flow").style.display, "none");
  assert.equal($("#g-start").style.display, "");
  assert.equal(document.activeElement, $("#g-start"));
  assert.equal(inPlace.isOpen("google-steps"), false);
  // With Closedhand's own Google app, a project of your own opens from the
  // quick sign-in and has its Back to it.
  ctx._gQuick = true; ctx.gRender();
  assert.equal($("#g-quick").hidden, false);
  assert.equal($("#g-own-back").hidden, true);
  press("#g-own-open");
  assert.equal($("#g-quick").hidden, true);
  assert.equal($("#g-start").style.display, "");
  assert.equal($("#g-own-back").hidden, false);
  press("#g-own-back");
  assert.equal($("#g-quick").hidden, false);
  assert.equal($("#g-start").style.display, "none");
  assert.equal(document.activeElement, $("#g-own-open"));
  // Without the quick sign-in, the pitch is the start: no Back to show.
  ctx._gQuick = false; ctx.gRender();
  assert.equal($("#g-own-back").hidden, true);
});

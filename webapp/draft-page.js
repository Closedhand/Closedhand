// A mail draft's review page, /draft/<id> (lib/draft-review.js): the draft
// as the mailbox has it now, laid out to read like the email it will be,
// with one Send. Read through the bot each time it opens and kept nowhere:
// the page says so, as someone seeing their email on a page may wonder where
// else it now lives. Send stays in reach at the foot of the screen on a
// phone; once pressed it says it is sending, and the next page draws a tick.
// Edit turns the subject and the wording into fields where they stand, in
// the same type, and Save writes them into the draft in its mailbox; Send
// then sends what was saved. Each file opens: a PDF or picture in the
// browser, anything else downloads.

const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const MAILBOX = { gmail: "Gmail", outlook: "Outlook", imap: "your mailbox" };
const DRAFTS = { gmail: "your Gmail drafts", outlook: "your Outlook drafts", imap: "your mailbox's Drafts folder" };

// "Sam Reed <sam@x.com>, ravi@y.com" as people: a name with its address, or an address.
function people(list) {
  return String(list || "").split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((p) => p.trim()).filter(Boolean).map((p) => {
    const m = p.match(/^"?([^"<]*?)"?\s*<([^>]+)>$/);
    return m ? { name: m[1].trim(), address: m[2].trim() } : { name: "", address: p };
  });
}
const person = (p) => p.name ? `<span class="name" data-own>${esc(p.name)}</span> <span class="addr">${esc(p.address)}</span>` : `<span class="name" data-own>${esc(p.address)}</span>`;
const row = (label, list) => {
  const who = people(list);
  return who.length ? `<dt>${label}</dt><dd>${who.map(person).join('<span class="sep">, </span>')}</dd>` : "";
};

// The wording, and the earlier email a reply carries under it, folded away.
const { split } = require("./draft-words");
const paragraphs = (text) => String(text).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => `<p data-own>${esc(p)}</p>`).join("\n");

const icon = {
  send: '<svg viewBox="0 0 24 24" width="1.125rem" height="1.125rem" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 3 10 14"/><path d="m21 3-7 18-4-7-7-4z"/></svg>',
  clip: '<svg viewBox="0 0 24 24" width="1rem" height="1rem" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21 11-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l8-8"/></svg>',
  out: '<svg viewBox="0 0 24 24" width="0.875rem" height="0.875rem" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>',
  down: '<svg viewBox="0 0 24 24" width="0.875rem" height="0.875rem" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>',
  pen: '<svg viewBox="0 0 24 24" width="1rem" height="1rem" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="1.125rem" height="1.125rem" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
};

// A file the browser shows itself opens in a tab of its own; any other
// downloads (webapp/server.js sendMailFile decides the same way).
const OPENS = /\.(pdf|png|jpe?g|gif|webp)$/i;
function fileLink(id, n, name) {
  const href = `/draft/${encodeURIComponent(id)}/file/${n}/${encodeURIComponent(name)}`;
  return OPENS.test(name)
    ? `<a class="file" href="${esc(href)}" target="_blank" rel="noopener">${icon.clip}<span class="fname" data-own>${esc(name)}</span><span class="how">Open${icon.out}</span></a>`
    : `<a class="file" href="${esc(href)}" download="${esc(name)}">${icon.clip}<span class="fname" data-own>${esc(name)}</span><span class="how">Download${icon.down}</span></a>`;
}

const when = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? "" : `<time datetime="${esc(d.toISOString())}">${esc(d.toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }))}</time>`;
};

// Its address goes to no other site, but to this one it does: under
// no-referrer a browser sends Send's press with its origin as "null", the
// server refuses a write from anywhere but its own page, and Send never sent.
function shell(title, inner, bodyClass = "") {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="same-origin">
<title>${esc(title)}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/fonts.css">
<style>
html { font-size: 100%; }
@media screen and (hover: hover) and (pointer: fine) { html { font-size: 90%; } }
:root { --bg: #f7f3ee; --fg: #241c18; --muted: #75685f; --line: #e3dbd2; --accent: #b9452f; --on-accent: #fff; --head: #efe7de; color-scheme: light; }
@media (prefers-color-scheme: dark) { :root:not([data-theme-pick="light"]) { --bg: #141010; --fg: #efe6d6; --muted: #a2968b; --line: #2f2724; --accent: #d8624b; --on-accent: #fff; --head: #1f1917; color-scheme: dark; } }
:root[data-theme-pick="dark"] { --bg: #141010; --fg: #efe6d6; --muted: #a2968b; --line: #2f2724; --accent: #d8624b; --on-accent: #fff; --head: #1f1917; color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 1rem/1.65 "DM Sans", system-ui, -apple-system, sans-serif; padding: max(1.25rem, env(safe-area-inset-top)) 1.125rem 0; }
main { max-width: 42rem; margin: 0 auto; }
.bar { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding-bottom: 1.125rem; margin-bottom: 1.75rem; border-bottom: 1px solid var(--line); }
.brand { display: flex; align-items: center; gap: 0.5rem; color: var(--muted); font-size: 0.8125rem; text-decoration: none; }
.brand img { width: 1.125rem; height: 1.125rem; filter: brightness(0.11); }
@media (prefers-color-scheme: dark) { :root:not([data-theme-pick="light"]) .brand img { filter: none; } }
:root[data-theme-pick="dark"] .brand img { filter: none; }
.open { display: inline-flex; align-items: center; gap: 0.25rem; font-size: 0.8125rem; color: var(--muted); text-decoration: none; }
.open:hover, .open:focus-visible { color: var(--accent); }
.kicker { margin: 0 0 0.375rem; color: var(--muted); font-size: 0.8125rem; letter-spacing: 0.02em; }
h1 { font-family: Fraunces, Georgia, serif; font-weight: 600; font-size: clamp(1.5rem, 4.5vw, 2rem); line-height: 1.2; margin: 0 0 1.25rem; text-wrap: balance; overflow-wrap: anywhere; }
.notice { margin: 0 0 1.5rem; padding-left: 0.875rem; border-left: 2px solid var(--accent); font-size: 0.9375rem; }
dl.who { display: grid; grid-template-columns: max-content 1fr; gap: 0.375rem 1rem; margin: 0 0 1.75rem; font-size: 0.9375rem; }
dl.who dt { color: var(--muted); }
dl.who dd { margin: 0; overflow-wrap: anywhere; }
.addr { color: var(--muted); font-size: 0.875rem; }
.sep { color: var(--muted); }
.letter { padding-top: 1.5rem; border-top: 1px solid var(--line); font-size: 1.0625rem; line-height: 1.7; }
.letter p { margin: 0 0 1rem; white-space: pre-wrap; overflow-wrap: anywhere; max-width: 66ch; }
details.earlier { margin: 0.5rem 0 1.5rem; color: var(--muted); font-size: 0.9375rem; }
details.earlier summary { cursor: pointer; width: fit-content; }
details.earlier summary:hover { color: var(--accent); }
details.earlier .quoted { margin-top: 0.75rem; padding-left: 0.875rem; border-left: 2px solid var(--line); }
details.earlier .quoted p { margin: 0 0 0.75rem; white-space: pre-wrap; overflow-wrap: anywhere; }
ul.files { list-style: none; padding: 0; margin: 0 0 1.5rem; display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.9375rem; }
a.file { display: flex; align-items: center; gap: 0.5rem; margin: 0 -0.625rem; padding: 0.4375rem 0.625rem; border-radius: 0.5rem; color: inherit; text-decoration: none; transition: background-color 0.15s ease; }
a.file:hover, a.file:focus-visible { background: var(--head); }
a.file:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
a.file .fname { flex: 1; min-width: 0; overflow-wrap: anywhere; }
a.file:hover .fname { text-decoration: underline; text-underline-offset: 0.1875rem; }
a.file svg { flex: none; color: var(--muted); }
a.file .how { display: inline-flex; align-items: center; gap: 0.25rem; flex: none; color: var(--muted); font-size: 0.8125rem; }
a.file:hover .how, a.file:hover .how svg { color: var(--accent); }
.send { position: sticky; bottom: 0; margin: 2rem -1.125rem 0; padding: 0.875rem 1.125rem max(0.875rem, env(safe-area-inset-bottom)); background: var(--bg); border-top: 1px solid var(--line); display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; }
.send .go { font: inherit; font-weight: 600; font-size: 1rem; display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem; min-height: 2.875rem; padding: 0 1.75rem; border: 0; border-radius: 62.4375rem; background: var(--accent); color: var(--on-accent); cursor: pointer; transition: transform 0.12s ease, filter 0.15s ease, opacity 0.2s ease; }
.send .go:hover { filter: brightness(1.06); }
.send .go:active { transform: scale(0.97); }
.send .go:focus-visible, .send .other:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.send .go svg { transition: transform 0.35s cubic-bezier(.2,.8,.2,1); }
.send.sending .go { opacity: 0.75; cursor: default; }
.send.sending .go svg { transform: translate(0.25rem, -0.25rem); }
.send.saving .go svg { animation: breathe 0.9s ease-in-out infinite alternate; }
@keyframes breathe { to { opacity: 0.35; } }
/* Edit is an outlined neutral button beside Send; Cancel a text link beside Save. */
.send .other { font: inherit; font-weight: 600; font-size: 0.9375rem; display: inline-flex; align-items: center; justify-content: center; gap: 0.4375rem; min-height: 2.875rem; padding: 0 1.25rem; border: 1px solid var(--line); border-radius: 62.4375rem; background: transparent; color: var(--fg); text-decoration: none; cursor: pointer; transition: border-color 0.15s ease, transform 0.12s ease; }
.send .other:hover { border-color: var(--muted); }
.send .other:active { transform: scale(0.97); }
.send .quiet { color: var(--muted); font-size: 0.9375rem; text-decoration: none; padding: 0.5rem 0.25rem; }
.send .quiet:hover, .send .quiet:focus-visible { color: var(--accent); text-decoration: underline; }
/* Asking before discarding (ask.js), as every page of the app asks: the question in place of Cancel, the action in red and the way back. */
.ask { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; flex-basis: 100%; width: 100%; margin: 0.25rem 0; }
.ask-text { flex-basis: 100%; margin: 0; font-size: 0.9375rem; color: var(--muted); }
.ask-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.ask .ask-yes, .ask .ask-no { min-height: 2.25rem; padding: 0.3125rem 0.875rem; border: 1px solid; border-radius: 0.375rem; background: transparent; font: inherit; font-size: 0.9375rem; cursor: pointer; }
.ask .ask-yes { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, transparent); }
.ask .ask-yes:hover { background: color-mix(in srgb, var(--accent) 10%, transparent); }
.ask .ask-no { color: var(--fg); border-color: var(--line); }
.ask .ask-no:hover { border-color: var(--muted); }
.ask-yes:focus-visible, .ask-no:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.send .note { margin: 0; flex: 1 1 14rem; color: var(--muted); font-size: 0.8125rem; line-height: 1.45; }
/* On a phone the main button spans what Edit or Cancel leaves, so the line under them is centred. */
@media (max-width: 30rem) { .send .go { flex: 1 1 0; } .send .note { flex-basis: 100%; text-align: center; } }
/* Reading or editing: one form, two ways to show it. */
body:not(.editing) .when-editing, body.editing .when-reading { display: none !important; }
textarea.subject, textarea.wording { display: block; width: 100%; margin: 0; color: var(--fg); resize: none; field-sizing: content; border: 1px solid var(--line); border-radius: 0.75rem; background: var(--head); transition: border-color 0.15s ease, box-shadow 0.15s ease; }
textarea.subject { font-family: Fraunces, Georgia, serif; font-weight: 600; font-size: clamp(1.5rem, 4.5vw, 2rem); line-height: 1.2; padding: 0.375rem 0.625rem; margin: -0.4375rem -0.6875rem 0.8125rem; width: calc(100% + 1.375rem); overflow: hidden; }
textarea.wording { font: 1.0625rem/1.7 "DM Sans", system-ui, -apple-system, sans-serif; padding: 0.875rem 1rem; min-height: 12rem; margin-bottom: 1rem; }
textarea.subject:focus, textarea.wording:focus { outline: none; border-color: color-mix(in srgb, var(--accent) 55%, transparent); box-shadow: 0 0 0 0.1875rem color-mix(in srgb, var(--accent) 14%, transparent); }
body.editing .letter { border-top-color: transparent; }
body.editing .when-editing { animation: arrive 0.22s ease both; }
@keyframes arrive { from { opacity: 0; transform: translateY(0.25rem); } }
.saved { display: flex; align-items: center; gap: 0.375rem; margin: 0 0 1.5rem; color: var(--muted); font-size: 0.9375rem; animation: arrive 0.3s ease both; }
.saved svg { color: var(--accent); }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.done { text-align: center; padding: 3.5rem 0 4rem; }
.done h1 { margin-bottom: 0.5rem; }
.done p { margin: 0 auto 0.5rem; max-width: 30rem; }
.done .note { color: var(--muted); font-size: 0.875rem; }
.tick { width: 4.5rem; height: 4.5rem; margin: 0 auto 1.25rem; display: block; color: var(--accent); }
.tick circle, .tick path { fill: none; stroke: currentColor; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; }
.drawn circle { stroke-dasharray: 152; stroke-dashoffset: 152; animation: draw 0.55s cubic-bezier(.65,0,.35,1) forwards; }
.drawn path { stroke-dasharray: 34; stroke-dashoffset: 34; animation: draw 0.35s cubic-bezier(.65,0,.35,1) 0.45s forwards; }
.drawn { animation: settle 0.4s ease 0.75s both; }
@keyframes draw { to { stroke-dashoffset: 0; } }
@keyframes settle { 0% { transform: scale(1); } 45% { transform: scale(1.08); } 100% { transform: scale(1); } }
@media (prefers-reduced-motion: reduce) { .drawn, .drawn circle, .drawn path, .saved, body.editing .when-editing, .send.saving .go svg { animation: none; stroke-dashoffset: 0; } .send .go, .send .go svg, .send .other { transition: none; } }
a { color: var(--accent); text-underline-offset: 0.1875rem; }
</style></head>
<body${bodyClass ? ` class="${bodyClass}"` : ""}><main>
${inner}
</main>
<script src="/ask.js" defer></script>
<script src="/draft-page.js" defer></script>
</body></html>`;
}

const brand = '<a class="brand" href="/"><img src="/fist.png" alt="">Closedhand</a>';
const tickSvg = (drawn) => `<svg class="tick${drawn ? " drawn" : ""}" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="24"/><path d="m15 27 7.5 7.5L37.5 19"/></svg>`;

// The draft, with Send and Edit. notice: a line above it, when the last
// press did not do what it was for. editing: open on its fields. typed: the
// subject and wording the person last typed, when a save did not go
// through, so nothing they wrote is lost. saved: just saved.
function ready(id, at, notice, { editing = false, typed = null, saved = false } = {}) {
  const d = at.draft || {};
  const { own, earlier } = split(d.body);
  const open = at.open ? `<a class="open" href="${esc(at.open)}" target="_blank" rel="noopener noreferrer">Open in ${esc(MAILBOX[at.kind] || "your mail")}${icon.out}</a>` : "";
  const files = (d.files || []).length ? `<ul class="files" aria-label="Attached">${d.files.map((f, n) => `<li>${fileLink(id, n, f)}</li>`).join("")}</ul>` : "";
  const where = DRAFTS[at.kind] || "your drafts";
  const draftIn = at.kind === "gmail" ? "your Gmail draft" : at.kind === "outlook" ? "your Outlook draft" : "the draft in your mailbox";
  const self = `/draft/${encodeURIComponent(id)}`;
  const subject = typed ? typed.subject : d.subject || "";
  const wording = typed ? typed.body : own;
  return shell(d.subject ? `Draft: ${d.subject}` : "Your draft", `<div class="bar">${brand}${open}</div>
<form class="draft" method="post" action="${self}/save"${typed ? " data-typed" : ""}>
<input type="hidden" name="seen" value="${esc(at.seen)}">
<p class="kicker">Draft, not sent yet</p>
<h1 class="when-reading"${d.subject ? " data-own" : ""}>${esc(d.subject || "No subject")}</h1>
<label class="when-editing"><span class="visually-hidden">Subject</span><textarea class="subject" name="subject" rows="1" placeholder="Subject" autocomplete="off" spellcheck="true"${d.subject ? " required" : ""}>${esc(subject)}</textarea></label>
${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ""}${saved ? `<p class="saved when-reading" role="status">${icon.check}Saved to ${esc(draftIn)}.</p>` : ""}
<dl class="who">${row("To", d.to)}${row("Cc", d.cc)}${row("From", d.from)}</dl>
<article class="letter">
<div class="when-reading">${paragraphs(own) || '<p class="addr">This draft has no wording yet.</p>'}</div>
<label class="when-editing"><span class="visually-hidden">Wording</span><textarea class="wording" name="body" rows="8" placeholder="Write your email" spellcheck="true">${esc(wording)}</textarea></label>
${earlier ? `<details class="earlier"><summary>The email it answers</summary><div class="quoted">${paragraphs(earlier)}</div></details>` : ""}
${files}
</article>
<div class="send when-editing">
<button class="go" type="submit">${icon.check}<span class="label">Save</span></button>
<a class="quiet cancel" href="${self}">Cancel</a>
<p class="note">Saves to ${esc(draftIn)}. Nothing is kept here.</p>
</div>
</form>
<form class="send when-reading" method="post" action="${self}/send">
<input type="hidden" name="seen" value="${esc(at.seen)}">
<button class="go" type="submit">${icon.send}<span class="label">Send</span></button>
<a class="other edit" href="${self}?edit">${icon.pen}Edit</a>
<p class="note">Shown from ${esc(where)}. Nothing is kept here.</p>
</form>`, editing ? "editing" : "");
}

function done(title, lines, { tick = false, drawn = false } = {}) {
  return shell(title, `<div class="bar">${brand}</div>
<div class="done" role="status">
${tick ? tickSvg(drawn) : ""}<h1>${esc(title)}</h1>
${lines.map((l) => `<p${l.note ? ' class="note"' : ""}>${l.html || esc(l.text)}</p>`).join("\n")}
</div>`);
}

// The page for what the bot found (lib/draft-review.js look and send).
function html(id, at = {}, opts = {}) {
  const mailbox = MAILBOX[at.kind] || "your mail";
  switch (at.state) {
    case "ready": return ready(id, at, null, { editing: !!opts.editing });
    case "saved": return ready(id, at, null, { saved: true });
    case "edit-changed": return ready(id, at, `It changed in ${mailbox} while you were editing. Save puts your words in place of that change, or Cancel shows how it reads now.`, { editing: true, typed: at.typed });
    case "save-failed": return ready(id, at, `${mailbox[0].toUpperCase() + mailbox.slice(1)} didn't save your changes just now. Try again.`, { editing: true, typed: at.typed });
    case "changed": return ready(id, at, "It changed since you opened it, so it wasn't sent. This is how it reads now.");
    case "failed": return ready(id, at, `It didn't send: ${mailbox} didn't take it just now. Try again.`);
    case "sent": return at.to
      ? done("Sent", [{ text: `To ${at.to}.` }, { text: "You can close this page.", note: true }], { tick: true, drawn: true })
      : done("Sent", [{ html: at.at ? `This draft went on ${when(at.at)}.` : "This draft has been sent." }], { tick: true });
    case "missing": return done(`It isn't in ${at.kind === "imap" ? "Drafts" : mailbox} any more`, [{ text: "It may have been sent or deleted there." }]);
    case "gone": return done("This link has expired", [{ text: `Review links last a day and keep nothing. If you haven't sent it, it's still in ${DRAFTS[at.kind] || "your drafts"}.` }]);
    default: return done(`${at.kind ? mailbox[0].toUpperCase() + mailbox.slice(1) : "Your mail"} didn't answer`, [{ html: `Try again in a moment. <a href="/draft/${encodeURIComponent(id)}">Reload</a>` }]);
  }
}

module.exports = { html, split, people };

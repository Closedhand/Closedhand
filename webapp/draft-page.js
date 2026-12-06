// A mail draft's review page, /draft/<id> (lib/draft-review.js): the draft
// as the mailbox has it now, laid out to read like the email it will be,
// with one Send. Read through the bot each time it opens and kept nowhere:
// the page says so, as someone seeing their email on a page may wonder where
// else it now lives. Send stays in reach at the foot of the screen on a
// phone; once pressed it says it is sending, and the next page draws a tick.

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
const person = (p) => p.name ? `<span class="name">${esc(p.name)}</span> <span class="addr">${esc(p.address)}</span>` : `<span class="name">${esc(p.address)}</span>`;
const row = (label, list) => {
  const who = people(list);
  return who.length ? `<dt>${label}</dt><dd>${who.map(person).join('<span class="sep">, </span>')}</dd>` : "";
};

// The wording, and the earlier email a reply carries under it, folded away.
function split(body) {
  const lines = String(body || "").replace(/\r\n/g, "\n").split("\n");
  let at = lines.findIndex((l, i) => /^On .{3,300} wrote:\s*$/.test(l.trim()) || /^-{2,}\s*Original Message\s*-{2,}\s*$/i.test(l.trim())
    || (/^>/.test(l) && lines.slice(i).every((x) => /^>/.test(x) || !x.trim())));
  if (at < 0) at = lines.length;
  return { own: lines.slice(0, at).join("\n").trim(), earlier: lines.slice(at).map((l) => l.replace(/^(>\s?)+/, "")).join("\n").trim() };
}
const paragraphs = (text) => String(text).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join("\n");

const icon = {
  send: '<svg viewBox="0 0 24 24" width="1.125rem" height="1.125rem" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 3 10 14"/><path d="m21 3-7 18-4-7-7-4z"/></svg>',
  clip: '<svg viewBox="0 0 24 24" width="1rem" height="1rem" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21 11-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l8-8"/></svg>',
  out: '<svg viewBox="0 0 24 24" width="0.875rem" height="0.875rem" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>',
};

const when = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? "" : `<time datetime="${esc(d.toISOString())}">${esc(d.toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }))}</time>`;
};

// Its address goes to no other site, but to this one it does: under
// no-referrer a browser sends Send's press with its origin as "null", the
// server refuses a write from anywhere but its own page, and Send never sent.
function shell(title, inner) {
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
ul.files { list-style: none; padding: 0; margin: 0 0 1.5rem; display: flex; flex-direction: column; gap: 0.375rem; font-size: 0.9375rem; }
ul.files li { display: flex; align-items: center; gap: 0.5rem; overflow-wrap: anywhere; }
ul.files svg { flex: none; color: var(--muted); }
.send { position: sticky; bottom: 0; margin: 2rem -1.125rem 0; padding: 0.875rem 1.125rem max(0.875rem, env(safe-area-inset-bottom)); background: var(--bg); border-top: 1px solid var(--line); display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; }
.send button { font: inherit; font-weight: 600; font-size: 1rem; display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem; min-height: 2.875rem; padding: 0 1.75rem; border: 0; border-radius: 62.4375rem; background: var(--accent); color: var(--on-accent); cursor: pointer; transition: transform 0.12s ease, filter 0.15s ease, opacity 0.2s ease; }
.send button:hover { filter: brightness(1.06); }
.send button:active { transform: scale(0.97); }
.send button:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.send button svg { transition: transform 0.35s cubic-bezier(.2,.8,.2,1); }
.send.sending button { opacity: 0.75; cursor: default; }
.send.sending button svg { transform: translate(0.25rem, -0.25rem); }
.send .note { margin: 0; flex: 1 1 14rem; color: var(--muted); font-size: 0.8125rem; line-height: 1.45; }
/* On a phone the button spans the bar, so the line under it is centred on it. */
@media (max-width: 30rem) { .send button { flex: 1 1 100%; } .send .note { text-align: center; } }
.change { color: var(--muted); font-size: 0.875rem; margin: 1rem 0 2.5rem; }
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
@media (prefers-reduced-motion: reduce) { .drawn, .drawn circle, .drawn path { animation: none; stroke-dashoffset: 0; } .send button, .send button svg { transition: none; } }
a { color: var(--accent); text-underline-offset: 0.1875rem; }
</style></head>
<body><main>
${inner}
</main>
<script src="/draft-page.js" defer></script>
</body></html>`;
}

const brand = '<a class="brand" href="/"><img src="/fist.png" alt="">Closedhand</a>';
const tickSvg = (drawn) => `<svg class="tick${drawn ? " drawn" : ""}" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="24"/><path d="m15 27 7.5 7.5L37.5 19"/></svg>`;

// The draft, with Send. notice: a line above it, when the last press did not send.
function ready(id, at, notice) {
  const d = at.draft || {};
  const { own, earlier } = split(d.body);
  const open = at.open ? `<a class="open" href="${esc(at.open)}" target="_blank" rel="noopener noreferrer">Open in ${esc(MAILBOX[at.kind] || "your mail")}${icon.out}</a>` : "";
  const files = (d.files || []).length ? `<ul class="files" aria-label="Attached">${d.files.map((f) => `<li>${icon.clip}${esc(f)}</li>`).join("")}</ul>` : "";
  const where = DRAFTS[at.kind] || "your drafts";
  return shell(d.subject ? `Draft: ${d.subject}` : "Your draft", `<div class="bar">${brand}${open}</div>
<p class="kicker">Draft, not sent yet</p>
<h1>${esc(d.subject || "No subject")}</h1>
${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ""}
<dl class="who">${row("To", d.to)}${row("Cc", d.cc)}${row("From", d.from)}</dl>
<article class="letter">
${paragraphs(own) || '<p class="addr">This draft has no wording yet.</p>'}
${earlier ? `<details class="earlier"><summary>The email it answers</summary><div class="quoted">${paragraphs(earlier)}</div></details>` : ""}
${files}
</article>
<form class="send" method="post" action="/draft/${encodeURIComponent(id)}/send">
<input type="hidden" name="seen" value="${esc(at.seen)}">
<button type="submit">${icon.send}<span class="label">Send</span></button>
<p class="note">Shown from ${esc(where)}. Nothing is kept here.</p>
</form>
<p class="change">To change it, tell Closedhand what to change${at.kind === "gmail" ? ", or edit it in Gmail" : at.kind === "outlook" ? ", or edit it in Outlook" : ""}.</p>`);
}

function done(title, lines, { tick = false, drawn = false } = {}) {
  return shell(title, `<div class="bar">${brand}</div>
<div class="done" role="status">
${tick ? tickSvg(drawn) : ""}<h1>${esc(title)}</h1>
${lines.map((l) => `<p${l.note ? ' class="note"' : ""}>${l.html || esc(l.text)}</p>`).join("\n")}
</div>`);
}

// The page for what the bot found (lib/draft-review.js look and send).
function html(id, at = {}) {
  const mailbox = MAILBOX[at.kind] || "your mail";
  switch (at.state) {
    case "ready": return ready(id, at);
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

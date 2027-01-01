// lib/prompt-steady.js: the chat's instructions stay as they were sent while
// the cache holding them is warm, so a message reads the conversation back
// from cache instead of storing all of it again.
//
// A provider caches the start of a request: the tools, then the system
// prompt, then the conversation. Any change in the system prompt (a fact
// Closedhand pinned by itself, a file a task left on the sandbox computer,
// the Mac connecting) made everything after it new, so the next message
// stored the whole conversation again: 130,000 tokens at the hour's write
// price, about 52 cents on Sonnet, at the start of most messages of a day.
// Every provider that caches a repeated start (Anthropic, DeepSeek, OpenAI)
// lost it the same way.
//
// So the instructions are kept as sent for as long as the cache holds them,
// an hour after their last use, and what has changed since rides with the
// message (lib/engine.js buildVolatileSystemTail), which is sent fresh each
// time anyway: lines added or changed, and lines no longer true. A change too
// large to say that way, or a cache gone cold, sends them afresh. Kept in
// memory: a restart starts afresh. The cache lasts an hour from its last
// read and keep-ready reads it every 55 minutes, so 58 minutes is still warm.

const KEEP_MS = 58 * 60 * 1000;
const MAX_CHANGED = 6000;
const _kept = new Map(); // key -> { text, at }

const linesOf = (text) => String(text || "").split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());

// What changed between the instructions as sent and as they are now, as the
// lines to read instead, and the lines no longer true.
function changes(sent, now) {
  const before = new Set(linesOf(sent)), after = new Set(linesOf(now));
  const added = linesOf(now).filter((l) => !before.has(l));
  const gone = linesOf(sent).filter((l) => !after.has(l));
  return { added, gone, size: [...added, ...gone].join("\n").length };
}

// The parts of the instructions a change falls in, by their headings (a line
// in capitals ending with a colon), for the log: which part keeps changing,
// never what it says.
const HEADING = /^([A-Z][A-Z0-9 &'()\/,.-]{2,60}):/;
function partsOf(text, lines) {
  const at = new Map();
  let part = "the opening";
  for (const l of linesOf(text)) { const m = l.match(HEADING); if (m) part = m[1].trim(); if (!at.has(l)) at.set(l, part); }
  return [...new Set(lines.map((l) => at.get(l) || "the opening"))];
}

// The note that rides with the message when the instructions kept differ
// from the current ones.
function note({ added, gone }) {
  if (!added.length && !gone.length) return "";
  return "UPDATED SINCE YOUR INSTRUCTIONS WERE SET (these hold now; where they differ from your instructions above, follow these):"
    + (added.length ? "\n" + added.join("\n") : "")
    + (gone.length ? "\nNo longer true:\n" + gone.map((l) => "- " + l.replace(/^[-\s]+/, "")).join("\n") : "");
}

// The instructions to send now, and what has changed since they were set.
// key: one per person and kind of prompt. fresh: the instructions as they
// are now. Returns { text, changed, kept }.
function steady(key, fresh, now = Date.now()) {
  const kept = _kept.get(key);
  if (!kept || now - kept.at > KEEP_MS || kept.text === fresh) {
    _kept.set(key, { text: fresh, at: now });
    return { text: fresh, changed: "", kept: false, why: !kept ? "first" : kept.text === fresh ? "same" : "cold" };
  }
  const c = changes(kept.text, fresh);
  if (c.size > MAX_CHANGED) {
    _kept.set(key, { text: fresh, at: now });
    return { text: fresh, changed: "", kept: false, why: "large", lines: c.added.length + c.gone.length };
  }
  kept.at = now;
  const parts = [...new Set([...partsOf(fresh, c.added), ...partsOf(kept.text, c.gone)])];
  return { text: kept.text, changed: note(c), kept: true, why: "kept", lines: c.added.length + c.gone.length, parts };
}

// Read from cache by something else (keep-ready's ping): the hour starts again.
function touch(key, now = Date.now()) {
  const kept = _kept.get(key);
  if (kept) kept.at = now;
}

// The instructions as kept, for a request that must match the next
// message's (keep-ready), or null.
function current(key, now = Date.now()) {
  const kept = _kept.get(key);
  return kept && now - kept.at <= KEEP_MS ? kept.text : null;
}

function forget(key) { _kept.delete(key); }

module.exports = { steady, touch, current, forget, changes, note, partsOf, KEEP_MS, MAX_CHANGED };

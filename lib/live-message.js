// One message in a chat app that follows a turn while Closedhand works on it,
// so the wait never looks stuck: what Closedhand is doing, then the reply's
// words as they are written, and at the end the reply itself, in the same
// bubble. A chat app shows a message whole or not at all, so the message is
// sent once and edited as things change, never faster than the app takes
// kindly. Linked WhatsApp uses it (lib/platforms/whatsapp-linked.js).
//
//   send(text) -> what was sent        edit(sent, text)        remove(sent)
//   onSent(sent): each message it sends, so a background task's can be taken
//   away after a restart (lib/task-line.js). onEachSent(fn) sets it later,
//   starting with the message showing: a turn's line handed on to a task.
//
// Words still being written end in an ellipsis, a step is in italics: neither
// reads as the finished reply, which takes their place unmarked.
const { shownSoFar } = require("./reply-as-written");

const MOST = 3500; // of a reply still being written; the finished one is the caller's to fit
// How long a reply goes before anything says Closedhand is on it: "Thinking…"
// here, and the thinking mark on their message (lib/platforms/). A quick
// reply just arrives; "Cool thanks" once had a 🤔 and "Thinking…" first.
const THINK_AFTER_MS = 2500;

function create({ send, edit, remove = null, onSent: told = null, thinkAfter = THINK_AFTER_MS, wordsFrom = 40, gap = 1300, now = Date.now }) {
  let onSent = told;
  let sent = null, going = null, showing = "", timer = null, lastAt = 0;
  let step = "", words = "", waited = false, closed = false;
  const left = [];
  const wanted = () => (words.length >= wordsFrom ? shownSoFar(words).slice(0, MOST) + " …" : step ? `_${step}…_` : waited ? "_Thinking…_" : "");

  function flush() {
    timer = null;
    if (closed || going) return;
    const text = wanted();
    if (!text || text === showing) return;
    showing = text;
    lastAt = now();
    going = (sent ? Promise.resolve(edit(sent, text)) : Promise.resolve(send(text)).then((s) => { sent = s || null; if (sent && onSent) onSent(sent); }))
      .catch(() => {})
      .finally(() => { going = null; if (!closed && wanted() !== showing) touch(); });
  }
  function touch() {
    if (closed || timer) return;
    timer = setTimeout(flush, Math.max(0, lastAt + gap - now()));
  }
  // Nothing to say for a while still gets a sign of life.
  const patience = setTimeout(() => { waited = true; touch(); }, thinkAfter);

  return {
    // What Closedhand has started doing ("Searching your email").
    step(description) { step = String(description || "").replace(/[\s.…]+$/, ""); waited = true; touch(); },
    // More of the reply's words, as written.
    words(text) { words += String(text || ""); touch(); },
    // What was written was not the reply: back to what Closedhand is doing.
    reset() { words = ""; touch(); },
    // Answered already (a no's line, lib/confirmation.js noLine): no
    // "Thinking…" for the rest, though words written still show.
    quiet() { clearTimeout(patience); },
    // Each message it sends from now on, and the one showing, goes to fn.
    onEachSent(fn) { onSent = fn; if (sent && fn) fn(sent); },
    // The person wrote meanwhile: the message goes below what they wrote, so
    // the reply it becomes comes after what it answers. Edited into the
    // reply where it first stood, the answer to a follow-up sat above the
    // follow-up. Sent anew with what it shows; the old one is taken away.
    async moveDown() {
      if (closed || !sent || !remove) return false;
      if (going) await going;
      if (closed || !sent) return false;
      const old = sent;
      sent = null; showing = "";
      clearTimeout(timer); timer = null;
      await Promise.resolve(remove(old)).catch(() => { left.push(old); });
      flush();
      return true;
    },
    // Its messages that could not be taken away (lib/task-line.js).
    left: () => left,
    // The turn is over. With the reply's text, the message becomes it: true
    // when it did, false when the caller should send the reply itself (no
    // message was ever sent, or it could not be changed and was taken away).
    // With nothing, the message is taken away.
    async finish(text) {
      closed = true;
      clearTimeout(timer); clearTimeout(patience);
      if (going) await going;
      if (!sent) return false;
      if (text) {
        try { await edit(sent, text); return true; } catch (_) { /* taken away below */ }
      }
      if (remove) await Promise.resolve(remove(sent)).catch(() => { left.push(sent); });
      return false;
    },
  };
}

module.exports = { create, THINK_AFTER_MS };

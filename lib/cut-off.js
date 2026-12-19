// lib/cut-off.js: a reply the output limit cut off, said to be cut off. Asked
// again with more room (lib/task-model.js moreRoom) it usually finishes; when
// it still stops, or asking again fails, what was written is kept and goes
// out marked, never as if it were whole: a reply once ended mid-sentence
// inside a diagram whose code block never closed, and read as broken.
const LINE = "That reply got cut off before the end. Say \"go on\" and I'll finish it.";

function marked(text) {
  let out = String(text || "").trimEnd();
  if (!out) return out;
  // A code block left open swallows everything after it.
  if (((out.match(/^\s*```/gm) || []).length) % 2 === 1) out += "\n```";
  return `${out}\n\n${LINE}`;
}

module.exports = { marked, LINE };

// Edits to a page or a run's answer (agent_report_update `edits`): each
// replaces text found exactly once, in order, and either all apply or none
// do, so a page is never left half changed. An edit that cannot apply says
// why, so the next call can fix it rather than rewrite the whole page.

function applyEdits(content, edits) {
  let text = String(content || "");
  for (const [i, edit] of (edits || []).entries()) {
    const which = edits.length > 1 ? `Edit ${i + 1}` : "The edit";
    const oldText = String(edit?.old_text ?? "");
    const newText = String(edit?.new_text ?? "");
    if (!oldText) return { error: `${which} has no old_text: copy the text to replace from the page as agent_report_read gives it. Nothing was changed.` };
    const at = text.indexOf(oldText);
    if (at < 0) return { error: `${which}: its old_text is not on the page. Copy it exactly from agent_report_read. Nothing was changed.` };
    if (text.indexOf(oldText, at + 1) >= 0) return { error: `${which}: its old_text is on the page more than once. Include more of the text around it. Nothing was changed.` };
    text = text.slice(0, at) + newText + text.slice(at + oldText.length);
  }
  return { content: text };
}

// Said with a page as it is read, where the next step is chosen: asked to
// add one flight it had just found, the chat read the page and then searched
// the mailbox again for every flight on it.
const READ_NOTE = "To change this page as asked, edit it now (agent_report_update with edits) using what this conversation already holds. Look up only a detail that change needs and you do not have. If other parts may be wrong or missing, say so after the edit and offer to check; do not check now.";

module.exports = { applyEdits, READ_NOTE };

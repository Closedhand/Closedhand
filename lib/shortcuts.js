// lib/shortcuts.js: the one message Closedhand pins at the top of each chat
// app's chat with it: where the dashboard is, what a project is for, that
// Closedhand explains itself when asked (lib/how-it-works.js), and both
// shortcuts that work in every place they talk to it (/bug, /clear). "Nothing
// to organise" read as if Closedhand had found nothing of theirs, and /clear
// was left out (2026-12-09). WhatsApp shows the link as text (lib/platforms/whatsapp-linked.js);
// Telegram turns it into an "Open dashboard" button that opens the dashboard
// inside Telegram (lib/telegram-in-app.js, lib/platforms/telegram.js).
//
// The same tips, in the same words, are in the message that ends introductions
// wherever they end (lib/onboarding.js welcomeText), so the web chat, which
// has its Dashboard button and nothing pinned, has them too. Each leads with
// its point in bold: given plain, "There's nothing to organise" read as a reply
// to something the person said (2026-12-09).

const TIPS = ["**Projects for bigger things.** A move or a trip can have its own conversation and files, and I’ll offer one when it comes up.",
  "**Ask me how anything works.** Send **/bug** to report a problem, or **/clear** to delete our conversation history (I’ll check first)."];

function shortcutsText(url) {
  return ["I’m pinning this so your dashboard is easy to find.", url ? `Your dashboard: ${url}` : "Your dashboard opens on the computer running Closedhand.", ...TIPS].join("\n\n");
}

module.exports = { shortcutsText, TIPS };

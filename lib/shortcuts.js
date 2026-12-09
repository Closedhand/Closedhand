// lib/shortcuts.js: the one message Closedhand pins at the top of each chat
// app's chat with it: where the dashboard is, that most things need no
// sorting and what a project is for, that Closedhand explains itself when
// asked (lib/how-it-works.js), and how to report a problem from any chat app. The conversation comes before projects: straight after the
// dashboard, projects read as something to do with the link (2026-12-06). WhatsApp shows the link as text (lib/platforms/whatsapp-linked.js);
// Telegram turns it into an "Open dashboard" button that opens the dashboard
// inside Telegram (lib/telegram-in-app.js, lib/platforms/telegram.js).
//
// The same tips, in the same words, are in the message that ends introductions
// wherever they end (lib/onboarding.js welcomeText), so the web chat, which
// has its Dashboard button and nothing pinned, has them too. Each leads with
// its point in bold: given plain, "There's nothing to organise" read as a reply
// to something the person said (2026-12-09).

const TIPS = ["**Nothing to organise.** Most of what we talk about simply carries on in our conversation. Anything that runs for weeks, like a move or a trip, can become a **project** with its own conversation and files, and I’ll offer when one comes up.",
  "**Ask me how anything works**, or send **/bug** if something goes wrong."];

function shortcutsText(url) {
  return ["I’m pinning this so your dashboard is easy to find.", url ? `Your dashboard: ${url}` : "Your dashboard opens on the computer running Closedhand.", ...TIPS].join("\n\n");
}

module.exports = { shortcutsText, TIPS };

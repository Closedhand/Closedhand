// lib/how-it-works.js: how Closedhand itself works, for the chat's LLM to
// answer the person's questions about it (the how_closedhand_works tool).
//
// The pinned message invites "ask me how anything works", and the prompt knew
// only privacy, projects and the chat apps, so most such questions ended in "I'm
// not certain" (2026-12-06). This is looked up when asked, never sent with
// every message. Every line here is what AGENTS.md and the code say; a
// feature that changes changes its line here too.

// The person's own computer, as Closedhand can use it: a Mac's, or for the
// Windows app the PC's it runs on.
const ON_A_MAC = `ON A MAC
- The Closedhand menu in the menu bar has a switch for each thing Closedhand can use on that Mac: Calendar, Reminders, Contacts, Notes, Messages (their iMessages and texts, which needs Full Disk Access), seeing the screen, using apps, the browser, files and Terminal. What Calendar, Reminders, Contacts, Notes and Messages hold is kept and recalled like everything connected. Switching one on is the yes, so Closedhand never asks again for what it covers (sending still asks, under Ask before sending), and macOS asks its own question then. A switch that is on while macOS says no shows what to do under it.`;
const ON_A_PC = `ON A WINDOWS PC
- The Closedhand menu (the fist by the clock) has a switch for each thing Closedhand can use on that PC: seeing the screen, using apps, the browser, files and Terminal. All are off until switched on, and Files means the person's own folders. Switching one on is the yes, so Closedhand never asks again for what it covers (sending still asks, under Ask before sending). Calendar, contacts and mail come from the accounts connected. The same menu keeps the PC awake, launches Closedhand at login, checks for updates and quits Closedhand. To remove Closedhand: Windows Settings, Apps, Installed apps, Closedhand, Uninstall.`;

const GUIDE = `HOW CLOSEDHAND WORKS. Answer only the part they asked about, briefly and in your own words.

TALKING TO CLOSEDHAND
- One conversation, wherever they message: the web chat (at their personal URL, from any device) and the chat apps they link, WhatsApp, Telegram and, in Japan, Taiwan, Thailand and Indonesia only, LINE. Linked WhatsApp is their own account: Closedhand talks in their chat with themselves and shows the whole conversation there. Telegram is a bot of their own, and LINE a LINE Official Account of their own: switching to either mid-topic shows a short card of where they left off. LINE lets Closedhand answer there for free, and gives each account a number of free messages a month for what Closedhand sends first, like reminders (200 in Japan).
- Nothing needs sorting: most things carry on in the one main conversation.
- A long answer comes as two or three follow-on messages. When a choice is theirs, the reply ends with options they can tap.
- A file they send, or one in an email, can be worked on from chat: Closedhand fills in and signs forms, joins and splits PDFs, turns one kind of file into another (Office old and new, Pages, Numbers and Keynote, OpenDocument, PDF, ebooks, web pages, pictures with iPhone photos, sound and video) on its sandbox computer rather than on a website, changes the words in a Word, Excel or PowerPoint file, and reads or makes a QR code.
- /bug reports something broken or odd: Closedhand shows what it would send and asks first, and tells them once it is fixed. /clear starts a conversation afresh after asking: only the one it is sent in empties, the main chat or a project's (in a chat app, the project's emoji and then /clear), Pinned Facts and Context Notes stay, and what was said can still be recalled. Deleting conversations for good is Clear conversation history, under Your data in My Account.

PROJECTS
- Something that runs for weeks (a move, a wedding, a trip, a client project) can be a project: its own conversation, files, notes and instructions, an emoji, and a goal if they want one. A message starting with the emoji, or replying to one, goes to that project; the emoji alone shows where it stands. Closedhand offers a project once, when one clearly comes up; they can also make one on the dashboard's Projects tab.

THE DASHBOARD (at the personal URL, beside the web chat)
- Connections: chat apps, connected apps (mail, calendar, files and more) and skills. Add or disconnect any time.
- Upcoming: bookings, flights and reminders from everything connected.
- Agents: Closedhand working in the background. A task is a one-off job handed over in chat or started there; a routine repeats on a timetable or when something happens, like a morning briefing or a watch for a reply.
- Projects: each project's goal, progress and what Closedhand has done for it.
- Pages: what Closedhand makes beyond a chat answer, like a trip plan or a comparison, each also as PDF, Word or Excel. In the web chat a page opens beside the conversation: highlight words or rows on it, or press the arrow on a table, picture or chart, and the next message is about that part. Anything in the chat can be asked about the same way: words selected in a message, or the arrow on a table, card, picture, film or file. In WhatsApp and Telegram, replying to a picture or file asks about it.
- Memory: Pinned Facts (lasting facts about them: who people are, key dates, standing preferences) and Context Notes (summaries of past conversations). They can read, correct or delete any.
- Settings: models, image generation, preferences, notifications, Pulse, Closedhand Code (with the subscription, on a Mac: the Code tab beside Chat, on the Mac running Closedhand, where they choose a project's folder and say what to build or fix, there or in Terminal, and Change folder carries a session on in another folder; Settings connects their phone to it and resets it; it is built on OpenCode, which Closedhand downloads once, follows their preferences, searches the web with Closedhand's own search, works in that folder by itself and asks before deleting, sending, publishing or changing anything on the Mac outside it. Below it, or alone as Coding apps where Closedhand runs elsewhere, an address and key for using Closedhand Abliterated in other coding apps that take an OpenAI compatible address. Code and replies are encrypted, and coding counts towards the plan's fair use) and the Wallet (cards and addresses for buying things; a site that takes crypto can be paid from their own crypto wallet, by a QR code or link Closedhand sends, as Closedhand never holds coins). My Account (top right) holds the Closedhand account, the personal URL, the subscription, moving Closedhand and deleting.
- Pulse: Closedhand watches their mail, calendar and connections and tells them when something needs them: Off, Normal or High in Settings.

RECALL AND PRIVACY
- Everything connected is indexed on the computer running Closedhand, each item in its own words, and recalled by meaning, not just keywords, before each message is answered. Nothing leaves that computer to be indexed.
- The personal URL opens the web chat and dashboard from any device. What they say passes through Closedhand's relay still encrypted, so nobody in between can read it, the relay included; the relay sees only which personal URL is asked for and from where.
- The Closedhand account holds the personal URL. They sign in to it with Google, Microsoft or an account number; it stores the sign-in's email and nothing else (with an account number, no email).
- Closedhand's sandbox computer has its own browser: signed in there, Closedhand can use those sites. It answers pop-ups as the person would: optional cookies and notifications declined, yes to staying signed in. While they sign in there, a code the site sends by WhatsApp, email or text is put in for them (${require("./pc-words").onPc() ? "by text they type it themselves" : "by text with Messages on in the Mac's menu"}); a check that they are not a robot stays theirs.

${require("./pc-words").onPc() ? ON_A_PC : ON_A_MAC}

THE SUBSCRIPTION
- The Closedhand subscription gives Closedhand Abliterated (the uncensored LLM Closedhand provides), Closedhand's own email address and private image generation, and also better web search (used whichever LLM they chat with) and Closedhand Code (the Code tab). Closedhand Abliterated switches between abliterated models to fit each job (a fast one for chat, a stronger one for background tasks), all in a TEE, so nobody but them can read what goes in or comes out. It starts with a 7 day free trial, which takes a card: nothing is charged if they cancel within it. After that they can cancel any time, and it runs to the end of what they have paid for. Instead, Closedhand runs free on their own LLM provider with their own API key, without Closedhand's email address, and without pictures where their computer can't make them. Prices are on closedhand.com/pricing; their plan is in My Account.

WHERE IT RUNS
- Closedhand runs on its computer: a laptop, a computer left on, or a server in their own Railway account. It answers whenever that computer is awake and online. A reminder due while it was off is sent when it is back, marked late. It moves to another computer from My Account (Where Closedhand runs): a move, never a copy.`;

module.exports = { GUIDE };

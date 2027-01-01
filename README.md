# Closedhand

Uncensored personal AI, with no company in between. Your data and conversations can be read by nobody but you.

Closedhand is a private AI assistant that runs on your own computer. Connect any app or service you use, from your mail and chats to your files, bank and work tools, and none of it ever needs to leave your computer. Talk to Closedhand in WhatsApp, Telegram, LINE or the web chat. Closedhand recalls by meaning, not just keywords, across everything you connect, so a question about something mentioned once in a chat or an email months ago gets its answer straight away. Closedhand also speaks up before you ask when something needs you, such as a delayed flight that puts a connection at risk, and takes on tasks and routines in the background while you get on with your day.

## Why Closedhand

Assistants from the big AI labs run on their servers, with their models, on their terms. Closedhand runs on a computer you control, works with any large language model (LLM), including uncensored ones, and serves only you.

**Your data stays with you.** Aside from the track record of large tech companies holding your data, AI is making hacking cheaper, faster and easier. Any company sitting on the private data of millions of people is a prized target. Closedhand keeps everything on a machine you control and sends your data straight from there to whichever LLM you choose, so your conversations, mail, files and anything else you connect never touch closedhand.com or any other company in between.

**Your LLM can be local too.** Models keep getting smarter and smaller, and today's best will soon run well on an ordinary laptop. Running a model fully locally means nothing if the harness around it (the software that lets it remember, search and act for you) sends your data back to the company that made it. Closedhand is a harness that runs entirely on your machine and doesn't report back to anyone, and it's simple enough for anyone to set up. Pair it with a local model and your conversations are completely sealed, with no company able to see what you ask.

**Any LLM, no bias.** Every frontier lab's assistant runs on that lab's models. Closedhand has no model of its own to push, so it works with any LLM from any provider and you can switch the day a better one comes out because its only loyalty is to giving you the best possible results. If you'd rather not manage model keys yourself, Closedhand uses Closedhand Abliterated by default, which switches between uncensored models to fit each job, every one running in a TEE so nobody but you can read anything that goes in or comes out.

**Closedhand can't police you.** Closed assistants check your conversations against their owner's rules and can refuse, flag or ban you for whatever that company decides is misuse. The same company can raise prices, withdraw a model overnight or cut users off when a government tells it to, which leaves you with a restricted, revocable version of the technology while the company and its partners get the real thing. An open model you've downloaded can't be taken back, and Closedhand runs any of them, including uncensored and abliterated ones (open models with their built-in refusals stripped out), with the same memory, connections and tools as any other LLM, which makes it the agent closed AI can never be.

**It can know everything, because nothing leaves your custody.** A personal assistant is only as good as what it knows about you, which forces a trade between privacy and usefulness that closed assistants can never escape, since the more you give them, the more a company holds. Closedhand removes that trade by keeping everything on your machine so you can give it your email, health records and bank statements and they stay exactly where they already were, owned only by you.

**It already knows your world.** Closedhand's Preemptive Context Layer (PCL) keeps one live picture of everything you connect and checks it before the LLM even reads your message, so every answer starts from what you've said, sent and planned. The design is open at [closedhand.com/pcl](https://closedhand.com/pcl) for anyone to use.

**It comes to you.** It lives in the chat apps you already use, so there's no extra app to download on your phone, and with Pulse turned on it watches your connected services and messages you when something needs you or when a heads-up would help.

**It's yours.** Closedhand is free and open source under the Apache 2.0 licence, with no subscription required, no terms that can be changed to take back the code you run, and nothing you can't modify. You own it.

## Get started

**The Mac app.** Download Closedhand for Mac from the [latest release](https://github.com/Closedhand/Closedhand/releases/latest), open the downloaded file and double-click Closedhand, which adds itself to Applications and opens. It needs an Apple Silicon Mac with macOS 14 or later. It runs from the menu bar, opens the setup page the first time, and can work with that Mac's files and apps through permissions you choose. Your data lives in `~/Library/Application Support/ClosedHand`. The app is signed and notarised, and its source is in [`desktop/`](desktop/).

**The Windows app.** Download [Closedhand-Setup.exe](https://github.com/Closedhand/Closedhand/releases/latest/download/Closedhand-Setup.exe) from the latest release and open it. It needs Windows 11, or Windows 10 with its updates, and about 12 GB free. The app is not signed yet, so Windows may say it protected your PC: press More info, then Run anyway. It sets up a small Linux of its own (WSL) for Closedhand to run in, sits by the clock, opens the setup page the first time, and can work with that PC's files and apps through permissions you choose. Uninstalling it from Windows Settings removes everything it kept on that PC. Its source is in [`windows/`](windows/).

**Docker**, on a Mac, a Windows PC, Linux or a rented server. Docker runs each part of Closedhand (the assistant, the dashboard, its database and the sandbox computer) in its own sealed-off container, so nothing else needs installing. On a Mac or a Windows PC that means [Docker Desktop](https://www.docker.com/products/docker-desktop/), free for personal use; on Linux, [Docker Engine](https://docs.docker.com/engine/install/). Then run:

```sh
curl -fsSL https://closedhand.com/install | sh
```

On Windows, open Docker Desktop, then run this in PowerShell instead:

```powershell
irm https://closedhand.com/install.ps1 | iex
```

Or, if piping a script into your shell is what you self-host to avoid, download it, read it (it is short) and run it:

```sh
curl -fsSL https://raw.githubusercontent.com/Closedhand/Closedhand/main/install.sh -o install.sh
less install.sh
sh install.sh
```

It checks for Docker, clones this repo, writes a `.env` with generated secrets, downloads pre-built images (nothing compiles on your machine) and starts everything. The same by hand:

```sh
git clone https://github.com/Closedhand/Closedhand.git closedhand
cd closedhand
cp .env.example .env
docker compose up -d
```

If you run Closedhand with Docker on a Mac, it can use that Mac’s files and apps through the optional Closedhand Bridge app: download it from your dashboard and install it on the same Mac. Choose what to allow from Bridge in the menu bar.

Working on Closedhand itself? Build from source with `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build` (or `CLOSEDHAND_BUILD=1 sh install.sh`).

**Setup.** The setup page opens in your browser (or at **http://localhost:3000**) and ticks off each step as it sees it done:

1. **Models.** Closedhand Abliterated, the uncensored LLM Closedhand provides, which comes with the Closedhand subscription and its 7 day free trial, or your own LLM provider, free.
2. **A password** for your dashboard.
3. **Email and calendar.** Google, Microsoft or both. Google takes one sign-in through Closedhand's own Google app, or about five minutes through a free Google Cloud project of your own, which setup walks you through.
4. **Your personal URL**, so you can open Closedhand from your phone or any browser.
5. **Chat apps.** WhatsApp, linked the way WhatsApp on a laptop is, with Closedhand in your "Message Yourself" chat. Or Telegram, with a bot of its own. In Japan, Taiwan, Thailand and Indonesia, also LINE, with a free LINE Official Account of its own.

By the time you say hello, Closedhand has already read your inbox and calendar.

## What it does

**Chat that acts.** Closedhand answers, and it also sends mail, books calendar events, sets reminders, tracks flights and runs tasks in the background that report back when they're done. Sending a message on your behalf or spending money is put to you first, unless your rules say otherwise.

**Memory.** Pinned Facts about you, Context Notes from past conversations, every message of every chat and your documents, all recalled by meaning, not just keywords. Ask "what did the accountant say about the deadline" and it finds the thread though you never said "email"; ask for an invoice number and it matches the number itself. You can read, correct and delete any of it: facts and notes in Memory on the dashboard, messages in the web chat.

**Search.** Your files, PDFs, scans, pictures and recordings, found by what is in them.

**Pulse.** When it is on, Closedhand checks your connected services and messages you when something needs your attention: a delayed flight, a reply you were waiting for, a clash in your plans.

**Projects.** A move, a wedding or a client gets its own conversation, notes and files, and an emoji that files a message into it from any chat app.

**Pages.** When something works better as a page than a chat reply, Closedhand makes one, with PDF, Word and Excel versions, and keeps it under Pages on the dashboard.

**The sandbox computer.** Closedhand browses and runs code on its sandbox computer, which has its own Chrome and files that survive restarts. It can't see your files or the rest of the computer it runs on unless you connect them yourself. Watch it work beside the chat, or open it any time with the cube at the top of the web chat.

**Connect anything.** Paste an MCP server's web address, the `npx` or `uvx` command from its README or its JSON block, and Closedhand connects to it; skill files work the same way, and each is checked for prompt injection and impersonation before it is switched on. Calendars over CalDAV (iCloud, Fastmail, Nextcloud) need no Google or Microsoft at all, and bank accounts connect read-only through SimpleFIN (US) or Lunch Flow (UK and EU).

**A dashboard that tells the truth.** Connections, tasks, projects, pages, Memory and a usage tab that shows what your own LLM provider charges, feature by feature, from its own numbers.

## LLMs

By default Closedhand uses Closedhand Abliterated: abliterated models that closedhand.com hands out, which Closedhand switches between to fit each job (a fast one for chat, a stronger one for background tasks). Every one runs in a TEE, so nobody but you can read anything that goes in or comes out. When a better abliterated model can run in a TEE, Closedhand tries it on everyday jobs and takes it on only if it does better. Closedhand Abliterated comes with the Closedhand subscription, which starts with a 7 day free trial, once per person, then renews monthly or every 6 or 12 months, or paid ahead in crypto for 3, 6 or 9 months. The subscription's page is [closedhand.com/pricing](https://closedhand.com/pricing).

Closedhand is also free software and works with any LLM you choose, free ones included: Anthropic, DeepInfra, DeepSeek, Gemini, Groq, Moonshot, OpenAI, OpenRouter, xAI, any OpenAI-compatible endpoint, or a model running on your own computer. The LLM provider you choose sees what you ask under its own terms; with a model on your own computer, no company does. You can switch between them at any time.

## Where it runs

Closedhand lives on one computer and you reach it from anywhere. On a laptop it is there while the laptop is awake. When it wakes, it fetches the mail and calendar changes it missed, answers WhatsApp messages sent in the last 12 hours and sends any reminder that came due, marked late. A task that came due is not started: Closedhand says it was missed and asks whether to run it now. A repeating schedule due while it slept is skipped. On a computer that stays on (a desktop, a Mac mini, an old PC or a small rented server), Pulse, schedules and tasks run day and night.

Closedhand's data moves from Where Closedhand runs in My Account, to a computer that stays on. It can go to a computer of your own, like a Mac mini at home: set Closedhand up there, choose “Want to move Closedhand here from another computer?” in its setup, and type the move code My Account shows; it fetches everything through your personal URL. Or it can go to a server in your own Railway account, and from there back to a computer of your own the same way, after which you delete the project on Railway. Either way this computer then stops running Closedhand and, once the new one runs, clears everything Closedhand kept on it. Setting Closedhand up anywhere else without moving it starts with an empty Memory, no connections and no history.

Closedhand starts again by itself after a restart, once someone logs in; a Mac with FileVault turned on waits for that login. The Mac app turns on Launch at login the first time it opens, and the installer turns on Docker Desktop's "Start Docker Desktop when you sign in"; either can be turned off. On Linux, Docker itself must start with the computer (`sudo systemctl enable docker`). With the Mac app, Keep Mac Awake in the menu bar keeps it running while the lid is open.

**On a rented server.** Rent a small Linux server (see Requirements for how much memory), install [Docker Engine](https://docs.docker.com/engine/install/), connect over SSH and run the install command above. It then prints an `ssh -N -L 3000:127.0.0.1:3000 user@server` command: run that on your own computer, keep it open and open http://localhost:3000 to finish setup. After that your personal URL reaches Closedhand from any device. The hosting company provides the machine, so choose one you trust and turn on disk encryption where it offers it.

## Your personal URL and account

Setup gives Closedhand a personal URL, two ordinary words and a number like amber-fox-42, so it says nothing about you. Open it from any device whenever the computer running Closedhand is awake and online; your dashboard password is always required. Bookmark it, pin it in a chat app or add it to your phone's home screen.

Claiming the URL creates your Closedhand account on closedhand.com. You sign in to it with Google or Microsoft, and it stores your email and nothing else; the [privacy page](https://closedhand.com/privacy) lists the routing details it needs to carry the connection. Connecting Google or Microsoft through Closedhand's own app claims the URL with that same sign-in. With your own Google project, setup asks for a second sign-in on closedhand.com, because closedhand.com can't trust a sign-in made by someone else's project.

Or use Closedhand anonymously. Your Closedhand account then has an account number instead of an email, and closedhand.com stores no email, only a one-way fingerprint of the account number. Your account number is the only way back in, and nobody can recover a lost account number. An account like this starts by paying ahead in crypto for Closedhand Abliterated, and pays in crypto only, never by card.

You can rename the URL in **My Account → Personal URL**; the old address stops working but stays yours for six months. **Delete account** in My Account deletes your Closedhand account and everything Closedhand keeps on that computer. Without the computer, sign in at closedhand.com/account to delete the account alone.

## Privacy and security

Each Closedhand serves one person. Its Telegram bot and LINE account answer only the person who opens them from the link or QR code on the setup page or dashboard and sends the message it fills in, and strangers get one polite refusal; `ALLOWED_*` lists in `.env` can extend or restrict that. The dashboard password you choose in setup locks every page but setup itself; `ADMIN_PASSWORD` in `.env` overrides it for scripted setups. Keys and sign-ins are encrypted on disk. Your data goes only to the services you connect and the LLM provider you choose. There is no telemetry: a bug report is sent only when you send `/bug` and say yes. Pages you open through your personal URL pass through Closedhand's relay encrypted from your browser to your computer, so nobody in between can read them, the relay included.

## Requirements

The Mac app, or Docker with the compose plugin on amd64 or arm64 (Apple Silicon and ARM servers included). Closedhand indexes everything you have connected on the computer running it, with its own models: about 1.2 GB downloaded once, and about 1 GB of memory while they work. Plan for 4 GB of RAM (in Docker with less than 6 GB, the sandbox computer sleeps until it is needed); on a tight server you can leave out the sandbox computer and stay nearer 3 GB. Image generation, if you turn it on, needs a Mac with Apple Silicon and 8 GB of memory or more, or an NVIDIA graphics card with 8 GB or more, and downloads about 5 GB once.

## Architecture

```mermaid
graph LR
  Chat[WhatsApp / Telegram / LINE] --> Bot
  Browser[Web chat and dashboard] --> Webapp[Webapp]
  Bot[Bot service] <--> DB[(Postgres + pgvector)]
  Webapp <--> DB
  Bot <--> Sandbox[Sandbox computer: code + Chrome]
  Bot --> LLM[Your LLM provider]
  Bot <--> Mail[Gmail / Outlook / IMAP / CalDAV]
```

Two Node services, the bot and the webapp, share a Postgres database with pgvector and never import each other's code; the sandbox computer runs beside them. `docker compose up` starts all four and sets up the database on first start. The Mac app runs the same services on the Mac itself.

## What it isn't

Closedhand serves one person, deliberately, and it is not a hosted service: it runs where you put it. It is a young project and support happens in GitHub issues.

## Changing the code

Closedhand is yours from the moment you download it, and all of its code is here for you to change. Fork or clone this repository, change what you like, then run your copy with Docker (`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`) or build the Mac app on an Apple Silicon Mac with [`desktop/build.sh`](desktop/README.md). A Mac app you build yourself doesn't take Closedhand's updates, so your changes stay until you pull newer code.

Your personal URL, assistant email and subscription belong to your Closedhand account, so you can use them with a changed copy too. Google connects through a Google project of your own, because the details of Closedhand's own Google app are left out of the code.

The licence also lets you release your own version. Give it its own name and logo, and run your own services in place of closedhand.com, whose code is in [`closedhand-com/`](closedhand-com/).

## Reporting a problem

Send `/bug` in the web chat or a chat app, with what went wrong or on its own: the last
few messages of the chat show what happened. Closedhand says what it would send and asks
first, and only a yes sends it to Closedhand. Nothing is kept on your computer. When the
problem is fixed, Closedhand tells you.

## Contributing

If Closedhand is useful to you, a star helps other people find it.

Issues and pull requests are welcome. Open an issue before starting anything sizeable so the approach can be agreed first. A genuinely useful first contribution: run `install.sh` on a clean Linux box or WSL and report anything that doesn't work. Contributor rules are in [AGENTS.md](AGENTS.md).

## License

[Apache License 2.0](LICENSE). Third-party components keep their own licences.

// lib/web-chat-ws.js - Direct WebSocket server for browser chat
// Replaces the Supabase message bus with a direct connection
// Browser -> WS -> ask -> WS -> Browser (zero Supabase hops)

const { WebSocketServer } = require("ws");
const ctx = require("./context");
const { UserStore } = require("../user-store");
const { swapToCloudStore } = require("./storage");
const { getConversation } = require("./conversation");
const { queuedAsk } = require("./engine");
const { toolStatusText } = require("./messaging");
const { StatusFeed, createWebRenderer } = require("./status-feed");

const { supabase } = require("./db");
const { verifyToken } = require("./ws-ticket");

// Active connections: userId -> Set<ws>
const webClients = new Map();

// The messages each person's pages have sent lately, by the page's own id,
// so one sent again after a lost receipt is not answered twice.
const recentlySent = new Map(); // userId -> Map<cid, when>
function seenBefore(userId, cid, now = Date.now()) {
  const mine = recentlySent.get(userId) || new Map();
  recentlySent.set(userId, mine);
  for (const [id, at] of mine) if (now - at > 30 * 60 * 1000 || mine.size > 200) mine.delete(id); else break;
  if (mine.has(cid)) return true;
  mine.set(cid, now);
  return false;
}


function setupWebChatServer(server) {
  const wss = new WebSocketServer({ noServer: true });

  // Handle upgrade manually to avoid path/query conflicts
  server.on("upgrade", (req, socket, head) => {
    const pathname = req.url.split("?")[0];
    if (pathname === "/chat") {
      // The ticket is checked before the connection opens, so nothing
      // without one ever holds a WebSocket here.
      let userId = null;
      try { userId = verifyToken(new URL(req.url, "http://localhost").searchParams.get("token")); } catch (_) {}
      if (!userId) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req, userId);
      });
    }
    // Don't destroy socket for other paths (/bridge handles its own)
  });

  wss.on("connection", (ws, req, userId) => {

    // Register connection
    if (!webClients.has(userId)) webClients.set(userId, new Set());
    webClients.get(userId).add(ws);
    console.log(`[WebChat] Connected: ${userId} (${webClients.get(userId).size} tabs)`);
    // Opening the web chat opens the model's connection too, so the first
    // message does not wait for it (llm.js warmRole).
    require("../user-store").supabase.from("profiles").select("settings").eq("id", userId).maybeSingle()
      .then(({ data }) => { if (data?.settings) require("./llm").warmRole("chat", { profile: { settings: data.settings } }); }).catch(() => {});

    ws.send(JSON.stringify({ type: "connected", userId }));
    // What is still being answered, sent in any app before this page opened.
    for (const now of require("./one-chat").goingNow(userId)) ws.send(JSON.stringify(now));
    const handleSpeech = require("./speech/web-playback").attachSpeech(ws, undefined, userId);

    ws.on("message", async (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (handleSpeech(msg)) return;

        // The conversation from closedhand.com, carried on (lib/carry-over.js):
        // the start of the person's conversation here.
        if (msg.type === "carry") {
          const carry = require("./carry-over");
          const turns = carry.turnsFrom(msg.turns);
          const count = turns ? await carry.carryIn(userId, turns).catch((e) => { console.warn(`[carry-over] ${e.message}`); return 0; }) : 0;
          ws.send(JSON.stringify({ type: "carried", count }));
          return;
        }

        // They have begun writing: what looks things up is loaded meanwhile.
        if (msg.type === "writing") { require("./local-models").warm(); return; }

        // Stop on the reply's working line: taken at its next step.
        if (msg.type === "stop_turn") {
          ws.send(JSON.stringify({ type: "stop_turn", taken: require("./turn-stop").ask(userId) }));
          return;
        }

        if (msg.type === "chat" && msg.text) {
          // The page's receipt, at once, and each message taken once: a page
          // that hears no receipt sends again on a new connection
          // (webapp index.html sendChat), and the first may have arrived.
          if (typeof msg.cid === "string" && /^[a-z0-9]{6,40}$/.test(msg.cid)) {
            ws.send(JSON.stringify({ type: "received", cid: msg.cid }));
            if (seenBefore(userId, msg.cid)) return;
          }
          let fileData = null;
          let text = msg.text.trim();
          // What they highlighted on a page open beside the chat, its
          // pictures as files of the message (lib/page-highlight.js).
          const highlight = msg.page ? await require("./page-highlight").taken(userId, msg.page).catch((e) => { console.error("[WebChat] highlight not read:", e.message); return null; }) : null;
          // Or part of a message in the chat (lib/chat-part.js).
          const part = !highlight && msg.part ? await require("./chat-part").taken(userId, msg.part).catch((e) => { console.error("[WebChat] part asked about not read:", e.message); return null; }) : null;
          const about = highlight || part;
          const files = [...((about && about.files) || []), ...(msg.files || [])];
          // Every file beyond the one the turn opens with: kept and named for
          // the LLM by the turn (engine.js ask, opts.more). Only the first was
          // ever taken, and the rest went as "not sent to you" in the
          // person's own message.
          let more = [];

          if (files.length > 0) {
            const describe = (f) => `${f.name} (${f.type || "unknown type"}, ${(f.data || "").length} b64 chars)`;
            console.log(`[WebChat] ${files.length} file(s): ${files.map(describe).join("; ")}`);

            const images = files.filter(f => (f.type || "").startsWith("image/"));

            if (images.length > 1) {
              // Several images in one message: send them all, not just the first.
              // iPhone photos become JPEGs here too, as one sent alone does.
              const { toJpeg } = require("./file-reader");
              const heif = (f) => /ftyp(heic|heix|hevc|mif1|msf1|avif)/.test(Buffer.from(String(f.data || "").slice(0, 32), "base64").toString("latin1", 4, 12));
              const shown = await Promise.all(images.map(async (f) => {
                const jpeg = heif(f) ? await toJpeg(Buffer.from(f.data, "base64")) : null;
                return jpeg ? { base64: jpeg.toString("base64"), mediaType: "image/jpeg" } : { base64: f.data, mediaType: f.type || "image/jpeg" };
              }));
              fileData = {
                isMultiImage: true,
                isImage: true,
                images: shown,
                ext: (images[0].name || "image.jpg").split(".").pop().toLowerCase(),
                fileName: `images_${images.length}.jpg`,
              };
              more = files.filter(f => !(f.type || "").startsWith("image/"));
            } else {
              // Read the same way as a file sent in any chat app (lib/files.js).
              const f = images.length === 1 ? images[0] : files[0];
              fileData = await require("./files").buildFileData(Buffer.from(f.data, "base64"), f.name || "file", f.type);
              fileData.filename = fileData.fileName;
              if (f.keptAs) fileData.keptAs = f.keptAs;
              more = files.filter(o => o !== f);
            }
          }

          // A reply to an earlier message (its Reply button) goes in as every
          // chat app's does, the message replied to in front, so it is read
          // against that and its exchange comes back if it has left the
          // conversation (lib/reply-context.js).
          if (about) text = `${about.front}\n${text}`;
          else if (typeof msg.replyTo === "string" && msg.replyTo.trim()) {
            const quote = msg.replyTo.replace(/\s+/g, " ").trim().slice(0, 600).replace(/"\]/g, "\" ]");
            const who = msg.replyWho === "closedhand" ? "Closedhand's message" : msg.replyWho === "me" ? "your own message" : "an earlier message";
            text = `[replying to ${who}: "${quote}"]\n${text}`;
          }
          // Sent with a project open: the message is in that project
          // (lib/projects.js openTurn), as if it began with its emoji.
          const project = typeof msg.project === "string" && /^[0-9a-f-]{36}$/i.test(msg.project) ? msg.project : null;
          // Said in a conversation on a phone (webapp/public/conversation.js):
          // the reply is spoken as it is written.
          // Typed under setup's hello, which asked the first question under
          // the name it greeted them by: only that name comes, and the words
          // of the question are Closedhand's own (lib/onboarding.js helloLine).
          const hello = msg.hello && typeof msg.hello === "object" ? { name: typeof msg.hello.name === "string" ? msg.hello.name.trim().slice(0, 40) || null : null } : null;
          await handleChatMessage(userId, text, ws, fileData, project, msg.spoken === true, more.map((o) => ({ data: o.data, name: o.name || "file", type: o.type || "" })), hello, typeof msg.cid === "string" && /^[a-z0-9]{6,40}$/.test(msg.cid) ? msg.cid : null, about && about.where);
        }
      } catch (err) {
        console.error("[WebChat] Message parse error:", err.message);
      }
    });

    ws.on("close", () => {
      const clients = webClients.get(userId);
      if (clients) {
        clients.delete(ws);
        if (clients.size === 0) webClients.delete(userId);
      }
    });

    ws.on("error", () => {
      ws.close();
    });

    // Keepalive ping every 30s
    const pingInterval = setInterval(() => {
      if (ws.readyState === ws.OPEN) {
        ws.ping();
      } else {
        clearInterval(pingInterval);
      }
    }, 30000);

    ws.on("close", () => clearInterval(pingInterval));
  });

  console.log("[WebChat] WebSocket server ready on /chat");
}

async function handleChatMessage(userId, text, ws, fileData, project = null, spoken = false, more = [], hello = null, cid = null, highlighted = null) {
  if (!text) return;
  // A pasted key is stored as a placeholder; queuedAsk answers the
  // placeholder with the note on where keys go (lib/key-catch.js).
  const caught = require("./key-catch").check(userId, text);
  if (caught) text = caught.text;

  // Persist inbound message (fire-and-forget for speed). Its status follows
  // the turn: complete once answered (or handed to a background run), error
  // only if the turn failed. Left at processing, every answered message was
  // marked error by the clean-up at the next restart.
  const inbound = supabase.from("web_messages").insert({
    user_id: userId,
    direction: "inbound",
    content: text,
    status: "processing",
  }).select("id").single().then(({ data }) => data?.id || null, () => null);
  const settle = async (status) => {
    try {
      const id = await inbound;
      if (!id) return;
      const { error } = await supabase.from("web_messages").update({ status }).eq("id", id);
      if (error) console.error("[WebChat] status write failed:", error.message);
    } catch (e) { console.error("[WebChat] status write failed:", e.message); }
  };

  // What this turn says carries the conversation it belongs to, so a tab or
  // device showing another conversation leaves it be (webapp index.html).
  // A turn that moves into a project belongs there from then on.
  let where = project || null;
  const toTurn = (uid, data) => sendToUser(uid, { ...data, project: where });

  // Send typing indicator
  toTurn(userId, { type: "typing" });

  const { queueUserMessage } = ctx;

  queueUserMessage(userId, async () => {
    const userStore = await UserStore.load(userId);
    swapToCloudStore(userStore, userId, userId);
    ctx.activePlatform = "web";
    const { maybeRefreshOnSessionStart } = require("./workspace-cache");
    maybeRefreshOnSessionStart(userStore, userId);

    try {
      // Someone new meets Closedhand here as in a chat app: names, then
      // place (lib/onboarding.js), their first request answered after. Only
      // in a conversation Closedhand has not spoken in yet, so someone
      // already talking with it is never stopped to be introduced.
      if (!fileData && !project && introducing(userId)) {
        await require("./onboarding").handleOnboardingMessage(userId, userId, text, { apps: await require("./one-chat").linkedApps(userId), hello });
        await userStore.save();
        // Introductions done here: each chat app linked gets its pinned
        // message now, as when they end there.
        if ((ctx.activeUserStore?.profile?.settings || {}).onboarding_step === "done") pinInChatApps();
        settle("complete");
        return;
      }
      // Pending confirmations are intercepted inside queuedAsk (single chokepoint)
      const statusFeed = new StatusFeed(createWebRenderer(userId, toTurn));
      let streamStarted = false;
      const turnStartedAt = Date.now();
      const opts = {
        project,
        spoken,
        more,
        ...(highlighted ? { highlighted } : {}),
        onToolStart(toolNames, inputs) {
          const statusText = toolStatusText(toolNames, inputs);
          // In the browser the person can see: the web chat offers Watch, as
          // a task's line does (webapp index.html turnWatch).
          const sandbox = (toolNames || []).some((n, i) => n === "sandbox_browse" && require("./browse-engine").shows(userId, (inputs || [])[i] || {}));
          if (statusText || sandbox) {
            toTurn(userId, { type: "status", content: statusText, ...(sandbox ? { sandbox: true } : {}) });
          }
        },
        onStatusEvent(event) {
          statusFeed.emit(event);
        },
        onStreamToken(token) {
          if (!streamStarted) {
            streamStarted = true;
            toTurn(userId, { type: "stream_start" });
          }
          toTurn(userId, { type: "stream_token", content: token });
        },
        // The message went into a project it was not sent to: the page shows
        // the turn there (webapp index.html movedTo).
        onProject(p) {
          where = p.id || where;
          sendToUser(userId, { type: "in_project", project: { id: p.id, emoji: p.emoji || null, name: p.name || "" } });
        },
        // What was written was not the reply (lib/reply-as-written.js).
        onStreamReset() {
          if (streamStarted) { streamStarted = false; toTurn(userId, { type: "stream_reset" }); }
        },
      };

      const response = await queuedAsk(userId, text, fileData || null, userId, opts);

      // Null response = request yielded to a newer message, or handed to a
      // background task whose live line shows here: its answer arrives later,
      // so send nothing here.
      if (response) {
        // What the answer speaks of that is drawn with it, as kept on it
        // (lib/visuals.js): the weather, places, a route.
        const answer = [...require("./conversation").getConversation(userId)].reverse().find((m) => m && m.role === "assistant");
        const drawn = answer && answer.content === response && Array.isArray(answer.visuals) ? { visuals: answer.visuals } : {};
        // Handed to a task: the page moves the turn's steps into its line.
        const handedTo = require("./engine").handedOverTo(userId, turnStartedAt);
        if (handedTo) drawn.handedTo = handedTo;
        if (streamStarted) {
          // Stream complete, send final message to replace stream
          toTurn(userId, { type: "stream_end", content: response, ...drawn });
        } else {
          // Non-streamed response
          toTurn(userId, { type: "message", content: response, ...drawn });
        }

        // Persist outbound (fire-and-forget)
        supabase.from("web_messages").insert({
          user_id: userId,
          direction: "outbound",
          content: response,
          status: "complete",
        }).then(() => {}).catch(() => {});
      } else if (streamStarted || require("./engine").handedOverSince(userId, turnStartedAt)) {
        // Handed over, the turn's working line goes for the task's own.
        const handedTo = require("./engine").handedOverTo(userId, turnStartedAt);
        toTurn(userId, { type: "stream_end", content: "", ...(handedTo ? { handedTo } : {}) });
      }

      await userStore.save();
      settle("complete");
    } catch (err) {
      console.error("[WebChat] ask error:", err.message);
      settle("error");
      toTurn(userId, { type: "message", content: "Sorry, something went wrong. Please try again." });
    }
  }, { ...(project ? {} : fileData ? { platform: "web", chatId: userId, file: fileData, caption: text, more } : { text, platform: "web", chatId: userId }),
    // The other places, their other web chats included, show it as it is sent.
    shown: { via: "web", text, id: cid, project, tab: ws } })
    // The lock timing out rejects here, not in the turn above: it went
    // unhandled, and the page never heard the turn was over.
    .catch((e) => { console.error("[WebChat] turn did not finish:", e.message); toTurn(userId, { type: "stream_end", content: "" }); });
}

// Introductions run until done, wherever they started; not yet started, only
// before Closedhand's first reply.
function pinInChatApps() {
  setTimeout(() => {
    require("./platforms/whatsapp-linked").pinShortcuts().catch((e) => console.warn("[wa-linked] shortcuts:", e.message));
    require("./telegram-shortcuts").keepShortcuts();
  }, 1500);
}

function introducing(userId) {
  if (ctx.store.facts["_onboarded"]) return false;
  const step = (ctx.activeUserStore?.profile?.settings || {}).onboarding_step;
  if (step === "done") return false;
  return !!step || !getConversation(userId).some((m) => m.role === "assistant");
}

// Send a message to all connected tabs for a user, but one (except)
function sendToUser(userId, data, { except = null } = {}) {
  const clients = webClients.get(userId);
  if (!clients) return;
  const json = JSON.stringify(data);
  for (const ws of clients) {
    if (ws !== except && ws.readyState === ws.OPEN) {
      ws.send(json);
    }
  }
}

// Export for use by sendStatusMessage etc.
// Sent while a reply is being worked on (a quick answer, a task's news), it
// is marked aside: the web chat shows it above what shows the work, which
// stays until the reply comes.
function sendWebChatMessage(userId, text) {
  const working = !!require("./context").currentAsk?.[userId];
  sendToUser(userId, { type: "message", content: text, ...(working ? { aside: true } : {}) });
}

// Check if a user has active WS connections
function hasWebChatConnection(userId) {
  const clients = webClients.get(userId);
  return clients && clients.size > 0;
}

module.exports = { setupWebChatServer, sendWebChatMessage, sendToUser, hasWebChatConnection, verifyToken, seenBefore };

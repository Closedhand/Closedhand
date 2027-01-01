// A background task's line in a chat app: one message that says what the task
// is doing while it works, as a turn's does (lib/live-message.js), kept below
// whatever else lands in the chat and taken away as the task's answer lands,
// so the answer comes as a message of its own and the phone says so. The web
// chat has its own line (lib/agents.js showLive). Handed over just after it
// sent two map pins, a task once left them in the chat with nothing under
// them, read as the whole answer, until it wrote 42 s later.
//
// Its messages are kept on the task (agent_tasks.chat_line, { ids }) until
// they are gone, so a line left by a restart is taken away when the task runs
// again or its answer lands, whichever finds the app connected.
const ctx = require("./context");

const PLATFORMS = new Set(["whatsapp_linked", "telegram"]);
const _lines = new Map(); // taskId -> { line, platform, chatId, left: ids not yet taken away }

// Whether a task for this chat shows its line here: a turn handing its work
// over then says nothing of it, as the line says it is still coming (lib/engine.js).
const shows = (platform) => PLATFORMS.has(platform) && (platform !== "telegram" || !!ctx.bot);

// A turn handing its work to a task gives it its own live message where the
// chat has one (linked WhatsApp's handOnLine), and the task carries on in it:
// one message working from their question to the answer, never one swapped
// for another. Taken when the task starts; one never taken goes in a minute.
const _handed = new Map(); // taskId -> a turn's live line
function carryOn(taskId, line) {
  if (!line) return;
  if (!taskId || _lines.has(taskId)) { line.finish(null).catch(() => {}); return; }
  _handed.set(taskId, line);
  const late = setTimeout(() => { if (_handed.get(taskId) === line) { _handed.delete(taskId); line.finish(null).catch(() => {}); } }, 60000);
  late.unref?.();
}

// Kept outside the task: its own writes are refused once it has ended, which is
// when its line goes, so every line stayed on its task as if still showing.
const keep = (taskId, ids) => require("./task-model").outsideTask(() => require("./agents-store").updateTask(taskId, { chat_line: ids.length ? { ids } : null })).catch((e) => console.warn(`[task-line] not kept: ${e.message}`));
const idsOf = (chatLine) => (Array.isArray(chatLine?.ids) ? chatLine.ids : []);

// Telegram shows plain text, as its turn's status does; a step's italics
// marks go. Sent silently: the answer is what they hear about.
function telegramLine(chatId, onSent) {
  const { inTheirLanguage } = require("./in-their-language");
  const bot = ctx.bot;
  const raw = (name) => (bot[name].raw || bot[name]).bind(bot);
  const plain = (text) => String(text).replace(/^_([\s\S]*)_$/, "$1");
  return require("./live-message").create({
    send: async (text) => (await raw("sendMessage")(chatId, plain(await inTheirLanguage(text)), { disable_notification: true }))?.message_id || null,
    edit: async (id, text) => raw("editMessageText")(plain(await inTheirLanguage(text)), { chat_id: chatId, message_id: id }),
    remove: async (id) => raw("deleteMessage")(chatId, id),
    onSent,
  });
}

// Lines left by an earlier run (a restart): the ids still there after trying.
// One the app has no more of counts as gone; one it could not reach (not
// connected yet) is tried again later.
async function takeAway(platform, chatId, ids) {
  const left = [];
  for (const id of ids) {
    try {
      if (platform === "whatsapp_linked") await require("./platforms/whatsapp-linked").removeLinkedMessage(id);
      else await ctx.bot.deleteMessage(chatId, id);
    } catch (err) {
      if (platform !== "telegram" || err?.code !== "ETELEGRAM") left.push(id);
    }
  }
  return left;
}

async function start(taskId, platform, chatId, chatLine = null) {
  const handed = _handed.get(taskId);
  _handed.delete(taskId);
  if (!PLATFORMS.has(platform) || !chatId || _lines.has(taskId) || (platform === "telegram" && !ctx.bot)) {
    if (handed) await handed.finish(null).catch(() => {});
    return;
  }
  const before = idsOf(chatLine);
  const left = await takeAway(platform, chatId, before);
  if (left.length !== before.length) await keep(taskId, left);
  try {
    const it = { platform, chatId, left, carried: !!handed };
    const onSent = (id) => keep(taskId, [...it.left, id]);
    if (handed) { it.line = handed; handed.onEachSent(onSent); }
    else it.line = platform === "telegram" ? telegramLine(chatId, onSent) : require("./platforms/whatsapp-linked").liveLine({ onSent });
    _lines.set(taskId, it);
  } catch (err) {
    console.warn(`[task-line] ${platform} line not started: ${err.message}`);
  }
}

const has = (taskId) => _lines.has(taskId);

// The task's first status (lib/agents.js showLive) is not shown on a message
// carried on from the turn: it already says what is being done, and "Getting
// started" there read as starting over.
const OPENING = "Getting started";
function step(taskId, action) {
  const it = _lines.get(taskId);
  if (!it || (it.carried && action === OPENING)) return;
  it.line.step(action || "Working on it");
}

// The line goes, with any left by an earlier run.
async function close(taskId, it) {
  _lines.delete(taskId);
  await it.line.finish(null);
  await keep(taskId, await takeAway(it.platform, it.chatId, [...it.left, ...(it.line.left?.() || [])]));
}

// The answer lands: the line goes first (lib/task-delivery.js).
async function gone(row) {
  const it = _lines.get(row.id);
  if (it) return close(row.id, it);
  const before = idsOf(row.chat_line);
  if (!before.length) return;
  const left = await takeAway(row.platform, row.chat_id, before);
  if (left.length !== before.length) await keep(row.id, left);
}

// Lines whose task is over that could not be taken away (the app offline as
// the answer landed): tried again until they go, for a day. One once said
// "Thinking it through to write your answer…" for hours after its task ended.
const LEFT_FOR_MS = 24 * 60 * 60 * 1000;
async function sweep(db) {
  const { data, error } = await db.from("agent_tasks").select("id, platform, chat_id, chat_line, delivery_status, completed_at")
    .not("chat_line", "is", null).in("status", ["completed", "partial", "failed", "blocked", "cancelled"]).limit(50);
  if (error) throw error;
  for (const row of data || []) {
    if (["pending", "waiting"].includes(row.delivery_status) || !(Date.now() - Date.parse(row.completed_at) < LEFT_FOR_MS)) continue;
    await gone(row);
  }
}

// The run is over. An answer on its way takes the line away as it lands;
// anything else (stopped, waiting for a yes, the LLM's allowance used up)
// takes it away now.
async function end(taskId, answering) {
  const it = _lines.get(taskId);
  if (!it) return;
  if (answering) { it.line.step("Writing it up"); return; }
  await close(taskId, it);
}

// Something else landed in a Telegram chat: its task lines move below it.
// Linked WhatsApp keeps its own (lib/platforms/whatsapp-linked.js linesBelow).
async function below(platform, chatId) {
  for (const it of _lines.values()) {
    if (it.platform === platform && String(it.chatId) === String(chatId)) await it.line.moveDown().catch(() => {});
  }
}

module.exports = { shows, carryOn, start, has, step, gone, end, below, sweep };

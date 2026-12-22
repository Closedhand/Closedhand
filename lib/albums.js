// lib/albums.js: pictures and videos sent one after another arrive as one
// album, as they would from a person, not a column of separate messages.
//
// A chat app takes an album whole, so a picture waits a moment for the next.
// Whatever else is about to go (the reply, a file, a pin) sends what is
// waiting first (flush), so nothing changes places. One on its own goes as it
// always did, and an album the app turns down goes as single pictures.
const WAIT_MS = 900;
const MOST = 10; // Telegram's own limit, and a comfortable one in WhatsApp

const waiting = new Map(); // "platform:chat" -> { items, timer, album }
const going = new Map();   // the last sending there, so they never overlap
const at = (platform, chatId) => `${platform}:${chatId}`;

// item: { buffer, filename, mimeType, alone() }. album(items) sends them as one.
// Resolves when it has gone, or rejects as its own send did.
function add(platform, chatId, item, album) {
  const key = at(platform, chatId);
  let batch = waiting.get(key);
  if (!batch) waiting.set(key, (batch = { items: [], timer: null, album }));
  const sent = new Promise((resolve, reject) => batch.items.push({ ...item, resolve, reject }));
  sent.catch(() => {});
  clearTimeout(batch.timer);
  if (batch.items.length >= MOST) flush(platform, chatId);
  else batch.timer = setTimeout(() => flush(platform, chatId), WAIT_MS);
  return sent;
}

async function send({ items, album }) {
  if (items.length > 1) {
    try { await album(items); for (const i of items) i.resolve(); return; }
    catch (e) { console.warn(`[albums] sent one by one instead: ${e.message}`); }
  }
  for (const i of items) { try { i.resolve(await i.alone()); } catch (e) { i.reject(e); } }
}

function flush(platform, chatId) {
  const key = at(platform, chatId), batch = waiting.get(key);
  if (batch) {
    waiting.delete(key);
    clearTimeout(batch.timer);
    const next = (going.get(key) || Promise.resolve()).then(() => send(batch));
    going.set(key, next);
    next.finally(() => { if (going.get(key) === next) going.delete(key); });
  }
  return going.get(key) || Promise.resolve();
}

module.exports = { add, flush, WAIT_MS, MOST };

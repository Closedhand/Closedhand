// lib/proactive.js — Resolve where a user's proactive messages (pulse, flight
// updates, pinned briefings) may be delivered.
//
// Rule: proactive messages go ONLY to the chat apps the user selected in
// pulse settings (multi-select delivers to all of them). No fallback to
// unselected apps.
//
// WhatsApp special case: WhatsApp Business API only accepts free-form
// business messages within 24h of the user's last inbound WhatsApp message
// (the customer service window). We track that timestamp and include
// WhatsApp only while the window is open; when closed, delivery continues
// to the user's other selected apps.

const { supabase } = require("../user-store");

const WA_WINDOW_MS = 23 * 60 * 60 * 1000; // 23h: safety margin inside Meta's 24h

// Quiet hours, in the person's own time zone (22 to 7 unless they changed
// them). Only Pulse used to keep them; notices could arrive in the night.
function quietNow(userStore, at = new Date()) {
  const settings = userStore?.profile?.settings || {};
  const ps = settings.pulse_settings || {};
  if (ps.quietEnabled === false) return false;
  // Numbers, whatever wrote them: "22" > "7" is false as text.
  const start = Number(ps.quietStart ?? settings.pulse_quiet_start ?? settings.quietStart ?? 22);
  const end = Number(ps.quietEnd ?? settings.pulse_quiet_end ?? settings.quietEnd ?? 7);
  // Where they are now: after a landing, quiet hours follow the new place.
  const hour = require("./timezone").userHour(require("./time-context").personZone(userStore, at), at);
  return start > end ? (hour >= start || hour < end) : (hour >= start && hour < end);
}

/**
 * Returns the chat_links rows proactive messages may be sent to right now.
 * @param {string} userId
 * @param {object} userStore - loaded UserStore (for settings)
 * @param {Array} chatLinks - rows from chat_links (platform, platform_user_id)
 */
async function getProactiveTargets(userId, userStore, chatLinks) {
  const settings = userStore?.profile?.settings || {};
  const ps = settings.pulse_settings || {};
  const selected = ps.deliveryPlatforms || settings.pulse_platforms || settings.deliveryPlatforms;
  // Never chosen is the first linked chat app, as the dashboard shows it
  // (webapp/server.js auto-enrols it): someone who never opened Settings
  // still hears from Pulse, which is on from the start (lib/pulse-level.js).
  // Every app unticked is a choice: nothing is sent.
  if (!Array.isArray(selected)) return (chatLinks || []).slice(0, 1);
  if (!selected.length) return [];

  const targets = [];
  for (const link of (chatLinks || [])) {
    if (!selected.includes(link.platform)) continue;
    targets.push(link);
  }
  return targets;
}

// What Closedhand sent on its own goes into the conversation, so a reply to
// it lands on something the model can see. Sent and never kept, a question
// about one booking was answered "No it's cancelled", and the reply asked
// which booking that meant. A fresh copy is saved under the person's lock,
// queued rather than waited on: the lock is not re-entrant, and a caller may
// hold it. The caller's own copy is left alone, so a save it makes later
// does not write its older copy over this one (user-store.js save). Recent
// turns already holding it are not given it twice.
function keepSaid(userId, text, via) {
  const entry = { role: "assistant", content: String(text || "").trim(), ...(via ? { via } : {}) };
  if (!userId || !entry.content) return Promise.resolve();
  const ctx = require("./context");
  const has = (convo) => convo.slice(-20).some((m) => m && m.role === "assistant" && m.content === entry.content);
  const { swapToCloudStore, syncAdapterBack, cleanupUserContext } = require("./storage");
  return require("./user-mutex").acquireUserMutex(userId, async () => {
    swapToCloudStore(await require("../user-store").UserStore.load(userId), userId, userId);
    const convo = require("./conversation").getConversation(userId);
    if (!has(convo)) { convo.push(entry); syncAdapterBack(); await ctx.activeUserStore.save(); }
    cleanupUserContext();
  }).catch((e) => console.error(`[proactive] ${userId}: could not keep a sent message in the conversation: ${e.message}`));
}

// An unprompted message, to each chat app the person chose: sent now, or in
// quiet hours held (held_messages) and sent when they end, so nothing raised
// in the night is lost and nothing arrives in it. textFor(link) writes it for
// that place. True when it went or is held, false when there is nowhere to
// send it (no chat app chosen), so the caller can try again later. `theirs`:
// news of work they started themselves, sent at once like a task's answer.
// Closedhand's first words to someone are its introduction (lib/onboarding.js),
// so nothing of its own goes before it ends. A notice sent first was kept as
// its first message, the web chat no longer took the conversation as new
// (web-chat-ws.js introducing), and their hello was answered without the
// introduction (2026-12-10).
function introduced(userStore) {
  return userStore?.profile?.settings?.onboarding_step === "done" || !!userStore?.facts?._onboarded;
}

// Held, as in quiet hours, until both are over (sendHeld).
//
// Nothing of Closedhand's own in the middle of their work with it either:
// while a task of theirs runs or waits on them, or a question waits for their
// answer, a notice is held until that is done. One about their free days
// ending landed just after they handed a task over, and read as random
// (2026-12-10); Pulse waits the same way (lib/pulse.js).
async function busyWithThem(userId, db = supabase) {
  // Not Closedhand Code's: it may wait all day beside everything else.
  if (require("./open-questions").of(require("./context"), userId).some((q) => q.kind !== "code")) return true;
  const { data, error } = await db.from("agent_tasks").select("id").eq("user_id", userId)
    .in("status", ["running", "pending", "awaiting_confirmation"]).gt("created_at", new Date(Date.now() - 6 * 3600 * 1000).toISOString()).limit(1);
  if (error) throw new Error(error.message);
  return !!(data && data.length);
}
const notNow = async (userId, userStore) => quietNow(userStore) ? "quiet hours"
  : !introduced(userStore) ? "still being introduced"
  : await busyWithThem(userId).catch(() => false) ? "work in hand" : null;

async function deliverUnprompted(userId, userStore, chatLinks, textFor, { theirs = false } = {}) {
  const targets = await getProactiveTargets(userId, userStore, chatLinks);
  if (!targets.length) return false;
  const why = theirs ? null : await notNow(userId, userStore);
  const quiet = !!why;
  const { sendToPlatform } = require("./messaging");
  let reached = false;
  for (const t of targets) {
    const text = await textFor(t);
    if (quiet) {
      const { error } = await supabase.from("held_messages").insert({ user_id: userId, platform: t.platform, platform_user_id: t.platform_user_id, text });
      if (error) console.error(`[proactive] ${userId}: could not hold a message for ${t.platform}: ${error.message}`);
      else reached = true;
      continue;
    }
    try { await sendToPlatform(t.platform, t.platform_user_id, text); reached = true; keepSaid(userId, text, t.platform); }
    catch (e) { console.error(`[proactive] ${userId}: send via ${t.platform} failed: ${e.message}`); }
  }
  if (quiet && reached) console.log(`[proactive] ${userId}: ${why}, a message is held until ${why === "quiet hours" ? "they end" : "that ends"}`);
  return reached;
}

// Messages held in quiet hours, while the person is introduced or while work
// is in hand, go once those end, oldest first. One that
// cannot be sent for a day is dropped rather than tried for ever.
async function sendHeld(userId, loadStore) {
  const { data: held } = await supabase.from("held_messages").select("id, platform, platform_user_id, text, created_at")
    .eq("user_id", userId).order("created_at", { ascending: true });
  if (!held?.length) return 0;
  const store = await loadStore();
  if (await notNow(userId, store)) return 0;
  const { sendToPlatform } = require("./messaging");
  let sent = 0;
  for (const h of held) {
    let gone = false;
    try { await sendToPlatform(h.platform, h.platform_user_id, h.text); gone = true; sent++; keepSaid(userId, h.text, h.platform); }
    catch (e) { console.error(`[proactive] ${userId}: held message via ${h.platform} failed: ${e.message}`); }
    if (!gone && Date.now() - Date.parse(h.created_at) < 86400000) continue;
    const { error } = await supabase.from("held_messages").delete().eq("id", h.id);
    if (error) console.error(`[proactive] ${userId}: could not clear a held message: ${error.message}`);
  }
  return sent;
}

// Every five minutes, anything held whose quiet hours are over.
function start() {
  const run = async () => {
    try {
      const userId = require("./admin").getAdminUserId();
      await sendHeld(userId, () => require("../user-store").UserStore.load(userId));
    } catch (e) { console.error("[proactive] held messages:", e.message); }
  };
  setInterval(run, 5 * 60 * 1000).unref?.();
}

// Called by the WhatsApp inbound handler; throttled to one write per 10 min.
const _lastMark = new Map();
async function markWhatsAppInbound(userId) {
  const now = Date.now();
  if (now - (_lastMark.get(userId) || 0) < 600000) return;
  _lastMark.set(userId, now);
  try {
    await supabase.from("facts").upsert({
      user_id: userId, key: "_wa_last_inbound", value: new Date(now).toISOString(),
    }, { onConflict: "user_id,key" });
  } catch (_) {}
}

module.exports = { getProactiveTargets, deliverUnprompted, sendHeld, keepSaid, start, quietNow, introduced, busyWithThem, markWhatsAppInbound, WA_WINDOW_MS };

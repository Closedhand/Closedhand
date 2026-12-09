// lib/prepared-drafts.js: mail drafts Closedhand made that the person may
// never use, cleared away when untouched.
//
// Pulse's own: reply drafts it puts in the mailbox when it sees a reply they
// owe by email and knows everything the reply needs. Each goes from the
// address the mail was sent to, aliases included, in the same thread, and is
// removed after 24 hours if untouched unless they said to keep it.
//
// The chat's and a task's: drafts the draft tools made (noteMade). One sat in
// Drafts after a reply had gone another way, so each goes once a reply has
// gone on its thread, and otherwise after a week, a day after they are told
// it will, in case they want it.
//
// Never sent from here. One they edited is theirs and stays. "Keep it" or
// "remove it" in chat reaches here through the prepared_draft tool.

const ctx = require("./context");
const { supabase } = require("./db");

const DAY = 86400000;
const WEEK = 7 * DAY;
const toolFor = (source) => (/^gmail/.test(source) ? "gmail_reply" : /^outlook/.test(source) ? "outlook_reply" : /^imap/.test(source) ? "reply_to_mail" : null);
const WHERE = { gmail_reply: "your Gmail drafts", outlook_reply: "your Outlook drafts", reply_to_mail: "your mailbox's Drafts folder" };
const addresses = (text) => (String(text || "").match(/[^\s<>",;]+@[^\s<>",;]+/g) || []).map((a) => a.toLowerCase());

// The line that goes under the message when a draft was made: with its
// review page (lib/draft-review.js), who it goes to and from and the link,
// so a plain "send" after it sends it.
function draftLine({ place, from, review }) {
  const keep = "I'll remove it in 24 hours unless you edit it or tell me to keep it.";
  if (review) return `I've put a reply in ${place}. ${keep}\n${require("./draft-review").block(review.platform, review.url, review.draft)}`;
  return `I've put a reply in ${place}, from ${from}. ${keep}`;
}

// Makes the draft for a cached email, inside the person's context. row: the
// email being answered, as cached. where: the chat it is told in ({ platform,
// chatId, absolute }), for its review page. Returns { place, from, review? }
// or null.
async function prepare(userId, row, body, where = null) {
  const tool = toolFor(row?.source);
  const d = row?.data || {};
  if (!tool || !String(body || "").trim()) return null;
  const h = require("./tools/handlers");
  // One draft per thread: a second would leave them choosing between two.
  if (await h.draftOnThread(d.threadId)) { console.log("[prepared-drafts] a draft is already on that thread"); return null; }
  const own = (await h.ownAddresses(tool, d.account).catch(() => [])).map((a) => String(a).toLowerCase());
  const from = addresses(d.to).find((a) => own.includes(a)) || null;
  const made = await h.predraft(tool, {
    account: d.account,
    message_id: tool === "reply_to_mail" ? row.external_id : d.id,
    thread_id: d.threadId,
    body: String(body).trim(),
    ...(from ? { from, from_alias: from } : {}),
  });
  if (!made || made.error || !made.draftId) { console.log(`[prepared-drafts] no draft: ${made?.error || "nothing made"}`); return null; }
  const { error } = await supabase.from("prepared_drafts").insert({
    user_id: userId, tool, account: d.account || null, draft_id: String(made.draftId),
    version: String(made.messageId || made.changeKey || made.draftId), thread_id: d.threadId || null,
  });
  // Untracked, it could never be removed as promised: taken away again.
  if (error) { console.error("[prepared-drafts] could not record a draft:", error.message); await h.dropPredraft(tool, d.account, made.draftId); return null; }
  const review = where ? await require("./draft-review").share(userId, { kind: require("./draft-review").kindOf(tool), account: d.account, draftId: made.draftId, ...where })
    .catch((e) => { console.error("[prepared-drafts] no review link:", e.message); return null; }) : null;
  return { place: WHERE[tool], from: from || d.account || "your address", ...(review ? { review: { platform: where.absolute ? "app" : where.platform, url: review.url, draft: review.draft } } : {}) };
}

// Drafts the draft tools made, as Closedhand left them, and where it was
// asked: Closedhand's own later changes keep the record up to date, so a
// draft reworked in the chat still goes once a reply went another way. A
// draft it only changed (one the person wrote) is theirs and never recorded.
const MADE = { gmail_create_draft: "gmail_reply", outlook_create_draft: "outlook_reply", create_mail_draft: "reply_to_mail" };
const CHANGED = { gmail_draft_update: "gmail_reply", outlook_draft_update: "outlook_reply", update_mail_draft: "reply_to_mail" };
async function noteMade(userId, toolName, input, result) {
  const tool = MADE[toolName] || CHANGED[toolName];
  if (!tool || !userId || !result || result.success !== true || !result.draft_id) return;
  const draftId = String(result.draft_id);
  const account = result.account && result.account !== "primary" ? result.account : null;
  const version = await require("./tools/handlers").draftVersion(tool, account, draftId).catch(() => null);
  if (!version) return;
  if (MADE[toolName]) {
    const { error } = await supabase.from("prepared_drafts").insert({
      user_id: userId, tool, account, draft_id: draftId, version: String(version), thread_id: result.thread_id || input?.thread_id || null,
      origin: "chat", platform: ctx.activePlatform || null, chat_id: ctx.activeChatId ? String(ctx.activeChatId) : null,
    });
    if (error) console.error("[prepared-drafts] could not record a draft:", error.message);
    return;
  }
  // A changed IMAP draft is saved under a new number. Pulse's own, changed
  // at their ask, is theirs, as its message promised, so is left as it was.
  const was = String(input?.draft_id || draftId);
  const { error } = await supabase.from("prepared_drafts").update({ draft_id: draftId, version: String(version) }).eq("user_id", userId).eq("draft_id", was).eq("origin", "chat");
  if (error) console.error("[prepared-drafts] could not update a draft record:", error.message);
}

// Whether the person or Closedhand has sent mail on this thread since, as the
// synced mail shows it. A draft's own thread is found the same way.
async function threadOf(userId, r) {
  if (r.thread_id) return r.thread_id;
  const { data } = await supabase.from("data_cache").select("data").eq("user_id", userId).eq("type", "email")
    .eq("data->>draft_id", String(r.draft_id)).limit(1);
  const thread = data?.[0]?.data?.threadId || null;
  if (thread) {
    const { error } = await supabase.from("prepared_drafts").update({ thread_id: String(thread) }).eq("id", r.id);
    if (error) console.error("[prepared-drafts] could not record a draft's thread:", error.message);
  }
  return thread;
}
async function repliedSince(userId, thread, since) {
  if (!thread) return false;
  const { data, error } = await supabase.from("data_cache").select("received_at, data").eq("user_id", userId).eq("type", "email")
    .eq("data->>threadId", String(thread)).gt("received_at", since);
  if (error) throw new Error(error.message);
  return (data || []).some((m) => {
    const d = m.data || {};
    return d.is_draft !== true && d.is_draft !== "true" && Array.isArray(d.labels) && d.labels.includes("SENT");
  });
}

const SEND_TOOL = { gmail_reply: "gmail_send_draft", outlook_reply: "outlook_send_draft", reply_to_mail: "send_mail_draft" };
const firstTo = (to) => String(to || "").split(",")[0].replace(/<[^>]*>/, "").replace(/["']/g, "").trim() || String(to || "").split(",")[0].trim();

// A day before a draft that has sat a week goes, named as the mailbox has it
// now, in the chat it was made in, and kept in the conversation so the
// dashboard shows it and "keep it" reaches the prepared_draft tool. Inside
// the person's context, under their lock.
async function warn(userId, r) {
  const d = await require("./tools/handlers").describeDraft(SEND_TOOL[r.tool], { draft_id: r.draft_id, account: r.account || undefined });
  const who = firstTo(d.to);
  const what = [who ? `to ${who}` : "", d.subject ? `“${d.subject}”` : ""].filter(Boolean).join(", ");
  const text = `Your draft${what ? " " + what + "," : ""} has sat untouched for a week. I'll delete it tomorrow unless you say keep it.`;
  if (r.platform && r.chat_id) {
    try { await require("./messaging").sendToPlatform(r.platform, r.chat_id, text); } catch (e) { console.error(`[prepared-drafts] could not send via ${r.platform}:`, e.message); }
  }
  require("./conversation").getConversation(userId).push({ role: "assistant", content: text, ...(r.platform ? { via: r.platform } : {}),
    about: [{ text: `The draft that goes tomorrow unless kept: draft_id ${r.draft_id}${what ? ", " + what : ""}` }] });
  require("./storage").syncAdapterBack();
  await ctx.activeUserStore.save();
  return true;
}

// Each draft not kept: one a reply has gone on its thread since is removed;
// Pulse's own after 24 hours; the chat's after a week, a day after saying so.
// Removed only as Closedhand left it; edited, sent or deleted, the record is
// forgotten and the draft left alone. The mailbox is only asked about drafts
// that may be due. Inside the person's context.
async function sweep(userId, now = Date.now()) {
  const { data: rows, error } = await supabase.from("prepared_drafts").select("id, tool, account, draft_id, version, thread_id, origin, warned_at, platform, chat_id, created_at")
    .eq("user_id", userId).eq("kept", false);
  if (error) { console.error("[prepared-drafts] could not read drafts:", error.message); return 0; }
  const h = require("./tools/handlers");
  const forget = async (r) => {
    const { error: delError } = await supabase.from("prepared_drafts").delete().eq("id", r.id);
    if (delError) console.error("[prepared-drafts] could not clear a draft record:", delError.message);
  };
  let removed = 0;
  for (const r of rows || []) {
    const age = now - new Date(r.created_at).getTime();
    const chat = r.origin === "chat";
    let replied = false;
    try { replied = await repliedSince(userId, await threadOf(userId, r), r.created_at); } catch (e) { console.error("[prepared-drafts] could not read the thread:", e.message); }
    const told = r.warned_at ? now - new Date(r.warned_at).getTime() : null;
    const due = replied || (chat ? (told !== null ? told >= DAY : age >= WEEK) : age >= DAY);
    if (!due) continue;
    let version;
    try { version = await h.draftVersion(r.tool, r.account, r.draft_id); } catch (e) { console.error("[prepared-drafts] could not read a draft, trying later:", e.message); continue; }
    if (!version || version !== r.version) { await forget(r); continue; }
    if (chat && !replied && told === null) {
      const said = await warn(userId, r).catch((e) => { console.error("[prepared-drafts] could not say a draft will go:", e.message); return false; });
      if (said) {
        const { error: e } = await supabase.from("prepared_drafts").update({ warned_at: new Date(now).toISOString() }).eq("id", r.id);
        if (e) console.error("[prepared-drafts] could not record the message:", e.message);
      }
      continue;
    }
    await h.dropPredraft(r.tool, r.account, r.draft_id);
    removed++;
    await forget(r);
  }
  return removed;
}

// The prepared_draft tool: keep one, or remove it now. Without draft_id, the
// one they were last told about, or else the most recent.
async function act({ action, draft_id }) {
  const { data: rows, error } = await supabase.from("prepared_drafts").select("id, tool, account, draft_id, version, kept, warned_at, created_at")
    .eq("user_id", ctx.activeUserId).order("created_at", { ascending: false }).limit(20);
  if (error) return { error: "Could not read the drafts just now: " + error.message };
  const told = (rows || []).filter((x) => x.warned_at).sort((x, y) => String(y.warned_at).localeCompare(String(x.warned_at)))[0];
  const r = draft_id ? (rows || []).find((x) => x.draft_id === String(draft_id)) : told || (rows || [])[0];
  if (!r) return { error: "There is no draft Closedhand made to keep or remove." };
  if (action === "keep") {
    const { error: e } = await supabase.from("prepared_drafts").update({ kept: true }).eq("id", r.id);
    return e ? { error: e.message } : { kept: true, note: "It stays in their drafts until they send or delete it." };
  }
  if (action === "remove") {
    // Only as Closedhand left it: one they changed is theirs, and deleting
    // that goes the usual way, which asks them first.
    const h = require("./tools/handlers");
    const now = await h.draftVersion(r.tool, r.account, r.draft_id);
    if (now && now !== r.version) return { error: "They changed this draft after Closedhand made it, so it is theirs: delete it the usual way, which asks them first." };
    if (now) await h.dropPredraft(r.tool, r.account, r.draft_id);
    const { error: e } = await supabase.from("prepared_drafts").delete().eq("id", r.id);
    if (e) console.error("[prepared-drafts] could not clear a draft record:", e.message);
    return now ? { removed: true } : { removed: true, note: "It was already gone from their drafts." };
  }
  return { error: 'action is "keep" or "remove".' };
}

// Every half hour, any draft that is due.
function start() {
  const run = async () => {
    try {
      const userId = require("./admin").getAdminUserId();
      const { acquireUserMutex } = require("./user-mutex");
      const { UserStore } = require("../user-store");
      const { swapToCloudStore, cleanupUserContext } = require("./storage");
      await acquireUserMutex(userId, () => ctx.runWithInheritedContext(async () => {
        swapToCloudStore(await UserStore.load(userId), userId, userId);
        try { await sweep(userId); } finally { cleanupUserContext(); }
      }));
    } catch (e) { console.error("[prepared-drafts] sweep:", e.message); }
  };
  setTimeout(run, 5 * 60 * 1000).unref?.();
  setInterval(run, 30 * 60 * 1000).unref?.();
}

module.exports = { prepare, sweep, act, start, draftLine, toolFor, noteMade };

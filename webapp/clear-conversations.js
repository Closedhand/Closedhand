// Clear conversation history: conversations and their Context Notes go,
// Pinned Facts, schedules and connections stay. The wipe behind the
// dashboard's Clear conversation history, under Your data in My Account.
// /clear in a chat only starts a fresh conversation and deletes none of this
// (lib/clear-command.js). Vendored: the bot and the dashboard each keep a
// copy (scripts/check-vendored-identical.js).
//
// Conversations live in several places and all of them go: the thread rows,
// the legacy single-row table, the web chat's transcript, the turns archived
// from long threads, the Context Notes distilled from them, and the
// conversations of Closedhand's own email, here and in its relay on
// closedhand.com. `relay` is the call to that relay, which each service makes
// its own way. Context Notes are picked by item_type, so the wipe cannot
// touch the Pinned Facts that share the memory service.
function mustWrite(result) {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

async function clearConversations(db, userId, relay) {
  const account = mustWrite(await db.from("assistant_email_accounts").select("*").eq("user_id", userId).maybeSingle());
  if (account?.address) await relay(account, "clear", "POST", { remove: false, resume: true });
  mustWrite(await db.from("assistant_email_threads").delete().eq("user_id", userId));
  mustWrite(await db.from("conversation_threads").delete().eq("user_id", userId));
  mustWrite(await db.from("web_messages").delete().eq("user_id", userId));
  mustWrite(await db.from("data_cache").delete().eq("user_id", userId).in("source", ["conversation", "assistant_email"]));
  mustWrite(await db.from("data_vectors").delete().eq("user_id", userId).eq("source_metadata->>source", "assistant_email"));
  mustWrite(await db.from("data_vectors").delete().eq("user_id", userId).eq("service", "memory")
    .eq("item_type", "conversation_summary"));
  // Every exchange, filed as it happened (lib/conversation.js indexExchanges).
  mustWrite(await db.from("data_vectors").delete().eq("user_id", userId).eq("service", "conversation"));
  // And the synced copy of the WhatsApp chat they were held in, or the days
  // cleared would be filed again from it (lib/services/wa-digest.js).
  const own = mustWrite(await db.from("chat_links").select("platform_user_id").eq("user_id", userId).eq("platform", "whatsapp_linked")) || [];
  for (const { platform_user_id: chat } of own) {
    mustWrite(await db.from("data_cache").delete().eq("user_id", userId).eq("source", "whatsapp").eq("data->>chat", String(chat)));
    mustWrite(await db.from("data_vectors").delete().eq("user_id", userId).eq("service", "whatsapp").eq("source_metadata->>chat", String(chat)));
  }
}

module.exports = { clearConversations };

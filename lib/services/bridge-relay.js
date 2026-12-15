// lib/services/bridge-relay.js -- requests to the Mac, through the database.
// The bot inserts a row; the webapp hears it (realtime-driver-poll.js, the
// database's notice), forwards it to the Bridge WS and writes the result back,
// which the bot hears the same way. The bot listens before it inserts, so an
// answer can never come before it is listening.

const crypto = require("crypto");
const { supabase } = require("../../user-store");

/**
 * Send a Bridge request via Supabase message broker.
 * @param {string} userId - The user ID
 * @param {string} action - e.g. "calendar.list", "files.list", "files.read"
 * @param {object} params - Action parameters
 * @param {number} [timeoutMs=40000] - Timeout in ms
 * @returns {Promise<object>} The result data from Bridge
 */
async function bridgeRequest(userId, action, params, timeoutMs = 40000) {
  const id = crypto.randomUUID();
  const t0 = Date.now();

  return new Promise((resolve, reject) => {
    let settled = false;
    let channel = null;
    let pollTimer = null;
    let timeoutTimer = null;

    function cleanup() {
      if (channel) {
        supabase.removeChannel(channel);
        channel = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      // Delete the row (fire and forget)
      supabase.from("bridge_requests").delete().eq("id", id).then(() => {});
    }

    function settle(err, data) {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) {
        reject(err);
      } else {
        resolve(data);
      }
    }

    function handleRow(row) {
      if (row.status === "completed") {
        console.log(`[bridge-relay] Request ${id} completed in ${Date.now() - t0}ms`);
        settle(null, row.result);
      } else if (row.status === "error") {
        console.log(`[bridge-relay] Request ${id} errored in ${Date.now() - t0}ms: ${row.error}`);
        settle(new Error(row.error || "Bridge request failed"));
      }
    }

    // Subscribe to Realtime changes on this specific row
    channel = supabase.channel(`bridge-req-${id}`)
      .on("postgres_changes", {
        event: "UPDATE",
        schema: "public",
        table: "bridge_requests",
        filter: `id=eq.${id}`,
      }, (payload) => {
        handleRow(payload.new);
      })
      .subscribe();

    // Then the request itself.
    supabase.from("bridge_requests")
      .insert({ id, user_id: userId, action, params: params || {}, status: "pending" })
      .then(({ error }) => {
        if (error) return settle(new Error(`Failed to insert bridge request: ${error.message}`));
        console.log(`[bridge-relay] Inserted request ${id}: userId=${userId}, action=${action}`);
      })
      .catch((e) => settle(new Error(`Failed to insert bridge request: ${e.message}`)));

    // Poll as fallback in case the database's notice is missed
    pollTimer = setInterval(async () => {
      if (settled) return;
      try {
        const { data } = await supabase
          .from("bridge_requests")
          .select("status, result, error")
          .eq("id", id)
          .single();
        if (data && (data.status === "completed" || data.status === "error")) {
          handleRow(data);
        }
      } catch (e) {
        // Ignore poll errors
      }
    }, 3000);

    // Timeout
    timeoutTimer = setTimeout(() => {
      console.log(`[bridge-relay] Request ${id} timed out after ${timeoutMs}ms`);
      settle(new Error(`Bridge request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
}

module.exports = { bridgeRequest };

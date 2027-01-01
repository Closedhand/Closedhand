// How Closedhand proves to a paired Mac that it holds that Mac's pairing,
// before the Mac sends its token or does anything Closedhand asks.
//
// Bridge connects to whatever answers at its address, and used to send its
// token first and do what it was asked at once, so anything answering there
// could take the token and use the Mac. Now a paired Mac opens with
//   { type: "hello", v: 2, userId, nonce }
// and Closedhand answers
//   { type: "challenge", nonce, proof }
// where proof is an HMAC-SHA256, keyed with what Closedhand keeps of the
// token (its hash, bridge-token.js), of both nonces. Bridge works the same
// out from its token (BridgeManager.swift serverProofValid) and only then
// sends { type: "auth", v: 2, token }. The token itself still goes, so a copy
// of the database, which holds only hashes, still can't act as the Mac.
// The Windows app, which knows no user, says own: true instead of a userId.
// A Mac pairing for the first time says v: 2 with its code instead; one that
// doesn't is told to update.
const crypto = require("crypto");
const bridgeToken = require("./bridge-token");

const VERSION = 2;
const LABEL = "closedhand-bridge-server";

const validUserId = (id) => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
const validNonce = (nonce) => typeof nonce === "string" && /^[0-9a-f]{32,128}$/.test(nonce);

// The key for this user's Mac: the hash of its token as the database keeps
// it (a row from before hashing is hashed here). The Mac app's own Bridge and
// the Windows app have the token made with Closedhand (BRIDGE_TOKEN), which may
// not be in the database yet.
const ownApp = (env) => !!(env.CLOSEDHAND_DESKTOP || env.CLOSEDHAND_WINDOWS_APP) && !!env.BRIDGE_TOKEN;
async function keyFor(userId, { db, env = process.env, adminId } = {}) {
  if (ownApp(env) && adminId && userId === adminId) return bridgeToken.hashBridgeToken(env.BRIDGE_TOKEN);
  const { data, error } = await db.from("user_bridges").select("token").eq("user_id", userId).eq("status", "connected").maybeSingle();
  if (error || !data || !data.token) return null;
  return bridgeToken.isHashed(data.token) ? data.token : bridgeToken.hashBridgeToken(data.token);
}

function serverProof(key, clientNonce, serverNonce) {
  return crypto.createHmac("sha256", key).update(`${LABEL}\n${clientNonce}\n${serverNonce}`).digest("hex");
}

// A computer that has not proved it is paired says only who it is: more than
// this from one ends its connection, so a stranger can't fill the memory.
const UNKNOWN_BYTES = 64 * 1024;
function smallUntilKnown(socket, ws, most = UNKNOWN_BYTES) {
  let heard = 0;
  const hear = (chunk) => {
    if (ws.bridgeUserId) return socket.off("data", hear);
    heard += chunk.length;
    if (heard > most) socket.destroy();
  };
  socket.on("data", hear);
}

module.exports = { smallUntilKnown, VERSION, validUserId, validNonce, ownApp, keyFor, serverProof };

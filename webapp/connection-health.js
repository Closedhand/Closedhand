// A saved connection is connected only while its provider still accepts it.
// When Google or Microsoft refuses the sign-in (revoked, expired, or missing
// permissions), the bot flags the row reconnect_required and stops using it.
// Setup and the dashboard then ask the person to sign in again instead of
// showing it as connected.

// WhatsApp, linked as a device, needs linking again once it asks to pair:
// the bot marks it unlinked then (lib/platforms/whatsapp-linked.js).
function needsSignIn(row) {
  if (row && row.service === "whatsapp_linked") return !!(row.metadata && row.metadata.linked === false && row.metadata.qr);
  return !!(row && row.metadata && row.metadata.reconnect_required);
}

// Service keys, split into the ones that work and the ones to sign in to again.
function split(rows) {
  const working = [], signInAgain = [];
  for (const row of rows || []) {
    if (!row || !row.service) continue;
    (needsSignIn(row) ? signInAgain : working).push(row.service);
  }
  return { working, signInAgain };
}

// Signing in again clears the flag, even when the account's details could
// not be fetched and the old ones are kept. What it was not given is worked
// out afresh from the new sign-in (missingGoogleAccess).
function cleared(metadata) {
  if (!metadata) return metadata;
  const { reconnect_required, reconnect_reason, reconnect_told, missing_access, ...rest } = metadata;
  return rest;
}

// Google's last sign-in screen has a box for each kind of access, and any can
// be left unticked. Its answer lists what was granted (the token's scope), so
// what Closedhand asked for and was not given is known as the person signs
// in, kept on the connection (metadata.missing_access) and said in setup and
// on the dashboard. The rest of the connection works meanwhile, and the
// bot's sync leaves the missing parts alone (lib/services/data-sync.js).
const GOOGLE_ACCESS = [
  ["https://www.googleapis.com/auth/gmail.readonly", "mail"],
  ["https://www.googleapis.com/auth/gmail.compose", "drafts"],
  ["https://www.googleapis.com/auth/calendar.events.owned", "calendar"],
  ["https://www.googleapis.com/auth/drive.readonly", "drive"],
  ["https://www.googleapis.com/auth/drive.file", "drive_files"],
];
// null when Google's answer did not say what it granted: nothing is judged.
function missingGoogleAccess(asked, granted) {
  if (typeof granted !== "string" || !granted.trim()) return null;
  const have = new Set(granted.trim().split(/\s+/));
  return GOOGLE_ACCESS.filter(([scope]) => (asked || []).includes(scope) && !have.has(scope)).map(([, part]) => part);
}

// What a Google account lacks, said the same in setup and on the dashboard,
// or null when it has everything asked for.
function lacksLine(missing) {
  const parts = [];
  for (const m of missing || []) {
    const part = m === "mail" || m === "drafts" ? "mail" : m === "calendar" ? "calendar" : m === "drive" || m === "drive_files" ? "Drive" : null;
    if (part && !parts.includes(part)) parts.push(part);
  }
  if (!parts.length) return null;
  const list = parts.length === 1 ? parts[0] : parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1];
  return `Google didn't give Closedhand full access to your ${list}. Sign in again and tick Select all on Google's last screen.`;
}

// Working, but short of what was asked for: shown with the ones to sign in to again.
function lacking(rows) {
  return (rows || []).filter((r) => r && r.service && !needsSignIn(r) && (r.metadata?.missing_access || []).length).map((r) => r.service);
}

module.exports = { needsSignIn, split, cleared, missingGoogleAccess, lacksLine, lacking };

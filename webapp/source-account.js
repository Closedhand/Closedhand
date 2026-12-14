// webapp/source-account.js: which account a File Search source reads, by its
// email. A Google Drive source read one of three connected Google accounts
// and its tile said only "Google Drive", so which Drive it was could not be
// told. A source keeps the connection it reads (rag_sources.account, null
// for the first account); the tile names it the way Add a source does.

const FIRST = { gdrive: "google", onedrive: "microsoft" };

// The sources, each drive's with account_email: the email of the connection
// it reads, or "" when that connection has none on record.
function withAccountEmails(sources, connections) {
  const emails = new Map((connections || []).map((c) => [c.service, (c.metadata && c.metadata.email) || ""]));
  return (sources || []).map((s) => (FIRST[s.origin]
    ? { ...s, account_email: emails.get(s.account || FIRST[s.origin]) || "" }
    : s));
}

module.exports = { withAccountEmails };

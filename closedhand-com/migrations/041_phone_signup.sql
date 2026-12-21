-- Signing up on a phone (lib/addresses.js /api/phone-signup) emails the way
-- to the download, to open on a computer. Each sending is counted, by the
-- account and by a keyed fingerprint of the address, so nobody can be sent
-- more than a few; the row is deleted within two days.
CREATE TABLE IF NOT EXISTS signup_emails (
  owner_id uuid NOT NULL REFERENCES owners(id) ON DELETE CASCADE,
  to_hash text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signup_emails_to ON signup_emails (to_hash, sent_at);
CREATE INDEX IF NOT EXISTS signup_emails_owner ON signup_emails (owner_id, sent_at);
-- When the download was last emailed to whoever a name is held for, so the
-- page says it was sent only when it was.
ALTER TABLE held_names ADD COLUMN IF NOT EXISTS emailed_at timestamptz;

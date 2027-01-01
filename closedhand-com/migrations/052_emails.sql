-- The emails closedhand.com sends people (lib/emails.js), for the insights
-- page: who each went to, which it was, when, and whether it arrived. Kept
-- when the account is deleted, where it shows as a deleted account's.
CREATE TABLE IF NOT EXISTS emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  to_email text NOT NULL,
  kind text NOT NULL,
  subject text,
  news_id uuid,
  state text NOT NULL DEFAULT 'sending',
  message_id text,
  sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS emails_owner ON emails (owner_id, sent_at);
CREATE INDEX IF NOT EXISTS emails_message ON emails (message_id);
CREATE INDEX IF NOT EXISTS emails_waiting ON emails (sent_at) WHERE state = 'waiting';
-- News written on the insights page and sent to a group of people.
CREATE TABLE IF NOT EXISTS email_news (
  id uuid PRIMARY KEY,
  subject text NOT NULL,
  message text NOT NULL,
  sent_to text,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Who asked for no more news or offers, by address, so it holds for any
-- account with that address.
CREATE TABLE IF NOT EXISTS email_offs (
  email text PRIMARY KEY,
  off_at timestamptz NOT NULL DEFAULT now()
);
-- The emails sent before there was a list of them, where something says they
-- were: the sign-up email at each sign-up on a phone, its reminder (the last
-- email to a name still held, over a day after the sign-up), the welcome after
-- setting up on a computer, and the New Year thank you.
INSERT INTO emails (owner_id, to_email, kind, state, sent_at)
  SELECT o.id, o.email, 'sign-up', 'sent', min(v.at) FROM visits v JOIN owners o ON o.id = v.owner_id
  WHERE v.kind = 'phone-signup' AND o.email <> '' GROUP BY o.id, o.email;
INSERT INTO emails (owner_id, to_email, kind, state, sent_at)
  SELECT o.id, o.email, 'reminder', 'sent', h.emailed_at FROM held_names h JOIN owners o ON o.id = h.owner_id
  WHERE o.email <> '' AND h.remind_at IS NULL AND h.emailed_at > o.created_at + interval '1 day';
INSERT INTO emails (owner_id, to_email, kind, state, sent_at)
  SELECT o.id, o.email, 'welcome', 'sent', o.welcomed_at FROM owners o
  WHERE o.email <> '' AND o.welcomed_at > (SELECT applied_at FROM schema_migrations WHERE name = '051_welcome_after_setup.sql') + interval '5 seconds'
    AND NOT EXISTS (SELECT 1 FROM emails e WHERE e.owner_id = o.id);
INSERT INTO emails (owner_id, to_email, kind, state, sent_at)
  SELECT o.id, o.email, 'new-year', 'sent', '2027-01-01T00:09:47Z' FROM included_ai_keys k JOIN owners o ON o.id = k.owner_id
  WHERE o.email <> '' AND o.created_at < '2027-01-01T00:00:00Z' AND k.free_days = 14 AND k.base_for IS NULL AND o.gift_days IS NULL AND o.gift_email_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM plus_subscriptions p WHERE p.owner_id = o.id);

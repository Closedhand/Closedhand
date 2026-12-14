-- Guardrails before launch.
--
-- Free days (lib/included-ai.js): a work or school sign-in's organisation (a
-- Google Workspace domain, a Microsoft directory other than personal
-- accounts') is kept as a one-way fingerprint, keyed with TOKEN_ENCRYPTION_KEY,
-- so one organisation cannot collect the free days for account after account.
-- starter_grants keeps it for 30 days, as it does the connection's.
ALTER TABLE owners ADD COLUMN IF NOT EXISTS org_hash text;
ALTER TABLE starter_grants ADD COLUMN IF NOT EXISTS org_hash text;
CREATE INDEX IF NOT EXISTS starter_grants_org ON starter_grants (org_hash) WHERE org_hash IS NOT NULL;

-- The free days' allowance held back until the personal URL first connects:
-- the key made at claiming has only enough to set Closedhand up, and this is
-- added once the computer answers at its personal URL.
ALTER TABLE included_ai_keys ADD COLUMN IF NOT EXISTS connect_usd numeric(10, 2);

-- Personal URLs waiting for their computer to connect, counted by the
-- connection they were claimed from (a one-way fingerprint, keyed the same
-- way), so one connection cannot hold many; cleared once it connects.
ALTER TABLE addresses ADD COLUMN IF NOT EXISTS claim_network text;
CREATE INDEX IF NOT EXISTS addresses_waiting_network ON addresses (claim_network) WHERE activated_at IS NULL AND claim_network IS NOT NULL;

-- Bug reports' screenshots, by size, for a day's budget of them; they are
-- removed when a report is resolved and after 30 days (lib/bugs.js).
ALTER TABLE bug_reports ADD COLUMN IF NOT EXISTS screenshot_bytes integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS bug_reports_created ON bug_reports (created_at);

-- Mail to an address of Closedhand's own that belongs to nobody is dropped
-- before it is counted (lib/assistant-mail-worker.js), and never charged to
-- the month's reserve for everyone, so mail to made-up addresses can't pause
-- email for all. The function is otherwise as migration 030 left it.
DO $$
DECLARE def text;
BEGIN
  def := pg_get_functiondef('reserve_mail_relay_usage(text, uuid, text, integer, bigint)'::regprocedure);
  IF position('IF answer OR direction_text = ''in'' THEN' IN def) = 0 THEN
    RAISE EXCEPTION 'reserve_mail_relay_usage no longer holds the line to change';
  END IF;
  EXECUTE replace(def, 'IF answer OR direction_text = ''in'' THEN', 'IF answer OR (direction_text = ''in'' AND owner_key_text <> ''unknown'') THEN');
END $$;

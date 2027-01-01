-- Who a deleted account belonged to, kept beside how far they got
-- (lib/visits.js remember), so the maintainer can tell what went wrong.
ALTER TABLE closed_accounts ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE closed_accounts ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE closed_accounts ADD COLUMN IF NOT EXISTS hostname text;
-- Accounts deleted before this, where their setup and steps still say.
UPDATE closed_accounts c SET
  name = coalesce(c.name, (SELECT i.name FROM setup_installs i JOIN visits v USING (install) WHERE c.visitors ? v.visitor AND i.name IS NOT NULL ORDER BY i.last_at DESC LIMIT 1)),
  email = coalesce(c.email, (SELECT i.email FROM setup_installs i JOIN visits v USING (install) WHERE c.visitors ? v.visitor AND i.email IS NOT NULL ORDER BY i.last_at DESC LIMIT 1)),
  hostname = coalesce(c.hostname, (SELECT v.detail FROM visits v WHERE c.visitors ? v.visitor AND v.kind IN ('signup', 'phone-signup') AND v.detail IS NOT NULL ORDER BY v.at DESC LIMIT 1));

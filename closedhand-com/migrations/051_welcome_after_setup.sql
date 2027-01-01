-- The welcome email after setting Closedhand up straight on a computer
-- (lib/addresses.js welcome): when an account was first emailed, so it goes
-- once and never to someone a sign-up email has welcomed. Everyone already
-- here counts as welcomed.
ALTER TABLE owners ADD COLUMN IF NOT EXISTS welcomed_at timestamptz;
UPDATE owners SET welcomed_at = now() WHERE welcomed_at IS NULL;

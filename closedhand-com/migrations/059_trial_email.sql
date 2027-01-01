-- The email to someone who signed in and has not started their free trial goes
-- an hour later, so nobody gets it who started it meanwhile (lib/addresses.js
-- sendWaiting): when it goes, and the price where they signed up, which it
-- says. Someone who starts the trial has the download sent then instead.
ALTER TABLE held_names ADD COLUMN IF NOT EXISTS mail_at timestamptz;
ALTER TABLE held_names ADD COLUMN IF NOT EXISTS trial_price text;
CREATE INDEX IF NOT EXISTS held_names_mail ON held_names (mail_at) WHERE mail_at IS NOT NULL;

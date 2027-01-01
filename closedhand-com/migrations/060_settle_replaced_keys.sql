-- A key replaced by a new one (setup run again) is kept an hour with what it
-- had used then, so requests still running on it come off the new one.
ALTER TABLE retired_ai_keys ADD COLUMN IF NOT EXISTS owner_id uuid;
ALTER TABLE retired_ai_keys ADD COLUMN IF NOT EXISTS used_usd numeric;
-- How many times an account's key was replaced on a day, which has a limit.
ALTER TABLE included_ai_keys ADD COLUMN IF NOT EXISTS swapped_on date;
ALTER TABLE included_ai_keys ADD COLUMN IF NOT EXISTS swaps integer NOT NULL DEFAULT 0;
-- When a subscription was last paid: a new month of fair use begins once it is.
ALTER TABLE plus_subscriptions ADD COLUMN IF NOT EXISTS paid_at timestamptz;
UPDATE plus_subscriptions SET paid_at = now() WHERE status = 'active' AND paid_at IS NULL;

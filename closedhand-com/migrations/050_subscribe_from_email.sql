-- A subscription taken from the sign-up email, before Closedhand is set up
-- (lib/plus.js early): its free days wait, and begin once it is.
ALTER TABLE plus_subscriptions ADD COLUMN IF NOT EXISTS waiting_setup boolean NOT NULL DEFAULT false;

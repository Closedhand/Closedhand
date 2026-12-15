-- Free days an account still had when it was deleted (lib/included-ai.js,
-- forget): the day they end and what was left of their allowance, kept with
-- the sign-in's one-way fingerprint. A new account with that sign-in gets the
-- rest, taken once, so deleting and claiming again neither gains nor loses
-- anything. Null when none were left.
ALTER TABLE starter_grants ADD COLUMN IF NOT EXISTS ends_at timestamptz;
ALTER TABLE starter_grants ADD COLUMN IF NOT EXISTS left_usd numeric(10, 2);

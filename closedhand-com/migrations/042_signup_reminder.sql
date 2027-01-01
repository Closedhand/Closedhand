-- When to remind someone who signed up on a phone that Closedhand still has to
-- be set up on a computer (lib/addresses.js): two days after their first
-- email, once. Empty for everyone who signed up before there was a reminder,
-- as they were told of one email only.
ALTER TABLE held_names ADD COLUMN IF NOT EXISTS remind_at timestamptz;

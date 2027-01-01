-- More free days than the usual 7 (lib/included-ai.js), two ways.
-- A gift: an account given more of them, when set up by a day. The New Year
-- one goes to those who signed up on a phone in December 2026 and are still
-- waiting for their reminder: 14, set up by the end of 31 January 2027
-- wherever they are.
ALTER TABLE owners ADD COLUMN IF NOT EXISTS gift_days integer;
ALTER TABLE owners ADD COLUMN IF NOT EXISTS gift_until timestamptz;
UPDATE owners o SET gift_days = 14, gift_until = '2027-02-01T08:00:00Z' FROM held_names h
  WHERE h.owner_id = o.id AND h.remind_at IS NOT NULL AND h.emailed_at < '2026-12-31T12:00:00Z';
-- And subscribing during the free days, which adds 7, once per person:
-- extra_at is when that was given. free_days is how many a key's free days
-- are in all, where that isn't 7, as people are told them.
ALTER TABLE starter_grants ADD COLUMN IF NOT EXISTS extra_at timestamptz;
ALTER TABLE included_ai_keys ADD COLUMN IF NOT EXISTS free_days integer;

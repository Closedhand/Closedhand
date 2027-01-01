-- The New Year gift (047) is for setting up by the end of 3 January 2027,
-- wherever they are, so its email goes on New Year's morning, not the 5th.
UPDATE owners SET gift_until = '2027-01-04T12:00:00Z' WHERE gift_until = '2027-02-01T08:00:00Z';
UPDATE held_names h SET remind_at = h.remind_at - interval '4 days' FROM owners o
  WHERE o.id = h.owner_id AND o.gift_days = 14 AND h.remind_at >= '2027-01-05T00:00:00Z' AND h.remind_at < '2027-01-06T00:00:00Z';
-- Those already using Closedhand were given 7 more days, and are told on the
-- morning of the 5th: when that email goes, cleared as it does.
ALTER TABLE owners ADD COLUMN IF NOT EXISTS gift_email_at timestamptz;
UPDATE owners o SET gift_email_at = '2027-01-05T00:00:00Z' FROM included_ai_keys k
  WHERE k.owner_id = o.id AND k.free_days = 14 AND k.base_for IS NULL AND k.stopped_at IS NULL AND o.gift_days IS NULL
    AND NOT EXISTS (SELECT 1 FROM plus_subscriptions p WHERE p.owner_id = o.id);

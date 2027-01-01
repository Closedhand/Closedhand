-- The language of the browser someone signed up in on a phone, so the reminder
-- (lib/signup-email.js) comes in it as the first email does. Kept only as long
-- as the personal URL is held. Those already waiting for theirs get it from
-- the browser's own arrival on the site (visits).
ALTER TABLE held_names ADD COLUMN IF NOT EXISTS lang text;
UPDATE held_names h SET lang = (
    SELECT nullif(split_part(v.detail, ', ', 2), '') FROM visits v
    WHERE v.kind = 'arrive' AND v.visitor IN (SELECT visitor FROM visits WHERE owner_id = h.owner_id)
    ORDER BY v.at DESC LIMIT 1)
  WHERE h.owner_id IS NOT NULL AND h.lang IS NULL;

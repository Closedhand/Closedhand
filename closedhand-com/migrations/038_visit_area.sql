-- Where in their country a visitor is, as Cloudflare names it (city and
-- region), when Cloudflare is set to say so (lib/visits.js).
ALTER TABLE visits ADD COLUMN IF NOT EXISTS area text;

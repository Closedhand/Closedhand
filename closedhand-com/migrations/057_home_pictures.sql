-- Pictures made from the home page's question box (lib/ask.js homePicture),
-- counted by day and nothing more, as its questions are (033_site_asks.sql).
ALTER TABLE site_asks ADD COLUMN IF NOT EXISTS pictures integer NOT NULL DEFAULT 0;

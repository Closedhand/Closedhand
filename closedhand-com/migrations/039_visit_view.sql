-- The page view a step came from, a number the page makes when it opens and
-- keeps only in memory (public/visit.js), so a click or leave joins the
-- visitor who opened the page when their internet address changed meanwhile.
ALTER TABLE visits ADD COLUMN IF NOT EXISTS view text;
CREATE INDEX IF NOT EXISTS visits_view ON visits (view) WHERE view IS NOT NULL;

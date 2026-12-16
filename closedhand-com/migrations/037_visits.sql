-- Each visitor's steps on the website (lib/visits.js): pages seen, clicks,
-- time on a page, Download, the question box, messages, sign-ins and the
-- account a sign-in led to. A visitor is a keyed fingerprint of their
-- internet address and browser, and place one of the address alone, which
-- ties a sign-up made from the Mac app to the browser that downloaded it;
-- never the address itself. Kept for a year.
CREATE TABLE IF NOT EXISTS visits (
  id bigserial PRIMARY KEY,
  visitor text NOT NULL,
  place text,
  at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL,
  path text,
  detail text,
  referrer text,
  country text,
  device text,
  owner_id uuid REFERENCES owners(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS visits_visitor_at ON visits (visitor, at);
CREATE INDEX IF NOT EXISTS visits_at ON visits (at);
CREATE INDEX IF NOT EXISTS visits_place_at ON visits (place, at);
CREATE INDEX IF NOT EXISTS visits_owner ON visits (owner_id) WHERE owner_id IS NOT NULL;

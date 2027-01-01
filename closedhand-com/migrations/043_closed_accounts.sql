-- What an account leaves behind when the person deletes it (lib/visits.js
-- remember), so the maintainer can see what went wrong: how far they got, on
-- what computer, and what they said. Never who they were: no name, email or
-- personal URL.
CREATE TABLE IF NOT EXISTS closed_accounts (
  id uuid PRIMARY KEY,
  signed_up timestamptz,
  closed_at timestamptz NOT NULL DEFAULT now(),
  provider text,
  country text,
  area text,
  device text,
  source text,
  visitors jsonb NOT NULL DEFAULT '[]',
  setup jsonb,
  connected_at timestamptz,
  last_online timestamptz,
  free_days boolean NOT NULL DEFAULT false,
  subscribed boolean NOT NULL DEFAULT false,
  used_usd numeric,
  limit_usd numeric,
  reason text
);
-- Accounts deleted before this: their sign-up is still on the timeline with no
-- account behind it. When they went was not kept, so their last step stands in.
INSERT INTO closed_accounts (id, signed_up, closed_at, country, area, device, source, visitors, setup)
  SELECT gen_random_uuid(), g.signed_up, v.last, v.country, v.area, v.device, v.source, jsonb_build_array(g.visitor), s.setup
  FROM (SELECT visitor, min(at) AS signed_up FROM visits WHERE kind IN ('signup', 'phone-signup') AND owner_id IS NULL GROUP BY visitor) g
  CROSS JOIN LATERAL (SELECT max(at) AS last, (array_agg(country ORDER BY at) FILTER (WHERE country <> ''))[1] AS country,
      (array_agg(area ORDER BY at) FILTER (WHERE area IS NOT NULL))[1] AS area, (array_agg(device ORDER BY at) FILTER (WHERE device IS NOT NULL))[1] AS device,
      (array_agg(referrer ORDER BY at) FILTER (WHERE referrer IS NOT NULL))[1] AS source
    FROM visits WHERE visitor = g.visitor) v
  LEFT JOIN LATERAL (SELECT json_build_object('next', i.next, 'finished', i.finished, 'llm', i.llm, 'version', i.version, 'desktop', i.desktop, 'computer', i.computer) AS setup
    FROM setup_installs i WHERE i.install IN (SELECT install FROM visits WHERE visitor = g.visitor AND install IS NOT NULL) ORDER BY i.last_at DESC LIMIT 1) s ON true
  WHERE NOT EXISTS (SELECT 1 FROM closed_accounts);

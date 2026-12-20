-- How far each computer's setup has got, as its setup tells closedhand.com
-- (webapp/setup-report.js), and who is setting it up once their mail account
-- is connected. Each step also lands on the visitor's timeline (visits.install).
CREATE TABLE IF NOT EXISTS setup_installs (
  install text PRIMARY KEY,
  first_at timestamptz NOT NULL DEFAULT now(),
  last_at timestamptz NOT NULL DEFAULT now(),
  name text,
  email text,
  next text,
  done jsonb NOT NULL DEFAULT '[]',
  finished boolean NOT NULL DEFAULT false,
  llm text,
  version text,
  desktop boolean,
  computer jsonb,
  zone text
);
ALTER TABLE visits ADD COLUMN IF NOT EXISTS install text;
CREATE INDEX IF NOT EXISTS visits_install ON visits (install) WHERE install IS NOT NULL;

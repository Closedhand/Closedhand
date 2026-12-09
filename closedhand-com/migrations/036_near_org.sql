-- The NEAR AI organisation closedhand.com's keys are in (lib/included-ai-near.js),
-- kept from the first sign-in that reaches one: a later sign-in that sees
-- another (one made with the wrong account) is refused and told, not used.
ALTER TABLE near_session ADD COLUMN IF NOT EXISTS org_id text;

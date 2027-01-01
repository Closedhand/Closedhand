-- 107_data_cache_email_draft.sql: a draft's cached message, found by the
-- draft's id.
--
-- Every Gmail draft action finds the account that owns the draft by looking
-- up its cached message by data->>'draft_id' (lib/tools/handlers.js
-- draftAccountFor), as do the clean-up of unused drafts and the checks before
-- a send. With nothing indexing it, each lookup read every email the person
-- has cached: measured on an account with 32,303, 3.1 s a lookup, so a save
-- from a draft's review page (four lookups) took 33 s and opening one of its
-- files 13 s. Only drafts carry a draft_id, so the index holds just those.
--
-- Runner-managed: idempotent.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_data_cache_email_draft
  ON data_cache (user_id, (data->>'draft_id')) WHERE type = 'email' AND (data->>'draft_id') IS NOT NULL;

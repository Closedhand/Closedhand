-- 103_data_cache_email_thread.sql: a mail thread's cached messages, found by
-- the thread's id.
--
-- Every reply tells the chat what Closedhand made in their accounts this week,
-- as it is now (lib/made.js): for each draft, the messages on its thread,
-- matched by data->>'threadId'. With nothing indexing it, each draft looked
-- at every record the person has cached: measured on an account with 42,787,
-- 1.4 s a draft, so 3 to 5 s before every reply with 11 drafts that week.
--
-- Runner-managed: idempotent.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_data_cache_email_thread
  ON data_cache (user_id, (data->>'threadId')) WHERE type = 'email';

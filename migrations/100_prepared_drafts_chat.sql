-- 100_prepared_drafts_chat.sql: mail drafts Closedhand made in a chat or a
-- task join the reply drafts Pulse made on its own (072), so one never used
-- is cleared away (lib/prepared-drafts.js): once a reply has gone on its
-- thread, or a day after the person is told it has sat a week. origin is
-- 'pulse' or 'chat'; warned_at is when they were told it would go; platform
-- and chat_id are the chat it was made in, where they are told. Nothing of
-- the email itself is kept.
--
-- Runner-managed: idempotent.

ALTER TABLE prepared_drafts ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'pulse';
ALTER TABLE prepared_drafts ADD COLUMN IF NOT EXISTS warned_at timestamptz;
ALTER TABLE prepared_drafts ADD COLUMN IF NOT EXISTS platform text;
ALTER TABLE prepared_drafts ADD COLUMN IF NOT EXISTS chat_id text;

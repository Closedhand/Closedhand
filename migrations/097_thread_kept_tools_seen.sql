-- 097_thread_kept_tools_seen.sql: when a conversation last replied, and the
-- day each of its kept tools (095) was last used: { "at": "<time>", "used":
-- { "<tool>": "YYYY-MM-DD" } }. A tool not used for a week goes from the list
-- on a reply whose cache has lapsed anyway (lib/kept-tools.js prune), so the
-- list stops growing for good.
--
-- Runner-managed: idempotent (see lib/migrations.js).

ALTER TABLE conversation_threads ADD COLUMN IF NOT EXISTS kept_tools_seen jsonb NOT NULL DEFAULT '{}'::jsonb;

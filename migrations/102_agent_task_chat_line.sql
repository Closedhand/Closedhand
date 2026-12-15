-- 102_agent_task_chat_line.sql: the message a background task's line went as
-- in a chat app (lib/task-line.js), so a line left by a restart is taken away
-- when the task runs again or its answer lands.
--
-- Runner-managed: idempotent.

ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS chat_line jsonb;

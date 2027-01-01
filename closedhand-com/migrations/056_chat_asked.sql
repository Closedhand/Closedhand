-- How many of a day's messages in the chat (053_chat_and_removed.sql) were
-- asked on the home page before signing up: those are some of the chat's free
-- ones, counted once (lib/ask.js brought).
ALTER TABLE chat_days ADD COLUMN IF NOT EXISTS asked int NOT NULL DEFAULT 0;

-- The chat on closedhand.com for someone signed up without Closedhand on a
-- computer yet (lib/ask.js chat): how many messages each account sent each
-- day, and how many pictures were made for it, for its daily limit. Never
-- what was said or made.
CREATE TABLE IF NOT EXISTS chat_days (
  owner_id uuid NOT NULL,
  day date NOT NULL,
  messages int NOT NULL DEFAULT 0,
  pictures int NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, day)
);
CREATE INDEX IF NOT EXISTS chat_days_day ON chat_days (day);
-- When the Windows app said it was being removed from that computer
-- (windows/src/Pc.cs), until Closedhand is heard from there again.
ALTER TABLE setup_installs ADD COLUMN IF NOT EXISTS removed_at timestamptz;

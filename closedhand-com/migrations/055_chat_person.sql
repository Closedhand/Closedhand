-- The chat's free messages and first picture are each person's once: a day's
-- row carries the same one-way fingerprint of the sign-in that the free trial
-- is counted by (011_starter_grants.sql), so deleting the account and signing
-- up again does not start the count again.
ALTER TABLE chat_days ADD COLUMN IF NOT EXISTS person_hash text;
CREATE INDEX IF NOT EXISTS chat_days_person ON chat_days (person_hash) WHERE person_hash IS NOT NULL;

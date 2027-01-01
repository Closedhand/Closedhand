-- The chat is the subscription's, with no free messages to count once a
-- person, so its days keep no fingerprint of anyone's sign-in, those already
-- kept included (the index from 055_chat_person.sql goes with the column).
ALTER TABLE chat_days DROP COLUMN IF EXISTS person_hash;

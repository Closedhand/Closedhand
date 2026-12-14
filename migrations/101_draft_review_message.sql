-- 101_draft_review_message.sql: the WhatsApp message a draft's card went as
-- (lib/draft-review.js noteMessage), so a 👍 on that message sends the draft.
--
-- Runner-managed: idempotent.

ALTER TABLE draft_reviews ADD COLUMN IF NOT EXISTS message_id text;

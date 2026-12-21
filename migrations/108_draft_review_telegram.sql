-- 108_draft_review_telegram.sql: the Telegram message a draft's card went as,
-- "chat:message" (lib/draft-review.js noteTelegram), so its buttons go once
-- the draft is sent another way.
--
-- Runner-managed: idempotent.

ALTER TABLE draft_reviews ADD COLUMN IF NOT EXISTS telegram_message text;

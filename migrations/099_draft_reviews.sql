-- 099_draft_reviews.sql: a mail draft's review page, /draft/<id>
-- (lib/draft-review.js). A row says only where the draft is (its mailbox and
-- id), a fingerprint of it as the chat named it, and the chat it was shared
-- in. Nothing of the email itself is kept: the page reads the draft from the
-- mailbox each time it opens. A link lasts a day; older rows are removed as
-- new ones are made.
--
-- Runner-managed: idempotent.

CREATE TABLE IF NOT EXISTS draft_reviews (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  kind text NOT NULL,
  account text,
  draft_id text NOT NULL,
  seen text NOT NULL,
  platform text,
  chat_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);

CREATE INDEX IF NOT EXISTS draft_reviews_user ON draft_reviews (user_id, created_at);

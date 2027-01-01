-- The key of someone subscribed with no Closedhand on a computer yet, which
-- the chat on closedhand.com uses meanwhile (lib/included-ai.js forChat), so
-- what they use there is their subscription's. Sealed, and gone from here
-- once their computer has a key.
ALTER TABLE included_ai_keys ADD COLUMN IF NOT EXISTS sealed text;

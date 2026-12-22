-- A page that only lays out a chat answer's table again (lib/chat-tables.js)
-- is a copy: the answer stays in the chat, so the page may go in time
-- (lib/page-expiry.js). Every other page is kept until the person deletes it.
ALTER TABLE reports ADD COLUMN IF NOT EXISTS copy_of_answer boolean NOT NULL DEFAULT false;
UPDATE reports SET copy_of_answer = true WHERE reason = 'A chat answer with a table, laid out as one';

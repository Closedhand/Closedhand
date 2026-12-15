-- 106_rows_need_their_account.sql: once an account is deleted, nothing can
-- write its rows again.
--
-- Deleting the account empties every table with a user_id (webapp/
-- account-wipe.js) and then the profile. Half those tables pointed at the
-- profile; the other half took any id at all. So work already under way for
-- the person kept writing after they were gone: on 2026-12-06 the mailbox
-- backfill, running from memory in the bot, went on putting the deleted
-- account's mail back into data_cache, which "Delete my account" says it
-- removes for good.
--
-- Now every table whose user_id is an account's id points at the profile, and
-- goes with it. NOT VALID: rows already there are left as they are, and only
-- what is written from now on must belong to an account that exists. A table
-- whose user_id is text (bridge_requests) holds ids of another kind and is
-- left out.
--
-- Runner-managed: idempotent.

DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'user_id' AND c.data_type = 'uuid'
      AND tb.table_type = 'BASE TABLE' AND c.table_name <> 'profiles'
      AND NOT EXISTS (
        SELECT 1 FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
        WHERE k.contype = 'f' AND k.conrelid = ('public.' || quote_ident(c.table_name))::regclass AND a.attname = 'user_id')
  LOOP
    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE NOT VALID',
      t, left(t, 50) || '_user_id_account');
  END LOOP;
END
$$;

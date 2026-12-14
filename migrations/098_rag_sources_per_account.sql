-- 098_rag_sources_per_account.sql: a File Search source is a folder of one
-- account's drive. The key held only the kind of drive and the folder, so the
-- whole of a second Google account's Drive ("root" on every Drive) was
-- refused as already added, and nothing said so. The first account of a
-- service is kept as no account (null), as it always was.
--
-- Runner-managed: idempotent (see lib/migrations.js).

ALTER TABLE rag_sources DROP CONSTRAINT IF EXISTS rag_sources_user_id_origin_path_key;
CREATE UNIQUE INDEX IF NOT EXISTS rag_sources_user_origin_account_path ON rag_sources (user_id, origin, COALESCE(account, ''), path);

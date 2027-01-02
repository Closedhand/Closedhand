-- 116_held_items.sql: how much Closedhand holds from each connection, for what
-- the bead in the main window opens (webapp/held.js). One count over the index
-- rather than the rows, which a store of tens of thousands would take seconds
-- to send.
--
-- Runner-managed: idempotent (see lib/migrations.js).
CREATE OR REPLACE FUNCTION held_items(match_user_id uuid)
RETURNS TABLE (source text, type text, n int, oldest timestamptz)
LANGUAGE sql STABLE AS $fn$
  SELECT dc.source, dc.type, count(*)::int, min(dc.received_at)
    FROM data_cache dc
   WHERE dc.user_id = match_user_id
   GROUP BY dc.source, dc.type
  UNION ALL
  SELECT 'files', 'file', count(*)::int, NULL::timestamptz
    FROM rag_documents rd
   WHERE rd.user_id = match_user_id AND rd.status = 'ready'
  HAVING count(*) > 0;
$fn$;

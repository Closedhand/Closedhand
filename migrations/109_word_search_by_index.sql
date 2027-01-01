-- 109_word_search_by_index.sql: the word search finds its rows by its index.
--
-- Every reply that recalls anything, and every search, runs this. On a store
-- of 48,000 rows everyday words took 2.2 to 2.8 seconds: they match many rows,
-- so the planner reckoned a read of the whole table on one core cheaper, and
-- that read unpacks every row's word list, 5 to 8 KB each, to test it. By the
-- index only the rows that match are unpacked, to rank them: 0.7 to 1.0.
--
-- Same arguments, same rows, same order as 096. Two things differ:
--   IS NOT DISTINCT FROM says the same as = for an id that is never null, and
--   keeps the index on user_id, which matches nearly every row, from being
--   picked instead of the one on the words.
--   The settings are the function's own, so they hold only while it runs and
--   go with it when the data moves to another computer. The parallel ones let
--   the ranking, most of what is left, use more than one core.
--
-- Runner-managed: idempotent (see lib/migrations.js).

CREATE OR REPLACE FUNCTION search_data_cache_lexical(
  match_user_id uuid,
  query_tokens text[],
  match_count int DEFAULT 20,
  filter_type text DEFAULT NULL,
  exclude_type text DEFAULT NULL,
  filter_source text DEFAULT NULL,
  per_type int DEFAULT NULL,
  filter_since timestamptz DEFAULT NULL
) RETURNS TABLE (
  external_id text,
  source text,
  type text,
  data jsonb,
  rank real,
  synced_at timestamptz
) LANGUAGE plpgsql STABLE
  SET enable_seqscan = off
  SET parallel_setup_cost = 0
  SET parallel_tuple_cost = 0
  SET min_parallel_table_scan_size = '1MB'
  SET max_parallel_workers_per_gather = 4
AS $fn$
DECLARE
  q tsquery := NULL;
  tok text;
  part tsquery;
BEGIN
  IF query_tokens IS NULL OR array_length(query_tokens, 1) IS NULL THEN
    RETURN;
  END IF;

  FOREACH tok IN ARRAY query_tokens LOOP
    part := plainto_tsquery('simple', tok);
    IF part IS NOT NULL AND numnode(part) > 0 THEN
      q := CASE WHEN q IS NULL THEN part ELSE q || part END;
    END IF;
  END LOOP;

  IF q IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT m.external_id, m.source, m.type, m.data, m.rank, m.synced_at
  FROM (
    SELECT dc.external_id, dc.source, dc.type, dc.data, dc.synced_at, dc.received_at,
           ts_rank_cd(dc.fts, q) AS rank,
           row_number() OVER (PARTITION BY dc.type
             ORDER BY ts_rank_cd(dc.fts, q) DESC, dc.received_at DESC NULLS LAST) AS nth
    FROM data_cache dc
    WHERE dc.user_id IS NOT DISTINCT FROM match_user_id
      AND (filter_type IS NULL OR dc.type = filter_type)
      AND (exclude_type IS NULL OR dc.type <> exclude_type)
      AND (filter_source IS NULL OR left(dc.source, length(filter_source)) = filter_source)
      AND (filter_since IS NULL OR dc.received_at >= filter_since)
      AND dc.fts @@ q
  ) m
  WHERE per_type IS NULL OR m.nth <= per_type
  ORDER BY m.rank DESC, m.received_at DESC NULLS LAST
  LIMIT match_count;
END
$fn$;

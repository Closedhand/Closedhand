-- 115_word_search_unread.sql: the word search reads only the items that could win.
--
-- It unpacked the word list of every item holding any word asked for, 5 to 8 KB
-- each, to see which of the words it held. Everyday words are in thousands of
-- emails, so each reply that recalls anything waited 0.7 to 1.9 s for it on a
-- store of 47,000. The index already knows which items hold a word: each word is
-- looked up there once, which gives what an item holds and how rare each word is
-- without opening it. Only the best of each kind by that are then opened, to
-- weigh how often the words come up.
--
-- Same arguments and same scores as 114. Of the items that tie on the words
-- they hold, the newest go forward.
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
  SET work_mem = '16MB'
AS $fn$
DECLARE
  q tsquery := NULL;
  tok text;
  part tsquery;
  parts tsquery[] := '{}';
BEGIN
  IF query_tokens IS NULL OR array_length(query_tokens, 1) IS NULL THEN
    RETURN;
  END IF;

  FOREACH tok IN ARRAY query_tokens LOOP
    part := plainto_tsquery('simple', tok);
    IF part IS NOT NULL AND numnode(part) > 0 AND NOT (part = ANY (parts)) THEN
      q := CASE WHEN q IS NULL THEN part ELSE q || part END;
      parts := parts || part;
    END IF;
  END LOOP;

  IF q IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH words AS (
    SELECT u.ord, u.w FROM unnest(parts) WITH ORDINALITY u(w, ord)
  ), held AS MATERIALIZED (
    -- Which items hold which word, a word at a time, from the index alone.
    SELECT words.ord, i.item, i.kind, i.at
    FROM words CROSS JOIN LATERAL (
      SELECT dc.id AS item, dc.type AS kind, dc.received_at AS at
      FROM data_cache dc
      WHERE dc.user_id IS NOT DISTINCT FROM match_user_id
        AND (filter_type IS NULL OR dc.type = filter_type)
        AND (exclude_type IS NULL OR dc.type <> exclude_type)
        AND (filter_source IS NULL OR left(dc.source, length(filter_source)) = filter_source)
        AND (filter_since IS NULL OR dc.received_at >= filter_since)
        AND dc.fts @@ words.w
      OFFSET 0
    ) i
  ), worth AS (
    SELECT h.ord, ln(1 + (SELECT count(DISTINCT held.item) FROM held)::float8 / count(*)) AS w
    FROM held h GROUP BY h.ord
  ), found AS (
    SELECT h.item, min(h.kind) AS kind, min(h.at) AS at, sum(worth.w) AS base
    FROM held h JOIN worth ON worth.ord = h.ord
    GROUP BY h.item
  ), placed_first AS (
    SELECT f.*, row_number() OVER (PARTITION BY f.kind ORDER BY f.base DESC, f.at DESC NULLS LAST) AS nth
    FROM found f
  ), near AS (
    SELECT p.*, min(p.base) FILTER (WHERE p.nth <= match_count * 4) OVER (PARTITION BY p.kind) AS last_in
    FROM placed_first p
  ), scored AS (
    SELECT n.item, n.kind, n.at, n.base + ts_rank_cd(dc.fts, q, 1 | 32)::float8 AS score
    FROM near n JOIN data_cache dc ON dc.id = n.item
    -- How often adds less than 1, so an item 1 or more behind the last of the
    -- best can't catch up and stays shut.
    WHERE n.nth <= match_count * 4 OR (n.nth <= match_count * 100 AND n.base > n.last_in - 1)
  ), best AS (
    SELECT s.*, row_number() OVER (PARTITION BY s.kind ORDER BY s.score DESC, s.at DESC NULLS LAST) AS nth
    FROM scored s
  ), titled AS (
    SELECT b.item, b.kind, b.at,
           b.score + 0.5 * (SELECT coalesce(sum(worth.w), 0) FROM words JOIN worth ON worth.ord = words.ord
             WHERE to_tsvector('simple', concat_ws(' ', dc.data->>'subject', dc.data->>'summary', dc.data->>'title', dc.data->>'chat_name')) @@ words.w) AS score
    FROM best b JOIN data_cache dc ON dc.id = b.item
    WHERE b.nth <= match_count * 4
  ), placed AS (
    SELECT t.*, row_number() OVER (PARTITION BY t.kind ORDER BY t.score DESC, t.at DESC NULLS LAST) AS nth
    FROM titled t
  )
  SELECT dc.external_id, dc.source, dc.type, dc.data, p.score::real, dc.synced_at
  FROM placed p JOIN data_cache dc ON dc.id = p.item
  WHERE per_type IS NULL OR p.nth <= per_type
  ORDER BY p.score DESC, p.at DESC NULLS LAST
  LIMIT match_count;
END
$fn$;

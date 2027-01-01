-- 114_word_search_by_rarity.sql: the word search ranks an item by how many of
-- the words it holds and how rare each is among this person's items, the way
-- search engines do, with a word in the title counting half again. It ranked
-- by how often any one of them came up (ts_rank_cd over an OR), so an advert
-- saying "stock" fifty times came before the one email titled with every word
-- searched for, which was then never among the thirty kept.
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
  ), found AS MATERIALIZED (
    -- Each item's words are read out once (fts || ''), not once a word.
    SELECT dc.id AS item, dc.type AS kind, dc.received_at AS at,
           ts_rank_cd(v.f, q, 1 | 32)::float8 AS often,
           (SELECT array_agg(v.f @@ words.w ORDER BY words.ord) FROM words) AS holds
    FROM data_cache dc CROSS JOIN LATERAL (SELECT dc.fts || ''::tsvector AS f OFFSET 0) v
    WHERE dc.user_id IS NOT DISTINCT FROM match_user_id
      AND (filter_type IS NULL OR dc.type = filter_type)
      AND (exclude_type IS NULL OR dc.type <> exclude_type)
      AND (filter_source IS NULL OR left(dc.source, length(filter_source)) = filter_source)
      AND (filter_since IS NULL OR dc.received_at >= filter_since)
      AND dc.fts @@ q
  ), worth AS (
    SELECT h.ord, ln(1 + (SELECT count(*) FROM found)::float8 / greatest(1, count(*) FILTER (WHERE h.held))) AS w
    FROM found CROSS JOIN LATERAL unnest(found.holds) WITH ORDINALITY h(held, ord)
    GROUP BY h.ord
  ), scored AS (
    SELECT f.item, f.kind, f.at,
           f.often + (SELECT coalesce(sum(worth.w), 0) FROM unnest(f.holds) WITH ORDINALITY h(held, ord) JOIN worth ON worth.ord = h.ord WHERE h.held) AS score
    FROM found f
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

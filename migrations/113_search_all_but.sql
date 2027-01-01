-- 113_search_all_but.sql: a search of everything but one service. Mail is
-- most of what an index holds, so chats, notes and past conversations were
-- crowded out of a search that ranked them against it (lib/services/usi.js
-- search, `exclude`). What is left is small, so it is measured whole, not
-- through the index, which would look near mail first and then drop it.
DROP FUNCTION IF EXISTS search_data_vectors(vector, uuid, double precision, integer, text, timestamptz);

CREATE OR REPLACE FUNCTION search_data_vectors(
  query_embedding vector,
  match_user_id uuid,
  match_threshold double precision DEFAULT 0.3,
  match_count integer DEFAULT 15,
  filter_service text DEFAULT NULL,
  filter_since timestamptz DEFAULT NULL,
  exclude_service text DEFAULT NULL
) RETURNS TABLE (
  id uuid,
  service text,
  item_type text,
  external_id text,
  content text,
  source_metadata jsonb,
  enrichment_level text,
  similarity double precision
) LANGUAGE plpgsql AS $fn$
BEGIN
  IF exclude_service IS NOT NULL THEN
    RETURN QUERY
    WITH rest AS MATERIALIZED (
      SELECT sv.id AS vid, 1 - (sv.embedding <=> query_embedding) AS near
      FROM data_vectors sv
      WHERE sv.user_id = match_user_id
        AND sv.embedding IS NOT NULL
        AND sv.service <> exclude_service
        AND (filter_service IS NULL OR sv.service = filter_service)
    )
    SELECT sv.id, sv.service, sv.item_type, sv.external_id, sv.content,
           sv.source_metadata, sv.enrichment_level, r.near AS similarity
    FROM rest r JOIN data_vectors sv ON sv.id = r.vid
    WHERE r.near > match_threshold
    ORDER BY r.near DESC
    LIMIT match_count;
    RETURN;
  END IF;

  IF filter_since IS NULL THEN
    RETURN QUERY
    SELECT sv.id, sv.service, sv.item_type, sv.external_id, sv.content,
           sv.source_metadata, sv.enrichment_level,
           1 - (sv.embedding <=> query_embedding) AS similarity
    FROM data_vectors sv
    WHERE sv.user_id = match_user_id
      AND sv.embedding IS NOT NULL
      AND 1 - (sv.embedding <=> query_embedding) > match_threshold
      AND (filter_service IS NULL OR sv.service = filter_service)
    ORDER BY sv.embedding <=> query_embedding
    LIMIT match_count;
    RETURN;
  END IF;

  RETURN QUERY
  WITH items AS (
    SELECT sv.id AS item
    FROM data_cache dc
    JOIN data_vectors sv ON sv.user_id = dc.user_id AND sv.external_id = dc.external_id AND sv.piece_of IS NULL
    WHERE dc.user_id = match_user_id
      AND dc.received_at >= filter_since
      AND (filter_service IS NULL OR sv.service = filter_service)
    ORDER BY dc.received_at DESC
    LIMIT 2000
  ), measured AS (
    SELECT i.item AS vid FROM items i
    UNION
    SELECT sv.id FROM data_vectors sv JOIN items i ON sv.piece_of = i.item
  )
  SELECT sv.id, sv.service, sv.item_type, sv.external_id, sv.content,
         sv.source_metadata, sv.enrichment_level,
         1 - (sv.embedding <=> query_embedding) AS similarity
  FROM measured m
  JOIN data_vectors sv ON sv.id = m.vid
  WHERE sv.embedding IS NOT NULL
    AND 1 - (sv.embedding <=> query_embedding) > match_threshold
  ORDER BY sv.embedding <=> query_embedding
  LIMIT match_count;
END
$fn$;

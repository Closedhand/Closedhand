-- 104_planner_fast_disk.sql: plan queries for the disks Closedhand runs on.
--
-- Postgres's default random_page_cost (4) is for spinning disks, where
-- reading pages out of order is slow. With it, Postgres judged reading a
-- whole table cheaper than its index whenever a search word was in about one
-- row in eight: a mail search for "order" read every one of some 43,000
-- cached records and decoded each one's word index, 1.85 s, where the index
-- takes 25 ms, and a chat that searched three times waited 5 s each time.
-- The computers Closedhand runs on read out of order about as fast as in
-- order (SSDs), and 1.1 is the usual setting for them. Measured on real data,
-- every search the chat runs was as fast or faster: the meaning search over a
-- week went from 290-420 ms to 24-55 ms. Each new connection takes it.
--
-- Runner-managed: idempotent.

DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET random_page_cost = 1.1', current_database());
END
$$;

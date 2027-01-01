-- 110_routine_starts_at.sql: a timetabled routine can begin on a later day.
-- Its last day is kept in expires_at, as a watch's end already is.
--
-- Runner-managed: idempotent (see lib/migrations.js).

ALTER TABLE automations ADD COLUMN IF NOT EXISTS starts_at timestamptz;

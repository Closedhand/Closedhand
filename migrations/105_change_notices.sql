-- 105_change_notices.sql: the database says at once when a request to the Mac
-- is written or answered.
--
-- The bot asks the Mac for something (its calendar, a reminder, a step of app
-- control) by writing a row to bridge_requests; the dashboard, which holds the
-- Mac's connection, finds the row, asks the Mac and writes the answer back.
-- Both sides found the other's write only by looking again on a timer (the
-- dashboard every 1.5 s, the bot every 3 s), so every request took at least
-- 3 s while the Mac answered in milliseconds: on a Mac with 619 requests the
-- middle one took 3.02 s and none under 3.00 s. App control waited that at
-- every step. Now each write is announced as it happens, naming the table,
-- whether the row is new or changed, and its id, and both sides listen
-- (lib/realtime-driver-poll.js). The timed looks stay for anything missed.
--
-- Runner-managed: idempotent.

CREATE OR REPLACE FUNCTION closedhand_notify_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('closedhand_changes', json_build_object('table', TG_TABLE_NAME, 'op', TG_OP, 'id', NEW.id)::text);
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS bridge_requests_notify ON bridge_requests;

CREATE TRIGGER bridge_requests_notify AFTER INSERT OR UPDATE ON bridge_requests
  FOR EACH ROW EXECUTE FUNCTION closedhand_notify_change();

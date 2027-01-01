-- One address can take in 200 MB a day and, with that, send up to 400 MB, and
-- mail turned away no longer counts against the month's reserve for everyone:
-- large mail sent to a single address could use it all up and pause email for
-- every account. The function is otherwise as migration 034 left it.
DO $$
DECLARE
  def text;
  counted text := 'IF answer OR (direction_text = ''in'' AND owner_key_text <> ''unknown'') THEN';
  daily_limit text := 'ELSIF direction_text = ''out'' AND daily.sent + deliveries > 1000 OR direction_text = ''in'' AND daily.received + deliveries > 2000 THEN';
BEGIN
  def := pg_get_functiondef('reserve_mail_relay_usage(text, uuid, text, integer, bigint)'::regprocedure);
  IF position(counted IN def) = 0 OR position(daily_limit IN def) = 0 THEN
    RAISE EXCEPTION 'reserve_mail_relay_usage no longer holds the lines to change';
  END IF;
  def := replace(def, counted, 'IF answer THEN');
  EXECUTE replace(def, daily_limit, 'ELSIF direction_text = ''out'' AND daily.sent + deliveries > 1000 OR direction_text = ''in'' AND daily.received + deliveries > 2000
    OR daily.bytes + message_bytes * deliveries > (CASE WHEN direction_text = ''in'' THEN 200000000 ELSE 400000000 END) THEN');
END $$;

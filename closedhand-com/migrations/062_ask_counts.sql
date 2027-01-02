-- How many free messages and pictures each internet connection has had today
-- (lib/ask.js countsToday), so a restart of closedhand.com doesn't start the
-- count again. who is a one-way fingerprint, different every day and for each
-- thing counted; no internet address is kept, and a day's rows are deleted
-- once it is over.
CREATE TABLE IF NOT EXISTS site_ask_counts (
  day date NOT NULL,
  who text NOT NULL,
  n integer NOT NULL,
  PRIMARY KEY (day, who)
);

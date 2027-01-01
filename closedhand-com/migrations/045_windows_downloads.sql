-- Downloads of Closedhand for Windows, counted here by day: GitHub's own count
-- of that file takes in every Windows app looking for a newer one of itself.
ALTER TABLE install_fetches ADD COLUMN windows_app INTEGER NOT NULL DEFAULT 0;

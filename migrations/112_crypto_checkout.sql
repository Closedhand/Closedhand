-- A purchase the person pays in crypto from their own wallet: what the
-- checkout asked for and where to say it arrived (lib/crypto-checkout.js).
-- Null for every purchase Closedhand pays with a card.
ALTER TABLE spend_ledger ADD COLUMN IF NOT EXISTS crypto jsonb;

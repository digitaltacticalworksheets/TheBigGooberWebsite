-- Full schema for a fresh database. Existing databases are updated with
-- the files in /migrations (wrangler d1 migrations apply).
--
-- approved: 1 = live, 0 = deleted, 2 = waiting for review (auto-mod unsure).
CREATE TABLE IF NOT EXISTS goobers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN (
    'classic', 'costume', 'chaos', 'funny', 'spooky', 'animal',
    'food', 'sports', 'holiday', 'fancy', 'superhero', 'random'
  )),
  description TEXT NOT NULL,
  image_key TEXT NOT NULL,
  image_type TEXT NOT NULL,
  approved INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_goobers_approved_created
ON goobers (approved, created_at);
CREATE TABLE IF NOT EXISTS goober_creators (
  goober_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS goober_fame (
  goober_id TEXT PRIMARY KEY,
  note TEXT NOT NULL DEFAULT '',
  inducted_by TEXT NOT NULL DEFAULT '',
  inducted_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Card trades between friends (the worker also creates these on first use).
CREATE TABLE IF NOT EXISTS trades (
  id TEXT PRIMARY KEY,
  from_user TEXT NOT NULL,
  from_name TEXT NOT NULL,
  to_user TEXT NOT NULL,
  to_name TEXT NOT NULL,
  give TEXT NOT NULL, -- JSON list of card ids from_user gives
  want TEXT NOT NULL, -- JSON list of card ids from_user gets back
  status TEXT NOT NULL DEFAULT 'open', -- open, accepted, declined, cancelled, failed
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_trades_to ON trades (to_user, status);
CREATE INDEX IF NOT EXISTS idx_trades_from ON trades (from_user, status);
-- Accepting a trade inserts NULL here when a step changed nothing, failing the batch.
CREATE TABLE IF NOT EXISTS trade_guard (ok INTEGER NOT NULL);

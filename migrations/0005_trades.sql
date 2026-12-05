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

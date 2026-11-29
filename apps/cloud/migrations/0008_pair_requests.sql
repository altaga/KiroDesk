-- Board-initiated pairing (USB onboarding). An unpaired board asks for a short code and a
-- poll token; a signed-in owner confirms the code; the board's next poll receives its device
-- token once. Only the SHA-256 of the poll token is stored.
CREATE TABLE IF NOT EXISTS pair_requests (
  code TEXT PRIMARY KEY,
  poll_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  hostname TEXT,
  arch TEXT,
  expires_at TEXT NOT NULL,
  device_id TEXT,
  claimed_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pair_requests_expiry ON pair_requests(expires_at);

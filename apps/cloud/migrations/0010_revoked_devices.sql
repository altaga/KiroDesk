-- Boards an owner removed from KiroDesk, by the SHA-256 of their last device token.
-- When a removed board connects again it presents that token; the relay answers BOARD_REMOVED,
-- and only that answer makes the board sign out of Kiro and return to setup mode. An unknown
-- token (never paired, rotated, or a fault) still gets a plain 401 and never triggers a reset.
CREATE TABLE IF NOT EXISTS revoked_devices (
  token_hash TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT (datetime('now'))
);

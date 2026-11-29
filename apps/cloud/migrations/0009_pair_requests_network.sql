-- Which network an unpaired board announced itself from (SHA-256 of its public IPv4, or of its
-- IPv6 /64), so an owner on the same network can see it in the add-a-board wizard.
ALTER TABLE pair_requests ADD COLUMN net_key TEXT;
CREATE INDEX IF NOT EXISTS idx_pair_requests_net ON pair_requests(net_key);

-- Which board (edge node) a chat's Kiro session lives on, so it can be resumed there.
ALTER TABLE chats ADD COLUMN board_id TEXT;
ALTER TABLE devices ADD COLUMN created_by TEXT;

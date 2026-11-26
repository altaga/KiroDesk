-- Per-chat MCP server selection (names from the vetted catalog), stored as a JSON array.
ALTER TABLE chats ADD COLUMN mcp_servers TEXT;

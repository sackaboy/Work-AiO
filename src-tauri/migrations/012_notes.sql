-- Folders of notes listed in Carson Notes. An id is never used again, so what the
-- window remembers about a removed vault cannot end up with another one.
CREATE TABLE note_vaults (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  path TEXT NOT NULL UNIQUE
);
-- Whether Claude Code and Codex may read and write them. Always one row.
CREATE TABLE note_access (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0
);
INSERT INTO note_access (id) VALUES (1);

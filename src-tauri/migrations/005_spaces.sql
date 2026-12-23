-- Folders listed in Carson CLI: one project, or a folder that holds several.
CREATE TABLE spaces (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('project', 'folder')),
  UNIQUE (path, kind)
);

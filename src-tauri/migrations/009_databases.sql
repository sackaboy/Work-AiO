-- Databases of the DB panel. A group is one database, and its connections are
-- the environments it runs in. A group without a space is shown in all projects,
-- which is also what becomes of the groups of a space that is removed.
CREATE TABLE database_groups (
  id INTEGER PRIMARY KEY,
  space_id INTEGER REFERENCES spaces(id) ON DELETE SET NULL,
  project TEXT NOT NULL,
  name TEXT NOT NULL,
  engine TEXT NOT NULL,
  description TEXT NOT NULL,
  position INTEGER NOT NULL
);
-- An id is never used again: the page keeps the text of a console under it.
CREATE TABLE database_connections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES database_groups(id) ON DELETE CASCADE,
  environment TEXT NOT NULL COLLATE NOCASE,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  username TEXT NOT NULL,
  database TEXT NOT NULL,
  parameters TEXT NOT NULL,
  position INTEGER NOT NULL,
  UNIQUE (group_id, environment)
);
-- Apart from the connections, so that showing them never reads a password.
CREATE TABLE database_passwords (
  connection_id INTEGER PRIMARY KEY REFERENCES database_connections(id) ON DELETE CASCADE,
  password TEXT NOT NULL
);

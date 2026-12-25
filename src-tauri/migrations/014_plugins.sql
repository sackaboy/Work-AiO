-- What the user decided about plugins. One that comes with the app and has no row is on.
CREATE TABLE plugins (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL
);

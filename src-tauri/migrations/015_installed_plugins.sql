-- The git tag of a plugin that was installed. Those that come with the app have none.
ALTER TABLE plugins ADD COLUMN version TEXT;
-- The commit of each version that was ever installed. It stays when the plugin is removed,
-- so that a tag that was moved since is noticed.
CREATE TABLE plugin_versions (
  id TEXT NOT NULL,
  version TEXT NOT NULL,
  commit_hash TEXT NOT NULL,
  PRIMARY KEY (id, version)
);
-- What the panels of a plugin keep.
CREATE TABLE plugin_data (
  id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (id, key)
);

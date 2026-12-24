-- Goes up whenever a connection is changed, so that a tab which was opened before
-- cannot write to another server than the one it names.
ALTER TABLE database_connections ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;

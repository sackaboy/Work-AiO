-- Connections only read unless the user allows changes.
ALTER TABLE database_connections ADD COLUMN read_only INTEGER NOT NULL DEFAULT 1;

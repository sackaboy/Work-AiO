CREATE TABLE IF NOT EXISTS connection_profiles (
  kind TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL,
  username TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_checkpoints (
  account TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  source TEXT NOT NULL,
  checkpoint TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (account, endpoint, source)
);

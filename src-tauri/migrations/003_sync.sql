BEGIN;

ALTER TABLE activity_log ADD COLUMN scope TEXT NOT NULL DEFAULT '';
ALTER TABLE activity_log ADD COLUMN kind TEXT NOT NULL DEFAULT '';
ALTER TABLE activity_log ADD COLUMN occurred_at TEXT NOT NULL DEFAULT '';
ALTER TABLE activity_log ADD COLUMN is_read INTEGER NOT NULL DEFAULT 0;

-- Notifications waiting to be delivered. Written in the same transaction as the
-- activity rows so a crash can never lose or invent a notification.
CREATE TABLE notification_outbox (
  id INTEGER PRIMARY KEY,
  event_kind TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at TEXT
);

-- Last seen state of a source (assigned keys, delegated ticket statuses).
CREATE TABLE source_snapshot (
  scope_key TEXT NOT NULL,
  item TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (scope_key, item)
);

COMMIT;

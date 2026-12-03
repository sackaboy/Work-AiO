-- Which ticket or page a notification is about, so a click can open it.
ALTER TABLE notification_outbox ADD COLUMN source_id TEXT NOT NULL DEFAULT '';

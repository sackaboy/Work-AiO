-- Requests of CarsonCurl that were sent, as they were then.
-- An id is never used again: a tab can still be open for a request that is gone.
CREATE TABLE curl_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  method TEXT NOT NULL,
  url TEXT NOT NULL,
  status INTEGER,
  sent_at TEXT NOT NULL,
  request TEXT NOT NULL
);

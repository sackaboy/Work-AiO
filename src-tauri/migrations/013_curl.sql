-- Requests of CarsonCurl that the user keeps, in folders that can be nested.
-- They belong to no project, so removing one from the list loses nothing.
CREATE TABLE curl_folders (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES curl_folders(id)
);
-- An id is never used again: a tab can still be open for a request that is gone.
CREATE TABLE curl_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder_id INTEGER REFERENCES curl_folders(id),
  name TEXT NOT NULL,
  request TEXT NOT NULL
);

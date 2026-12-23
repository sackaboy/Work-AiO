-- Tokens of the connections. Apart from connection_profiles, so that reading
-- the connections to show them never reads a token.
CREATE TABLE connection_tokens (
  kind TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  token TEXT NOT NULL
);

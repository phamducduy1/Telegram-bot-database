-- Links that let someone without an account open one file or one text.
-- The link's secret never reaches the server: the browser derives a token from
-- it, and only that token's SHA-256 is stored here, as the ID.
CREATE TABLE shares (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  file_id    TEXT REFERENCES files(id), -- NULL for a text
  sealed     TEXT NOT NULL,             -- file key or text, readable with the link
  owner_info TEXT NOT NULL,             -- link and label, readable by the owner
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX shares_user ON shares(user_id, created_at);
CREATE INDEX shares_file ON shares(file_id);
CREATE INDEX shares_expiry ON shares(expires_at);

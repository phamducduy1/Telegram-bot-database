-- Tokens and login values are stored only as SHA-256 hashes.
-- *_wrapped, *_recovery and meta columns are ciphertext made in the browser.

CREATE TABLE users (
  id              TEXT PRIMARY KEY,
  username        TEXT NOT NULL UNIQUE,
  salt            TEXT NOT NULL,
  iterations      INTEGER NOT NULL,
  auth_hash       TEXT NOT NULL,
  master_wrapped  TEXT NOT NULL,
  recovery_hash   TEXT NOT NULL,
  master_recovery TEXT NOT NULL,
  created_at      INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE login_attempts (
  key        TEXT PRIMARY KEY,
  failures   INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE files (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  status      TEXT NOT NULL CHECK (status IN ('uploading', 'ready')),
  key_wrapped TEXT NOT NULL,
  meta        TEXT NOT NULL,
  size        INTEGER NOT NULL DEFAULT 0,
  chunk_size  INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX files_user ON files(user_id, created_at);
CREATE INDEX files_status ON files(status, updated_at);

-- backend + ref say where a chunk lives, so other platforms can be added
-- without touching existing files. ref is JSON owned by the backend.
CREATE TABLE chunks (
  file_id TEXT NOT NULL REFERENCES files(id),
  idx     INTEGER NOT NULL,
  backend TEXT NOT NULL,
  ref     TEXT NOT NULL,
  size    INTEGER NOT NULL,
  PRIMARY KEY (file_id, idx)
) WITHOUT ROWID;

-- Remote objects waiting to be deleted by the scheduled job.
CREATE TABLE deletions (
  id       INTEGER PRIMARY KEY,
  backend  TEXT NOT NULL,
  ref      TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE backups (
  id         INTEGER PRIMARY KEY,
  backend    TEXT NOT NULL,
  ref        TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

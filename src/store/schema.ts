export const SCHEMA_VERSION = 7

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_meta (
  version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id            TEXT PRIMARY KEY,
  type          TEXT NOT NULL,
  display_name  TEXT,
  avatar_path   TEXT,
  last_activity INTEGER NOT NULL DEFAULT 0,
  last_read_at  INTEGER NOT NULL DEFAULT 0,
  expire_timer_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS contact_aliases (
  number TEXT PRIMARY KEY,
  uuid   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contact_aliases_uuid ON contact_aliases(uuid);

-- Avatar metadata is separate from message attachments. Paths are content-hash
-- filenames inside the dedicated avatar directory; null path means no avatar.
CREATE TABLE IF NOT EXISTS avatar_cache (
  kind            TEXT NOT NULL CHECK(kind IN ('contact', 'group')),
  entity_id       TEXT NOT NULL,
  path            TEXT,
  content_type    TEXT,
  checked_at      INTEGER NOT NULL,
  next_refresh_at INTEGER NOT NULL,
  PRIMARY KEY(kind, entity_id)
);
CREATE INDEX IF NOT EXISTS idx_avatar_cache_path ON avatar_cache(path);

CREATE TABLE IF NOT EXISTS messages (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id  TEXT NOT NULL,
  author_id        TEXT NOT NULL,
  author_number    TEXT,
  timestamp        INTEGER NOT NULL,
  received_at      INTEGER NOT NULL,
  direction        TEXT NOT NULL,
  body             TEXT,
  quote_author_id  TEXT,
  quote_timestamp  INTEGER,
  edited_timestamp INTEGER,
  deleted          INTEGER NOT NULL DEFAULT 0,
  expires_at       INTEGER,
  UNIQUE(author_id, timestamp, conversation_id)
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, timestamp);

CREATE TABLE IF NOT EXISTS reactions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  target_author_id TEXT NOT NULL,
  target_timestamp INTEGER NOT NULL,
  reactor_id       TEXT NOT NULL,
  emoji            TEXT NOT NULL,
  timestamp        INTEGER NOT NULL,
  UNIQUE(target_author_id, target_timestamp, reactor_id)
);

CREATE TABLE IF NOT EXISTS receipts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  target_author_id TEXT NOT NULL,
  target_timestamp INTEGER NOT NULL,
  recipient_id     TEXT NOT NULL,
  type             TEXT NOT NULL,
  timestamp        INTEGER NOT NULL,
  UNIQUE(target_author_id, target_timestamp, recipient_id, type)
);

CREATE TABLE IF NOT EXISTS attachments (
  id                TEXT PRIMARY KEY,
  message_author_id TEXT NOT NULL,
  message_timestamp INTEGER NOT NULL,
  content_type      TEXT,
  filename          TEXT,
  size              INTEGER,
  signal_id         TEXT,
  stored_path       TEXT
);
CREATE INDEX IF NOT EXISTS idx_attachments_message
  ON attachments(message_author_id, message_timestamp);

CREATE TABLE IF NOT EXISTS auth_config (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  level      TEXT NOT NULL DEFAULT 'full'
);

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id         TEXT PRIMARY KEY,
  public_key BLOB NOT NULL,
  counter    INTEGER NOT NULL,
  transports TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS webauthn_challenge (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  challenge  TEXT,
  created_at INTEGER
);
`

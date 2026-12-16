import Database from 'better-sqlite3-multiple-ciphers'
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema'
import { MessageRepo } from './messages'
import { ConversationRepo } from './conversations'
import { AvatarRepo } from './avatars'
import { ReactionRepo } from './reactions'
import { ReceiptRepo } from './receipts'
import { AttachmentRepo } from './attachments'
import { AuthConfigRepo } from './authConfig'
import { SessionRepo } from './sessions'
import { WebAuthnRepo } from './webauthnStore'

export interface Store {
  db: Database.Database
  messages: MessageRepo
  conversations: ConversationRepo
  avatars: AvatarRepo
  reactions: ReactionRepo
  receipts: ReceiptRepo
  attachments: AttachmentRepo
  authConfig: AuthConfigRepo
  sessions: SessionRepo
  webauthn: WebAuthnRepo
  close(): void
}

export function openStore(path: string, key: string): Store {
  const db = new Database(path)
  // Key MUST be set before any other statement.
  db.pragma(`key = '${key.replace(/'/g, "''")}'`)
  db.pragma('journal_mode = WAL')
  // Unicode-aware lower-casing for search; SQLite's own LIKE and lower() fold
  // ASCII only, so "École" would never match "école".
  db.function('fold', { deterministic: true }, (s: unknown) => (typeof s === 'string' ? s.toLowerCase() : null))
  db.exec(SCHEMA_SQL)

  const existing = db.prepare('SELECT version FROM schema_meta').get() as
    | { version: number }
    | undefined
  if (!existing) {
    db.prepare('INSERT INTO schema_meta (version) VALUES (?)').run(SCHEMA_VERSION)
  }

  // Migration to v6: widen the messages uniqueness key from
  // (author_id, timestamp) to (author_id, timestamp, conversation_id).
  // SQLite can't alter a table constraint in place, so rebuild the table.
  if (existing && existing.version < 6) {
    const messagesSql = (
      (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='messages'").get() as
        | { sql: string }
        | undefined
      )?.sql ?? ''
    ).replace(/\s+/g, '')
    const alreadyWidened = messagesSql.includes('UNIQUE(author_id,timestamp,conversation_id)')
    if (!alreadyWidened) {
      db.exec(`
        BEGIN;
        CREATE TABLE messages_v6 (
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
          UNIQUE(author_id, timestamp, conversation_id)
        );
        INSERT INTO messages_v6
          (id, conversation_id, author_id, author_number, timestamp, received_at,
           direction, body, quote_author_id, quote_timestamp, edited_timestamp, deleted)
          SELECT id, conversation_id, author_id, author_number, timestamp, received_at,
                 direction, body, quote_author_id, quote_timestamp, edited_timestamp, deleted
          FROM messages;
        DROP TABLE messages;
        ALTER TABLE messages_v6 RENAME TO messages;
        CREATE INDEX IF NOT EXISTS idx_messages_conversation
          ON messages(conversation_id, timestamp);
        COMMIT;
      `)
    }
  }

  // Additive column migrations. SQLite has no ADD COLUMN IF NOT EXISTS, so
  // guard with PRAGMA table_info. Each migration is safe to run repeatedly.
  const columns = (db.prepare('PRAGMA table_info(conversations)').all() as { name: string }[])
    .map((c) => c.name)
  if (!columns.includes('last_read_at')) {
    db.exec('ALTER TABLE conversations ADD COLUMN last_read_at INTEGER NOT NULL DEFAULT 0')
  }
  if (!columns.includes('expire_timer_ms')) {
    db.exec('ALTER TABLE conversations ADD COLUMN expire_timer_ms INTEGER NOT NULL DEFAULT 0')
  }
  const messageColumns = (db.prepare('PRAGMA table_info(messages)').all() as { name: string }[])
    .map((c) => c.name)
  if (!messageColumns.includes('expires_at')) db.exec('ALTER TABLE messages ADD COLUMN expires_at INTEGER')
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL')

  // SCHEMA_SQL creates avatar_cache for both new and existing databases. Bump
  // schema_meta after all additive/rebuild migrations have completed.
  if (existing && existing.version < SCHEMA_VERSION) {
    db.prepare('UPDATE schema_meta SET version = ?').run(SCHEMA_VERSION)
  }

  const messages = new MessageRepo(db)
  const conversations = new ConversationRepo(db)
  const avatars = new AvatarRepo(db)
  const reactions = new ReactionRepo(db)
  const receipts = new ReceiptRepo(db)
  const attachments = new AttachmentRepo(db)
  const authConfig = new AuthConfigRepo(db)
  const sessions = new SessionRepo(db)
  const webauthn = new WebAuthnRepo(db)

  return {
    db, messages, conversations, avatars, reactions, receipts, attachments,
    authConfig, sessions, webauthn,
    close: () => db.close(),
  }
}

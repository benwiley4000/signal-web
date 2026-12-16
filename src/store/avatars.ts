import type Database from 'better-sqlite3-multiple-ciphers'

export type AvatarKind = 'contact' | 'group'

export interface CachedAvatar {
  kind: AvatarKind
  entityId: string
  path: string | null
  contentType: string | null
  checkedAt: number
  nextRefreshAt: number
}

interface AvatarRow {
  kind: AvatarKind
  entity_id: string
  path: string | null
  content_type: string | null
  checked_at: number
  next_refresh_at: number
}

/** SQLite metadata for locally cached Signal contact and group avatars. */
export class AvatarRepo {
  constructor(private readonly db: Database.Database) {}

  get(kind: AvatarKind, entityId: string): CachedAvatar | null {
    const row = this.db
      .prepare('SELECT * FROM avatar_cache WHERE kind = ? AND entity_id = ?')
      .get(kind, entityId) as AvatarRow | undefined
    return row ? this.fromRow(row) : null
  }

  getPath(kind: AvatarKind, entityId: string): string | null {
    return this.get(kind, entityId)?.path ?? null
  }

  save(input: {
    kind: AvatarKind
    entityId: string
    path: string | null
    contentType: string | null
    checkedAt: number
    nextRefreshAt: number
  }): void {
    this.db.prepare(`
      INSERT INTO avatar_cache (kind, entity_id, path, content_type, checked_at, next_refresh_at)
      VALUES (@kind, @entityId, @path, @contentType, @checkedAt, @nextRefreshAt)
      ON CONFLICT(kind, entity_id) DO UPDATE SET
        path = excluded.path,
        content_type = excluded.content_type,
        checked_at = excluded.checked_at,
        next_refresh_at = excluded.next_refresh_at
    `).run(input)
  }

  /** Keep any previously cached image when upstream is temporarily unavailable. */
  retryLater(kind: AvatarKind, entityId: string, now: number, nextRefreshAt: number): void {
    this.db.prepare(`
      INSERT INTO avatar_cache (kind, entity_id, path, content_type, checked_at, next_refresh_at)
      VALUES (?, ?, NULL, NULL, ?, ?)
      ON CONFLICT(kind, entity_id) DO UPDATE SET
        next_refresh_at = excluded.next_refresh_at
    `).run(kind, entityId, now, nextRefreshAt)
  }

  findByPath(path: string): CachedAvatar | null {
    const row = this.db
      .prepare('SELECT * FROM avatar_cache WHERE path = ? LIMIT 1')
      .get(path) as AvatarRow | undefined
    return row ? this.fromRow(row) : null
  }

  isPathUsed(path: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM avatar_cache WHERE path = ? LIMIT 1').get(path))
  }

  private fromRow(row: AvatarRow): CachedAvatar {
    return {
      kind: row.kind,
      entityId: row.entity_id,
      path: row.path,
      contentType: row.content_type,
      checkedAt: row.checked_at,
      nextRefreshAt: row.next_refresh_at,
    }
  }
}

import { createHash } from 'node:crypto'
import type { AttachmentBlobStore } from '../store/attachmentsBlob'
import type { Store } from '../store/store'
import { normalizeGroupId } from '../store/groupId'

interface ContactLike {
  number?: string
  uuid?: string
  name?: string
  /** What signal-cli-rest-api actually sends for the contact's own profile name. */
  profile_name?: string
  profileName?: string
  message_expiration?: string
}
interface GroupLike { id: string; name?: string }
interface AvatarImage { contentType: string; bytes: Buffer }

/**
 * signal-cli-rest-api's contact `message_expiration` as ms; null when absent
 * or unreadable.
 */
export function parseExpiration(raw: string | undefined): number | null {
  if (raw == null) return null
  const s = raw.trim().toLowerCase()
  if (s === '') return null
  if (s === 'disabled' || s === 'off') return 0
  const m = /^(\d+)\s*s?$/.exec(s)
  return m ? Number(m[1]) * 1000 : null
}

export interface ProfileDeps {
  store: Store
  client: {
    listContacts: () => Promise<ContactLike[]>
    listGroups: () => Promise<GroupLike[]>
    getContactAvatar?: (uuid: string) => Promise<AvatarImage | null>
    getGroupAvatar?: (groupId: string) => Promise<AvatarImage | null>
  }
  avatarBlobs: AttachmentBlobStore
}

const AVATAR_REFRESH_MS = 24 * 60 * 60 * 1000
const AVATAR_RETRY_MS = 5 * 60 * 1000
const MAX_AVATAR_BYTES = 5 * 1024 * 1024

type ImageFormat = { contentType: string; extension: 'jpg' | 'png' | 'webp' | 'gif' }

/** Inspect the bytes rather than trusting a possibly generic upstream MIME header. */
function detectImageFormat(bytes: Buffer, declared: string): ImageFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { contentType: 'image/jpeg', extension: 'jpg' }
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { contentType: 'image/png', extension: 'png' }
  }
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return { contentType: 'image/webp', extension: 'webp' }
  }
  if (bytes.length >= 6 && (bytes.toString('ascii', 0, 6) === 'GIF87a' || bytes.toString('ascii', 0, 6) === 'GIF89a')) {
    return { contentType: 'image/gif', extension: 'gif' }
  }

  // Some REST API versions return application/octet-stream. Only accept an
  // allow-listed image MIME when the response has no recognizable signature.
  const mime = declared.split(';', 1)[0].trim().toLowerCase()
  if (mime === 'image/jpeg' || mime === 'image/jpg') return { contentType: 'image/jpeg', extension: 'jpg' }
  if (mime === 'image/png') return { contentType: 'image/png', extension: 'png' }
  if (mime === 'image/webp') return { contentType: 'image/webp', extension: 'webp' }
  if (mime === 'image/gif') return { contentType: 'image/gif', extension: 'gif' }
  return null
}

export class ProfileService {
  constructor(private readonly deps: ProfileDeps) {}

  async refresh(): Promise<{ named: number }> {
    let named = 0
    const warn = (what: string) => (err: unknown): never[] => {
      console.warn(`[profile] ${what} refresh failed: ${err instanceof Error ? err.message : String(err)}`)
      return []
    }
    const [contacts, groups] = await Promise.all([
      this.deps.client.listContacts().catch(warn('contact')) as Promise<ContactLike[]>,
      this.deps.client.listGroups().catch(warn('group')) as Promise<GroupLike[]>,
    ])

    for (const c of contacts) {
      const name = c.name || c.profile_name || c.profileName
      const id = c.uuid || c.number
      if (c.uuid && c.number) this.deps.store.conversations.linkAlias(c.number, c.uuid)
      if (name && id) {
        this.deps.store.conversations.ensure({ id, type: 'dm', displayName: name })
        named++
      }
      const timerMs = parseExpiration(c.message_expiration)
      if (id && timerMs !== null) this.deps.store.conversations.setExpireTimer(id, timerMs)
    }

    const avatarJobs: Array<() => Promise<void>> = []
    if (this.deps.client.getContactAvatar) {
      for (const c of contacts) {
        if (!c.uuid) continue // the REST avatar endpoint identifies contacts by UUID
        const uuid = c.uuid
        avatarJobs.push(() => this.refreshAvatar('contact', uuid, () => this.deps.client.getContactAvatar!(uuid)))
      }
    }

    for (const g of groups) {
      const id = normalizeGroupId(g.id)
      if (!id) continue
      if (g.name) {
        this.deps.store.conversations.ensure({ id, type: 'group', displayName: g.name })
        named++
      }
      if (this.deps.client.getGroupAvatar) {
        avatarJobs.push(() => this.refreshAvatar('group', id, () => this.deps.client.getGroupAvatar!(id)))
      }
    }

    // Keep upstream requests bounded: contact lists can be large, and refresh()
    // also runs periodically while the Signal connection is alive.
    for (let i = 0; i < avatarJobs.length; i += 4) {
      await Promise.all(avatarJobs.slice(i, i + 4).map((job) => job()))
    }

    return { named }
  }

  private async refreshAvatar(
    kind: 'contact' | 'group',
    entityId: string,
    fetch: () => Promise<AvatarImage | null>,
  ): Promise<void> {
    const now = Date.now()
    const previous = this.deps.store.avatars.get(kind, entityId)
    if (previous && previous.nextRefreshAt > now) return

    try {
      const image = await fetch()
      if (!image || image.bytes.length === 0) {
        this.deps.store.avatars.save({
          kind, entityId, path: null, contentType: null,
          checkedAt: now, nextRefreshAt: now + AVATAR_REFRESH_MS,
        })
        await this.removeIfUnused(previous?.path ?? null)
        return
      }
      if (image.bytes.length > MAX_AVATAR_BYTES) throw new Error(`avatar too large (${image.bytes.length} bytes)`)

      const format = detectImageFormat(image.bytes, image.contentType)
      if (!format) throw new Error(`unsupported avatar content type: ${image.contentType || 'unknown'}`)

      // Content-addressed names make browser caching safe: an updated image gets
      // a new URL, while identical images can be shared by multiple contacts.
      // Use the existing authenticated-encryption blob store for images at rest.
      const filename = `${createHash('sha256').update(image.bytes).digest('hex')}.${format.extension}`
      await this.deps.avatarBlobs.put(filename, image.bytes)
      this.deps.store.avatars.save({
        kind, entityId, path: filename, contentType: format.contentType,
        checkedAt: now, nextRefreshAt: now + AVATAR_REFRESH_MS,
      })
      if (previous?.path && previous.path !== filename) await this.removeIfUnused(previous.path)
    } catch (err) {
      this.deps.store.avatars.retryLater(kind, entityId, now, now + AVATAR_RETRY_MS)
      console.warn(`[avatar] ${kind} ${entityId} refresh failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private async removeIfUnused(path: string | null): Promise<void> {
    if (!path || this.deps.store.avatars.isPathUsed(path)) return
    await this.deps.avatarBlobs.delete(path)
  }
}

import type { FastifyInstance } from 'fastify'
import type { Store } from '../store/store'
import type { AttachmentBlobStore } from '../store/attachmentsBlob'

export interface AvatarRouteDeps {
  store: Store
  blobs: AttachmentBlobStore
}

// Filenames are content-addressed SHA-256 hashes with an allow-listed extension.
const AVATAR_FILENAME = /^[a-f0-9]{64}\.(?:jpg|png|webp|gif)$/

/** Serve an encrypted cached avatar only when its filename is registered in SQLite. */
export function registerAvatarRoute(app: FastifyInstance, deps: AvatarRouteDeps): void {
  app.get<{ Params: { filename: string } }>(
    '/api/avatars/:filename',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const filename = req.params.filename
      if (!AVATAR_FILENAME.test(filename)) return reply.code(404).send({ error: 'not_found' })

      const row = deps.store.avatars.findByPath(filename)
      if (!row?.contentType) return reply.code(404).send({ error: 'not_found' })

      const bytes = await deps.blobs.get(filename)
      if (!bytes) return reply.code(404).send({ error: 'not_found' })

      return reply
        .header('content-type', row.contentType)
        .header('content-length', bytes.length)
        .header('content-disposition', 'inline')
        .header('cache-control', 'private, max-age=86400, immutable')
        .header('x-content-type-options', 'nosniff')
        .header('cross-origin-resource-policy', 'same-origin')
        .send(bytes)
    },
  )
}

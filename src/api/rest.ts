import type { FastifyInstance } from 'fastify'
import type { Store } from '../store/store'
import type { AttachmentBlobStore } from '../store/attachmentsBlob'
import { normalizeGroupId } from '../store/groupId'

interface SendCapableClient {
  sendMessage(input: { recipients?: string[]; groupId?: string; message?: string; base64Attachments?: string[]; quoteTimestamp?: number; quoteAuthor?: string }): Promise<{ timestamp: number }>
  sendReaction(input: { recipient?: string; groupId?: string; reaction: string; targetAuthor: string; targetTimestamp: number; remove?: boolean }): Promise<void>
  sendTyping(input: { recipient?: string; groupId?: string; stop?: boolean }): Promise<void>
  sendReceipt(input: { recipient: string; targetTimestamp: number; type: 'read' | 'viewed' }): Promise<void>
  editMessage(input: { recipient?: string; groupId?: string; targetTimestamp: number; message: string }): Promise<void>
  resolveUuid?(number: string): Promise<string | null>
  getGroup?(groupId: string): Promise<{ name: string; description: string; members: string[]; admins: string[] }>
  updateGroup?(groupId: string, input: { name?: string; description?: string }): Promise<void>
}

export interface RestDeps {
  store: Store
  client: SendCapableClient
  selfId: string
  blobs: AttachmentBlobStore
}

function avatarUrl(store: Store, kind: 'contact' | 'group', id: string): string | null {
  const path = store.avatars.getPath(kind, id)
  return path ? `/api/avatars/${encodeURIComponent(path)}` : null
}

function conversationAvatarUrl(store: Store, id: string, type: 'dm' | 'group'): string | null {
  const canonicalId = type === 'group' ? normalizeGroupId(id) : store.conversations.resolveAlias(id)
  return avatarUrl(store, type === 'group' ? 'group' : 'contact', canonicalId)
}

/**
 * Parse a client-supplied attachment into its MIME type, raw base64 (for
 * signal-cli, which wants un-prefixed base64), and decoded bytes (for local
 * blob storage so the sender can render what they just sent). Accepts either a
 * `data:` URL (preferred — carries the content type) or bare base64.
 */
function parseAttachment(input: string): { contentType: string | null; base64: string; bytes: Buffer } {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(input)
  if (m) return { contentType: m[1] ?? null, base64: m[3], bytes: Buffer.from(m[3], 'base64') }
  return { contentType: null, base64: input, bytes: Buffer.from(input, 'base64') }
}

export const UPLOAD_BODY_LIMIT = 25 * 1024 * 1024

export function registerRestApi(app: FastifyInstance, deps: RestDeps): void {
  const { store, client, selfId, blobs } = deps
  const auth = { preHandler: app.requireAuth }
  const upload = { onRequest: app.requireAuth, bodyLimit: UPLOAD_BODY_LIMIT }

  app.get('/api/conversations', auth, async () => store.conversations.list().map((conv) => ({
    ...conv,
    avatarPath: conversationAvatarUrl(store, conv.id, conv.type),
  })))

  app.get<{ Querystring: { q?: string; limit?: string } }>('/api/search', auth, async (req) => {
    const q = (req.query.q ?? '').trim()
    if (q.length < 2) return { results: [] }
    const rawLimit = req.query.limit ? Number(req.query.limit) : 50
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(rawLimit, 100)) : 50
    return { results: store.messages.search(q.slice(0, 200), limit) }
  })

  app.get<{ Params: { id: string }; Querystring: { limit?: string; before?: string } }>(
    '/api/conversations/:id/messages', auth, async (req) => {
      const rawLimit = Number(req.query.limit ?? 50)
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(rawLimit, 500)) : 50
      const beforeNum = Number(req.query.before ?? Number.NaN)
      const before = Number.isFinite(beforeNum) ? beforeNum : undefined
      const avatarUrls = new Map<string, string | null>()
      const messages = store.messages.listByConversation(req.params.id, limit, before).map((m) => {
        const canonicalAuthor = store.conversations.resolveAlias(m.authorId)
        if (!avatarUrls.has(canonicalAuthor)) {
          avatarUrls.set(canonicalAuthor, avatarUrl(store, 'contact', canonicalAuthor))
        }
        return {
          ...m,
          authorAvatarPath: avatarUrls.get(canonicalAuthor) ?? null,
          reactions: store.reactions.listForMessage(m.authorId, m.timestamp),
          receipts: store.receipts.listForMessage(m.authorId, m.timestamp),
          attachments: store.attachments.listForMessage(m.authorId, m.timestamp),
        }
      })
      return { messages }
    },
  )

  app.delete<{ Params: { id: string } }>(
    '/api/conversations/:id', auth, async (req, reply) => {
      const id = store.conversations.resolveAlias(req.params.id)
      const attachmentIds = store.conversations.remove(id)
      await Promise.all(attachmentIds.map((aid) => blobs.delete(aid)))
      return reply.send({ ok: true })
    },
  )

  app.get<{ Params: { id: string } }>(
    '/api/conversations/:id/info', auth, async (req, reply) => {
      const id = store.conversations.resolveAlias(req.params.id)
      const conv = store.conversations.list().find((c) => c.id === id)
      if (!conv) return reply.code(404).send({ error: 'not_found' })
      const convAvatar = conversationAvatarUrl(store, id, conv.type)
      if (conv.type === 'group' && client.getGroup) {
        try {
          const g = await client.getGroup(id)
          const admins = new Set(g.admins)
          const members = g.members.map((number) => {
            const contactId = store.conversations.resolveAlias(number)
            return {
              number,
              displayName: store.conversations.displayNameFor(number),
              avatarPath: avatarUrl(store, 'contact', contactId),
              isAdmin: admins.has(number),
            }
          })
          return reply.send({
            type: 'group', displayName: conv.displayName, avatarPath: convAvatar,
            name: g.name, description: g.description, members,
          })
        } catch {
          // signal-cli lookup failed — fall back to local info only.
        }
      }
      return reply.send({ type: conv.type, displayName: conv.displayName, avatarPath: convAvatar })
    },
  )

  app.post<{ Params: { id: string }; Body: { name: string } }>(
    '/api/conversations/:id/rename', auth, async (req, reply) => {
      const name = req.body.name?.trim()
      if (!name) return reply.code(400).send({ error: 'invalid_name' })
      const id = store.conversations.resolveAlias(req.params.id)
      const conv = store.conversations.list().find((c) => c.id === id)
      if (!conv) return reply.code(404).send({ error: 'not_found' })
      if (conv.type === 'group') {
        if (!client.updateGroup) return reply.code(501).send({ error: 'not_supported' })
        try { await client.updateGroup(id, { name }) } catch {
          return reply.code(502).send({ error: 'rename_failed' })
        }
      }
      store.conversations.rename(id, name)
      return reply.send({ ok: true })
    },
  )

  app.post<{ Params: { id: string } }>(
    '/api/conversations/:id/mark-read', auth, async (req, reply) => {
      const id = store.conversations.resolveAlias(req.params.id)
      store.conversations.markRead(id, Date.now())
      return reply.send({ ok: true })
    },
  )

  app.post<{ Body: { conversationId: string; type: 'dm' | 'group'; message?: string; base64Attachments?: string[]; quoteTimestamp?: number; quoteAuthor?: string } }>(
    '/api/send', upload, async (req, reply) => {
      const { type, message, base64Attachments, quoteTimestamp, quoteAuthor } = req.body
      const conversationId = type === 'group'
        ? normalizeGroupId(req.body.conversationId)
        : store.conversations.resolveAlias(req.body.conversationId)
      const parsed = (base64Attachments ?? []).map(parseAttachment)
      const sent = await client.sendMessage(
        type === 'group'
          ? { groupId: conversationId, message, base64Attachments: parsed.map((p) => p.base64), quoteTimestamp, quoteAuthor }
          : { recipients: [conversationId], message, base64Attachments: parsed.map((p) => p.base64), quoteTimestamp, quoteAuthor },
      )
      const ts = sent.timestamp || Date.now()
      store.conversations.ensure({ id: conversationId, type })
      const timerMs = store.conversations.getExpireTimer(conversationId)
      store.messages.upsert({
        conversationId, authorId: selfId, timestamp: ts, direction: 'out',
        body: message ?? null, quoteAuthorId: quoteAuthor ?? null, quoteTimestamp: quoteTimestamp ?? null,
        receivedAt: Date.now(), expiresAt: timerMs > 0 ? ts + timerMs : null,
      })
      for (let i = 0; i < parsed.length; i++) {
        const id = `${selfId}:${ts}:${i}`
        const p = parsed[i]
        store.attachments.add({
          id, messageAuthorId: selfId, messageTimestamp: ts,
          contentType: p.contentType, size: p.bytes.length, signalId: null,
        })
        await blobs.put(id, p.bytes)
      }
      store.conversations.touch(conversationId, ts)
      return reply.send({ ok: true, timestamp: ts })
    },
  )

  app.post<{ Body: { conversationId: string; type?: 'dm' | 'group'; targetTimestamp: number; message: string } }>(
    '/api/edit', auth, async (req, reply) => {
      const { type, targetTimestamp, message } = req.body
      const conversationId = type === 'group'
        ? normalizeGroupId(req.body.conversationId)
        : store.conversations.resolveAlias(req.body.conversationId)
      await client.editMessage(
        type === 'group'
          ? { groupId: conversationId, targetTimestamp, message }
          : { recipient: conversationId, targetTimestamp, message },
      )
      store.messages.applyEdit(selfId, targetTimestamp, message, Date.now())
      return reply.send({ ok: true })
    },
  )

  app.post<{ Body: { recipient: string; displayName?: string; message?: string; base64Attachments?: string[] } }>(
    '/api/start', upload, async (req, reply) => {
      const { recipient: rawRecipient, displayName, message, base64Attachments } = req.body
      const inputRecipient = rawRecipient.trim()
      const isPhoneNumber = /^\+[1-9]\d{6,14}$/.test(inputRecipient)
      const isAciUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(inputRecipient)
      if (!isPhoneNumber && !isAciUuid) {
        return reply.code(400).send({ error: 'invalid_recipient', detail: 'E.164 phone number or Signal ACI UUID required' })
      }
      // Normalize UUID casing so it matches the canonical sourceUuid used by inbound messages.
      const recipient = isAciUuid ? inputRecipient.toLowerCase() : inputRecipient
      const parsed = (base64Attachments ?? []).map(parseAttachment)
      const hasText = typeof message === 'string' && message.trim().length > 0
      if (!hasText && parsed.length === 0) {
        return reply.code(400).send({ error: 'empty_message', detail: 'A first message or attachment is required' })
      }
      const sent = await client.sendMessage({ recipients: [recipient], message, base64Attachments: parsed.map((p) => p.base64) })
      const ts = sent.timestamp || Date.now()
      // A supplied UUID is already the canonical recipient; only phone numbers need resolving.
      const uuid = isPhoneNumber ? (await client.resolveUuid?.(recipient) ?? null) : null
      const resolved = uuid && uuid.length > 0 ? uuid : null
      if (resolved) store.conversations.linkAlias(recipient, resolved)
      const conversationId = isPhoneNumber
        ? store.conversations.resolveAlias(resolved ?? recipient)
        : recipient
      if (!conversationId) return reply.code(500).send({ error: 'no_conversation_id' })
      if (conversationId !== recipient) store.conversations.mergeInto(conversationId, recipient)
      store.conversations.ensure({ id: conversationId, type: 'dm', displayName: displayName ?? undefined })
      const timerMs = store.conversations.getExpireTimer(conversationId)
      store.messages.upsert({
        conversationId, authorId: selfId, timestamp: ts, direction: 'out',
        body: message ?? null, receivedAt: Date.now(), expiresAt: timerMs > 0 ? ts + timerMs : null,
      })
      for (let i = 0; i < parsed.length; i++) {
        const id = `${selfId}:${ts}:${i}`
        const p = parsed[i]
        store.attachments.add({
          id, messageAuthorId: selfId, messageTimestamp: ts,
          contentType: p.contentType, size: p.bytes.length, signalId: null,
        })
        await blobs.put(id, p.bytes)
      }
      store.conversations.touch(conversationId, ts)
      return reply.send({ ok: true, conversationId, timestamp: ts })
    },
  )

  app.post<{ Body: { conversationId?: string; type?: 'dm' | 'group'; targetAuthorId: string; targetTimestamp: number; emoji: string; remove?: boolean } }>(
    '/api/react', auth, async (req, reply) => {
      const b = req.body
      await client.sendReaction({
        recipient: b.type === 'group' ? undefined : b.conversationId,
        groupId: b.type === 'group' ? b.conversationId : undefined,
        reaction: b.emoji, targetAuthor: b.targetAuthorId, targetTimestamp: b.targetTimestamp, remove: b.remove,
      })
      if (b.remove) store.reactions.remove(b.targetAuthorId, b.targetTimestamp, selfId)
      else store.reactions.apply({ targetAuthorId: b.targetAuthorId, targetTimestamp: b.targetTimestamp, reactorId: selfId, emoji: b.emoji, timestamp: Date.now() })
      return reply.send({ ok: true })
    },
  )

  app.post<{ Body: { conversationId: string; type?: 'dm' | 'group'; stop?: boolean } }>(
    '/api/typing', auth, async (req, reply) => {
      await client.sendTyping({
        recipient: req.body.type === 'group' ? undefined : req.body.conversationId,
        groupId: req.body.type === 'group' ? req.body.conversationId : undefined,
        stop: req.body.stop,
      })
      return reply.send({ ok: true })
    },
  )

  app.post<{ Body: { recipient: string; targetTimestamp: number } }>(
    '/api/read', auth, async (req, reply) => {
      await client.sendReceipt({ recipient: req.body.recipient, targetTimestamp: req.body.targetTimestamp, type: 'read' })
      return reply.send({ ok: true })
    },
  )
}

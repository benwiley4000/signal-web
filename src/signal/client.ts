import { toSendGroupId } from '../store/groupId'

export interface SignalClientOptions { apiUrl: string; number: string; fetchImpl?: typeof fetch }
export interface SendInput {
  recipients?: string[]; groupId?: string; message?: string; base64Attachments?: string[]
  quoteTimestamp?: number; quoteAuthor?: string
}
export interface Contact {
  number?: string; uuid?: string; name?: string
  profile_name?: string; profileName?: string; message_expiration?: string
}
export interface GroupInfo { name: string; description: string; members: string[]; admins: string[] }
export interface AvatarImage { contentType: string; bytes: Buffer }

export class SignalClient {
  private readonly fetchImpl: typeof fetch
  constructor(private readonly opts: SignalClientOptions) { this.fetchImpl = opts.fetchImpl ?? fetch }

  private url(path: string): string { return `${this.opts.apiUrl}${path}` }

  private async post(path: string, body: unknown, label: string): Promise<unknown> {
    const res = await this.fetchImpl(this.url(path), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`${label} failed: ${res.status}`)
    return res.status === 204 ? undefined : res.json().catch(() => undefined)
  }

  private async fetchAvatar(path: string, label: string): Promise<AvatarImage | null> {
    const res = await this.fetchImpl(this.url(path), { headers: { accept: 'image/*' } })
    if (res.status === 404 || res.status === 204) return null
    if (!res.ok) throw new Error(`${label} failed: ${res.status}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length === 0) return null
    return { contentType: res.headers.get('content-type') ?? 'application/octet-stream', bytes }
  }

  async sendMessage(input: SendInput): Promise<{ timestamp: number }> {
    const recipients = input.groupId ? [toSendGroupId(input.groupId)] : (input.recipients ?? [])
    const body: Record<string, unknown> = { number: this.opts.number, recipients, message: input.message ?? '' }
    if (input.base64Attachments?.length) body.base64_attachments = input.base64Attachments
    if (input.quoteTimestamp) { body.quote_timestamp = input.quoteTimestamp; body.quote_author = input.quoteAuthor }
    const json = (await this.post('/v2/send', body, 'send')) as { timestamp?: number } | undefined
    return { timestamp: json?.timestamp ?? 0 }
  }

  async editMessage(input: { recipient?: string; groupId?: string; targetTimestamp: number; message: string }): Promise<void> {
    const recipients = input.groupId ? [toSendGroupId(input.groupId)] : (input.recipient ? [input.recipient] : [])
    await this.post('/v2/send', {
      number: this.opts.number, recipients, message: input.message, edit_timestamp: input.targetTimestamp,
    }, 'edit')
  }

  async sendReaction(input: {
    recipient?: string; groupId?: string; reaction: string; targetAuthor: string; targetTimestamp: number; remove?: boolean
  }): Promise<void> {
    await this.post(`/v1/reactions/${encodeURIComponent(this.opts.number)}`, {
      recipient: input.groupId ? toSendGroupId(input.groupId) : input.recipient,
      reaction: input.reaction, target_author: input.targetAuthor,
      timestamp: input.targetTimestamp, remove: input.remove ?? false,
    }, 'reaction')
  }

  async sendReceipt(input: { recipient: string; targetTimestamp: number; type: 'read' | 'viewed' }): Promise<void> {
    await this.post(`/v1/receipts/${encodeURIComponent(this.opts.number)}`, {
      recipient: input.recipient, receipt_type: input.type, timestamp: input.targetTimestamp,
    }, 'receipt')
  }

  async sendTyping(input: { recipient?: string; groupId?: string; stop?: boolean }): Promise<void> {
    const res = await this.fetchImpl(this.url(`/v1/typing-indicator/${encodeURIComponent(this.opts.number)}`), {
      method: input.stop ? 'DELETE' : 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ recipient: input.groupId ? toSendGroupId(input.groupId) : input.recipient }),
    })
    if (!res.ok) throw new Error(`typing failed: ${res.status}`)
  }

  async fetchAttachment(id: string): Promise<{ contentType: string; bytes: Buffer }> {
    const res = await this.fetchImpl(this.url(`/v1/attachments/${encodeURIComponent(id)}`))
    if (!res.ok) throw new Error(`attachment fetch failed: ${res.status}`)
    return {
      contentType: res.headers.get('content-type') ?? 'application/octet-stream',
      bytes: Buffer.from(await res.arrayBuffer()),
    }
  }

  async listContacts(): Promise<Contact[]> {
    const res = await this.fetchImpl(this.url(`/v1/contacts/${encodeURIComponent(this.opts.number)}`))
    if (!res.ok) throw new Error(`contacts failed: ${res.status}`)
    return (await res.json()) as Contact[]
  }

  /** Contact avatar endpoint identifies the contact by Signal UUID. */
  async getContactAvatar(uuid: string): Promise<AvatarImage | null> {
    return this.fetchAvatar(
      `/v1/contacts/${encodeURIComponent(this.opts.number)}/${encodeURIComponent(uuid)}/avatar`,
      'contact avatar fetch',
    )
  }

  /** Group avatar endpoint expects the group.-prefixed id. */
  async getGroupAvatar(groupId: string): Promise<AvatarImage | null> {
    const sendId = toSendGroupId(groupId)
    return this.fetchAvatar(
      `/v1/groups/${encodeURIComponent(this.opts.number)}/${encodeURIComponent(sendId)}/avatar`,
      'group avatar fetch',
    )
  }

  async resolveUuid(number: string): Promise<string | null> {
    try {
      const contacts = await this.listContacts()
      const hit = contacts.find((c) => c.number === number)
      return hit?.uuid && hit.uuid.length > 0 ? hit.uuid : null
    } catch { return null }
  }

  async listGroups(): Promise<Array<{ id: string; name?: string }>> {
    const res = await this.fetchImpl(this.url(`/v1/groups/${encodeURIComponent(this.opts.number)}`))
    if (!res.ok) throw new Error(`groups failed: ${res.status}`)
    return (await res.json()) as Array<{ id: string; name?: string }>
  }

  async getGroup(groupId: string): Promise<GroupInfo> {
    const sendId = toSendGroupId(groupId)
    const res = await this.fetchImpl(this.url(`/v1/groups/${encodeURIComponent(this.opts.number)}/${encodeURIComponent(sendId)}`))
    if (!res.ok) throw new Error(`group info failed: ${res.status}`)
    const data = (await res.json()) as { name?: string; description?: string; members?: string[]; admins?: string[] }
    return { name: data.name ?? '', description: data.description ?? '', members: data.members ?? [], admins: data.admins ?? [] }
  }

  async updateGroup(groupId: string, input: { name?: string; description?: string }): Promise<void> {
    const sendId = toSendGroupId(groupId)
    const res = await this.fetchImpl(this.url(`/v1/groups/${encodeURIComponent(this.opts.number)}/${encodeURIComponent(sendId)}`), {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    })
    if (!res.ok) throw new Error(`group update failed: ${res.status}`)
  }

  async getLinkingQr(deviceName: string): Promise<{ contentType: string; bytes: Buffer }> {
    const res = await this.fetchImpl(this.url(`/v1/qrcodelink?device_name=${encodeURIComponent(deviceName)}`))
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      throw new Error(`qrcodelink failed: ${res.status} ${detail.slice(0, 300)}`.trim())
    }
    return { contentType: res.headers.get('content-type') ?? 'image/png', bytes: Buffer.from(await res.arrayBuffer()) }
  }

  async getAccountUuid(): Promise<string | null> {
    try {
      const res = await this.fetchImpl(this.url('/v1/accounts'))
      if (!res.ok) return null
      const data = (await res.json()) as unknown
      if (!Array.isArray(data)) return null
      for (const entry of data) {
        if (entry && typeof entry === 'object' && 'number' in entry) {
          const e = entry as { number?: string; uuid?: string }
          if (e.number === this.opts.number && e.uuid) return e.uuid
        }
      }
      return null
    } catch { return null }
  }
}

import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import Fastify from 'fastify'
import { loadConfig } from '../config'
import { openStore } from '../store/store'
import { SignalClient } from '../signal/client'
import { resolveSelfId } from '../signal/selfId'
import { SignalReceiver } from '../signal/receiver'
import { BrowserHub } from '../api/hub'
import { LiveBridge } from '../signal/bridge'
import { authPlugin } from '../auth/plugin'
import { registerRestApi } from '../api/rest'
import { registerBrowserWs } from '../api/wsRoute'
import { registerAttachmentRoute } from '../api/attachments'
import { registerAvatarRoute } from '../api/avatars'
import { registerLinkRoute } from '../api/linkRoute'
import { registerStaticSite } from '../api/static'
import { AttachmentBlobStore } from '../store/attachmentsBlob'
import { ProfileService } from '../profile/service'
import { pruneExpired, pruneOlderThan } from '../store/prune'
import { reconcileConversationAliases } from '../store/reconcile'
import { registerSecurityHeaders } from './securityHeaders'
import fastifyWebsocket from '@fastify/websocket'

const DAY = 24 * 3600_000

export async function main(): Promise<void> {
  const config = loadConfig()
  const store = openStore(config.dbPath, config.dbKey)
  const client = new SignalClient({ apiUrl: config.signalApiUrl, number: config.signalNumber })
  const selfId = await resolveSelfId(client, config.signalNumber, config.selfUuid)
  const hub = new BrowserHub()
  const bridge = new LiveBridge({ store, hub, selfId })
  const blobs = new AttachmentBlobStore(config.attachmentDir, config.dbKey)
  const avatarDir = join(config.attachmentDir, 'avatars')
  const avatarBlobs = new AttachmentBlobStore(avatarDir, config.dbKey)
  const profile = new ProfileService({ store, client, avatarBlobs })

  // One-time reconciliation: fold any number-keyed conversations into their
  // UUID-keyed canonical form. Idempotent and non-fatal on failure.
  try {
    const { merged, aliased } = reconcileConversationAliases(store)
    if (merged > 0) console.log(`[store] merged ${merged} duplicate conversation(s); ${aliased} alias(es) recorded`)
  } catch (err) {
    console.warn(`[store] reconcile failed: ${err instanceof Error ? err.message : String(err)}`)
  }

  const refreshNames = (): void => {
    profile.refresh().then(() => {
      // Refresh the sidebar and any open group thread after newly-fetched or
      // changed avatar URLs have been saved in the local cache.
      hub.broadcast({ type: 'conversation' })
    }).catch((err: unknown) => {
      console.warn(`[profile] refresh failed: ${err instanceof Error ? err.message : String(err)}`)
    })
  }

  const signalState = { connected: false }
  const receiver = new SignalReceiver({
    wsBaseUrl: config.signalWsUrl,
    signalNumber: config.signalNumber,
    onEvent: (ev) => bridge.handleEnvelope(ev.raw),
    onOpen: () => {
      signalState.connected = true
      console.log('[signal] connected to signal-cli')
      refreshNames()
    },
    onClose: (code) => { signalState.connected = false; console.log(`[signal] disconnected (code=${code})`) },
    onError: (err) => console.error(`[signal] receiver error: ${err.message}`),
    reconnect: { minDelayMs: 1000, maxDelayMs: 30_000 },
    heartbeatMs: 30_000,
  })
  receiver.start()

  const app = Fastify({ trustProxy: config.trustProxy })
  registerSecurityHeaders(app, config.allowedOrigins)
  await app.register(fastifyWebsocket)
  app.get('/health', async () => ({ status: 'ok' }))
  await authPlugin(app, {
    store,
    sessionPolicy: { ttlMs: config.sessionTtlDays * DAY, idleMs: config.sessionIdleDays * DAY },
    rateLimit: { maxPerKey: 5, windowMs: 60_000, lockoutMs: 15 * 60_000, maxGlobal: 200 },
    webauthn: { rpId: config.rpId, rpName: 'Signal Web', origin: config.rpOrigins },
    secureCookies: config.secureCookies,
  })
  registerRestApi(app, { store, client, selfId, blobs })
  registerAttachmentRoute(app, { store, client, blobs })
  registerAvatarRoute(app, { store, blobs: avatarBlobs })

  const linkEnabled = (process.env.ENABLE_LINK_PAGE ?? 'false') === 'true'
  const bootstrapToken = process.env.LINK_BOOTSTRAP_TOKEN ?? randomBytes(16).toString('base64url')
  const sessionPolicy = { ttlMs: config.sessionTtlDays * DAY, idleMs: config.sessionIdleDays * DAY }
  registerLinkRoute(app, {
    client,
    deviceName: process.env.DEVICE_NAME ?? 'signal-web',
    status: () => signalState.connected,
    enabled: linkEnabled,
    passwordIsSet: () => store.authConfig.getPasswordHash() != null,
    sessionIsFull: (token) =>
      token != null && store.sessions.validate(token, Date.now(), sessionPolicy) && store.sessions.getLevel(token) === 'full',
    bootstrapToken,
  })
  await registerBrowserWs(app, {
    store, hub, allowedOrigin: config.allowedOrigins,
    sessionPolicy: { ttlMs: config.sessionTtlDays * DAY, idleMs: config.sessionIdleDays * DAY },
  })

  setInterval(refreshNames, 10 * 60_000).unref()
  const dropBlobs = (ids: string[]): void => {
    if (ids.length > 0) void Promise.all(ids.map((id) => blobs.delete(id)))
  }
  if (config.retentionDays > 0) {
    setInterval(() => {
      dropBlobs(pruneOlderThan(store, Date.now(), config.retentionDays * DAY).attachmentIds)
    }, 60 * 60_000).unref()
  }
  const sweepExpired = (): void => {
    try { dropBlobs(pruneExpired(store, Date.now()).attachmentIds) } catch (err) {
      console.warn(`[store] expiry sweep failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  sweepExpired()
  setInterval(sweepExpired, 30_000).unref()

  const webDir = process.env.WEB_DIR ?? './web/dist'
  try {
    await registerStaticSite(app, { dir: webDir })
  } catch (err) {
    console.warn(`[app] static site not served (${err instanceof Error ? err.message : String(err)})`)
  }

  await app.listen({ port: config.port, host: '0.0.0.0' })
  console.log(`[app] listening on :${config.port}`)
  if (linkEnabled && store.authConfig.getPasswordHash() == null) {
    const hint = process.env.LINK_BOOTSTRAP_TOKEN
      ? 'Set LINK_BOOTSTRAP_TOKEN in .env, then open this URL in a browser:'
      : 'Set LINK_BOOTSTRAP_TOKEN in .env to a value you choose, then open this URL in a browser:'
    console.log(`[link] Linking page is open (no password set yet). ${hint}`)
    console.log(`[link]   ${config.publicUrl}/link?t=<LINK_BOOTSTRAP_TOKEN>`)
    console.log('[link] Once linked, set a password (npm run set-password), then set ENABLE_LINK_PAGE=false.')
  }
}

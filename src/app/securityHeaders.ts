import type { FastifyInstance } from 'fastify'

/**
 * Allowed browser origins, used to scope CSP connect-src
 * to the approved live WebSocket origins.
 */
export function registerSecurityHeaders(
  app: FastifyInstance,
  allowedOrigins: string[],
): void {
  const wsOrigins = allowedOrigins.map((origin) =>
    origin.replace(/^http/, 'ws'),
  )

  app.addHook('onSend', async (_req, reply, payload) => {
    if (!reply.hasHeader('Content-Security-Policy')) {
      reply.header('Content-Security-Policy', [
        "default-src 'self'",
        `connect-src 'self' ${wsOrigins.join(' ')}`,
        "img-src 'self' data: blob:",
        "style-src 'self' 'unsafe-inline'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'self'",
      ].join('; '))
    }

    if (!reply.hasHeader('Strict-Transport-Security')) {
      reply.header(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains',
      )
    }

    if (!reply.hasHeader('X-Content-Type-Options')) {
      reply.header('X-Content-Type-Options', 'nosniff')
    }

    if (!reply.hasHeader('X-Frame-Options')) {
      reply.header('X-Frame-Options', 'DENY')
    }

    if (!reply.hasHeader('Referrer-Policy')) {
      reply.header('Referrer-Policy', 'no-referrer')
    }

    if (!reply.hasHeader('X-Robots-Tag')) {
      reply.header('X-Robots-Tag', 'noindex, nofollow')
    }

    return payload
  })
}

/**
 * Group ID normalization.
 *
 * signal-cli delivers inbound group envelopes with a raw base64 group id.
 * The REST API uses a different form for sending:
 * "group." + base64(<raw id as a UTF-8 string>).
 *
 * Internally, we use the raw form as the canonical conversation ID.
 */

/**
 * Convert any group ID to its canonical raw form.
 *
 * Already-raw IDs pass through unchanged.
 * "group."-prefixed IDs are decoded back to the raw form.
 */
export function normalizeGroupId(id: string): string {
  if (id.startsWith('group.')) {
    try {
      return Buffer.from(id.slice('group.'.length), 'base64').toString('utf8')
    } catch {
      return id
    }
  }
  return id
}

/**
 * Convert a raw group ID to the form signal-cli's /v2/send expects.
 *
 * This function is only called with group IDs, so we don't need
 * heuristics to distinguish them from other identifiers.
 */
export function toSendGroupId(id: string): string {
  if (id.startsWith('group.')) return id

  return 'group.' + Buffer.from(id, 'utf8').toString('base64')
}


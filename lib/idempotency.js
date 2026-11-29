// clientRequestId idempotency for proposals (T4.3).
//
// A network retry of lb_propose must not mint a second ticket. The window is in
// memory on purpose: a restart also drops the tickets' plaintext nonces, so a
// retry that crosses a restart cannot be matched to a live ticket anyway.
const DEFAULT_TTL_MS = 5 * 60_000

export function createIdempotency({ ttlMs = DEFAULT_TTL_MS, now = Date.now } = {}) {
  const entries = new Map()
  const ttl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Number(ttlMs) : DEFAULT_TTL_MS

  function prune(at) {
    for (const [key, entry] of entries) {
      if (!entry || at - entry.at > ttl) entries.delete(key)
    }
  }

  return {
    /**
     * Claim a key before doing any work. Returns:
     *   { ok: true }                          — first time, caller may proceed
     *   { ok: true, existing }                — same request, return the old ticket
     *   { ok: false, code: 'IDEMPOTENCY_MISMATCH' } — same key, different request
     */
    claim(key, fingerprint) {
      const id = String(key || '').trim()
      if (!id) return { ok: true }
      const at = now()
      prune(at)
      const entry = entries.get(id)
      if (!entry) return { ok: true, key: id }
      if (entry.fingerprint !== fingerprint) {
        return {
          ok: false,
          code: 'IDEMPOTENCY_MISMATCH',
          message: `clientRequestId ${id} 已经用于另一笔提案（${entry.ticketId}）；同一个键只能重试同一组参数，换个键再提。`,
        }
      }
      return { ok: true, key: id, existing: entry.ticketId }
    },

    remember(key, { ticketId, fingerprint }) {
      const id = String(key || '').trim()
      if (!id) return null
      const entry = { ticketId, fingerprint, at: now() }
      entries.set(id, entry)
      return entry
    },

    size() {
      return entries.size
    },
  }
}

// In-process approval registry. Only the authenticated panel may call approve.
// The composition root must supply a trusted host actor, never a tool argument.
export function createAgentPaperApprovals({ now = Date.now, ttlMs = 120_000 } = {}) {
  const approvals = new Map()
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > 120_000) throw new Error('Invalid approval lifetime')
  function valid(s) {
    return s?.venue === 'broker-paper' && s.paperOnly === true &&
      s.actor && typeof s.actor === 'object' && s.account && (typeof s.account === 'object' || (typeof s.account === 'string' && /^[a-f0-9]{64}$/.test(s.account))) &&
      Number.isSafeInteger(s.epoch) && s.epoch >= 0 &&
      [s.pipelineId, s.ticketId, s.digest].every(value => typeof value === 'string' && value.length > 0)
  }
  return {
    approve(scope, ticketExpiresAt) {
      const at = now()
      if (!valid(scope) || !Number.isFinite(ticketExpiresAt) || ticketExpiresAt <= at) return false
      for (const [id, approval] of approvals) if (approval.expiresAt <= at || approval.bindingCurrent?.() === false) approvals.delete(id)
      if (approvals.has(scope.ticketId) || approvals.size >= 32) return false
      approvals.set(scope.ticketId, { ...scope, expiresAt: Math.min(ticketExpiresAt, at + ttlMs) })
      return true
    },
    reserve(scope) {
      if (!valid(scope)) return null
      const approved = approvals.get(scope.ticketId)
      if (!approved || approved.expiresAt <= now() || approved.used) return null
      const matches = current => valid(current) &&
        ['ticketId', 'actor', 'account', 'epoch', 'pipelineId', 'digest', 'operation'].every(key => current[key] === approved[key]) &&
        (approved.bindingCurrent === undefined || approved.bindingCurrent() === true)
      if (!matches(scope)) return null
      approved.used = true
      // Claim before async preflight; commit may be called once, synchronously
      // before dispatch, only against freshly resolved account and ticket scope.
      let committed = false
      const current = scope => !committed && approvals.get(approved.ticketId) === approved &&
        approved.expiresAt > now() && matches(scope)
      return Object.freeze({
        current,
        commit(scope) {
          if (!current(scope)) return false
          committed = true
          return true
        },
      })
    },
    consume(scope) { return this.reserve(scope)?.commit(scope) ?? false },
    clear() { approvals.clear() },
  }
}

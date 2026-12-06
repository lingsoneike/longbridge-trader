import { randomUUID } from 'node:crypto'

// In-memory inbox for operator decisions. Store no credential or free-form
// model text. `actor` and `scope` are resolved by trusted host code.
export function createAgentPaperRequests({ now = Date.now } = {}) {
  const requests = new Map()
  const publicRow = r => ({ id: r.id, operation: r.operation, pipelineId: r.pipelineId,
    symbol: r.symbol, side: r.side, quantity: r.quantity, price: r.price, ...(r.operation === 'replace' ? { oldPrice: r.oldPrice } : {}),
    ticketId: r.ticketId, agentId: typeof r.scope.actor.id === 'string' ? r.scope.actor.id : null, expiresAt: r.expiresAt })
  function prune() {
    for (const [id, row] of requests) if (row.expiresAt <= now()) requests.delete(id)
  }
  return {
    add({ operation, scope, symbol, side, quantity, price, oldPrice, expiresAt }) {
      prune()
      if (!['submit', 'cancel', 'replace'].includes(operation) || scope?.venue !== 'broker-paper' ||
          scope.paperOnly !== true || !scope.actor || typeof scope.actor !== 'object' ||
          !/^PL[0-9]{6,}$/.test(scope.pipelineId) || typeof scope.ticketId !== 'string' ||
          !/^[A-Z0-9]{1,12}\.HK$/.test(symbol) || !['buy', 'sell'].includes(side) ||
          !Number.isSafeInteger(quantity) || quantity < 1 || !Number.isFinite(price) || price <= 0 ||
          !Number.isFinite(expiresAt) || expiresAt <= now() || requests.size >= 32) return null
      const { actor, account, epoch, pipelineId, ticketId, digest } = scope
      const row = { id: randomUUID(), operation,
        scope: Object.freeze({ venue: 'broker-paper', paperOnly: true, actor, account, epoch, pipelineId, ticketId, digest }), pipelineId,
        ticketId: scope.ticketId, symbol, side, quantity, price, oldPrice, expiresAt: Math.min(expiresAt, now() + 120_000) }
      requests.set(row.id, row)
      return publicRow(row)
    },
    list() { prune(); return [...requests.values()].map(publicRow) },
    take(id) { prune(); const row = requests.get(id); requests.delete(id); return row ?? null },
    clear() { requests.clear() },
  }
}

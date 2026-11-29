/**
 * Approved-but-unexecuted tickets also consume a pool: they can still become
 * orders, so the budget must see them before they are filled.
 *
 * A shadow ticket (a live-mode idea parked in the paper book) can never become a
 * real order, so it must not reserve live pool budget. The ticket being executed
 * is excluded by the caller, otherwise orders that exactly fit look like they
 * overspent.
 */

/**
 * @param {Array<object>} tickets
 * @param {object} options
 * @param {string|null} [options.excludeTicketId]
 * @param {string[]} [options.poolIds] role values that name a real pool
 * @param {(symbol: string)=>string} options.currencyOf
 * @param {number} [options.now]
 * @returns {Record<string, Record<string, number>>} poolId → currency → notional
 */
export function pendingCommitments(tickets, { excludeTicketId = null, poolIds = [], currencyOf, now = Date.now() } = {}) {
  const out = {}
  for (const ticket of Array.isArray(tickets) ? tickets : []) {
    if (!ticket || ticket.status !== 'approved' || now > ticket.expiresAt) continue
    if (ticket.book === 'paper' || ticket.book === 'broker-paper') continue
    if (excludeTicketId && ticket.id === excludeTicketId) continue
    const poolId = poolIds.includes(ticket.role) ? ticket.role : 'unassigned'
    const currency = currencyOf(ticket.fields?.symbol)
    const notional = Number(ticket.fields?.notional)
    if (!Number.isFinite(notional)) continue
    out[poolId] = out[poolId] || {}
    out[poolId][currency] = (out[poolId][currency] || 0) + notional
  }
  return out
}

/**
 * Approved tickets that can still turn into an order for one pipeline. The
 * paper shadow book is excluded because it can never become a broker order.
 */
export function pendingTicketsForPipeline(tickets, pipelineId, { excludeTicketId = null, now = Date.now() } = {}) {
  return (Array.isArray(tickets) ? tickets : []).filter(
    (ticket) =>
      ticket &&
      ticket.status === 'approved' &&
      now <= ticket.expiresAt &&
      ticket.pipeline === pipelineId &&
      ticket.book !== 'paper' &&
      (!excludeTicketId || ticket.id !== excludeTicketId),
  )
}

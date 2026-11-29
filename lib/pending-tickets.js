// Approved tickets that can still turn into an order, per pool or per pipeline.
// Expiry is checked against the caller's clock so a paper sweep and a panel read
// cannot disagree about "still valid".

/**
 * @param {Array} tickets
 * @param {string} poolId short|long
 * @param {number} now epoch ms
 * @returns {Array}
 */
export function pendingTicketsFor(tickets, poolId, now) {
  return (Array.isArray(tickets) ? tickets : []).filter(
    (ticket) => ticket.status === 'approved' && now <= ticket.expiresAt && ticket.role === poolId,
  )
}

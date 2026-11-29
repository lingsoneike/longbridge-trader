/**
 * The price-drift guard that runs after confirmation and before the ticket is
 * burned for real submission. A drift beyond maxPriceDriftPct burns the ticket
 * (journal + consume + persist) before throwing, because the price the human
 * approved is no longer the price the broker would fill.
 */

export function createDriftGuard(deps = {}) {
  const required = ['consumeTicket', 'burnJournal', 'persistState', 'priceDriftMessage']
  for (const name of required) {
    if (!deps[name]) throw new TypeError(`createDriftGuard 需要 ${name}。`)
  }
  const { consumeTicket, burnJournal, persistState, priceDriftMessage, price, pct } = deps

  return function enforceDrift({ ticketId, hasSnapshot, hasLive, snapshotPrice, livePrice, maxPriceDriftPct, symbol }) {
    if (!hasSnapshot || !hasLive) return null
    const drift = Math.abs(livePrice - snapshotPrice) / snapshotPrice
    if (!(drift > maxPriceDriftPct)) return null
    burnJournal.burn(ticketId)
    const consumed = consumeTicket(ticketId)
    if (consumed.ok) persistState()
    throw new Error(
      priceDriftMessage({ symbol, snapshotPrice, livePrice, maxDriftPct: maxPriceDriftPct, price, pct }),
    )
  }
}

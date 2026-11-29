// Cancel answers and quota release maths.
//
// A cancel can land on a partially filled order. The tool must report the shape
// `{canceled, filled, remaining}` and give back only the quota of the part that
// never traded; both are pure calculations over the order row plus two usage
// hooks, so they can be tested without a ledger or a broker.
export function cancelShape(order) {
  const quantity = Number(order?.quantity) || 0
  const filled = Number(order?.filledQuantity) || 0
  const remaining = Math.max(0, quantity - filled)
  return { canceled: true, filled, remaining }
}

/**
 * Give the daily quota back for the part that never traded. The slot was
 * reserved for the full planned notional at placement; a partial fill keeps
 * its share, the rest is released. Returns the released notional so callers
 * can report it; a missing/zero order releases nothing.
 */
export function releaseUnfilledNotional(order, filled, { unbumpDaily, unbumpPipelineDaily } = {}) {
  const quantity = Number(order?.quantity) || 0
  const notional = Number(order?.notional) || 0
  const remaining = Math.max(0, quantity - (Number(filled) || 0))
  if (!(quantity > 0) || !(notional > 0) || remaining <= 0) return 0
  const released = (notional * remaining) / quantity
  if (typeof unbumpDaily === 'function') unbumpDaily(released, order.currency)
  if (order.pipeline && typeof unbumpPipelineDaily === 'function') {
    unbumpPipelineDaily(order.pipeline, released, order.currency)
  }
  return released
}

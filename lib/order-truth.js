// A cancel acknowledgment is not proof: the broker may have filled part of the
// order first. `lb_cancel_order` therefore asks the broker what actually traded
// before it reports a shape or gives quota back. If the lookup fails, the tool
// says so and releases nothing — an unreleased slot costs one more order tomorrow,
// while a wrongly released slot silently widens today's risk.
//
// The SDK returns order rows with different field names across versions, so the
// readers accept the known spellings and never invent a number.

function finite(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** Pull `{quantity, filled, status}` out of one order row from either gateway. */
export function orderTruthOf(row) {
  if (!row || typeof row !== 'object') return null
  const quantity = finite(row.quantity ?? row.totalQuantity ?? row.submittedQuantity)
  const filled = finite(row.filledQuantity ?? row.executedQuantity ?? row.filledQuantityValue)
  if (!(quantity > 0)) return null
  const used = filled === null ? null : Math.max(0, Math.min(quantity, filled))
  return { quantity, filled: used, status: String(row.status ?? row.state ?? '').slice(0, 40) }
}

/**
 * Re-read one order after a cancel. Returns null when the broker cannot answer,
 * so the caller can distinguish "nothing traded" from "unknown".
 */
export async function cancelledOrderTruth(trade, orderId, { withTimeout, timeoutMs = 5000 } = {}) {
  if (!trade || typeof trade.orderDetail !== 'function') return null
  try {
    const row = await (typeof withTimeout === 'function'
      ? withTimeout(trade.orderDetail(orderId), timeoutMs, '查询撤单结果')
      : trade.orderDetail(orderId))
    return orderTruthOf(row)
  } catch {
    return null
  }
}

/** The part of the planned notional that never traded, given the broker truth. */
export function unfilledShare(order, truth) {
  const quantity = finite(order?.quantity)
  const notional = finite(order?.notional)
  if (!(quantity > 0) || !(notional > 0) || !truth) return 0
  const filled = truth.filled === null ? null : truth.filled
  // Without a filled figure there is no safe number to release.
  if (filled === null) return 0
  const remaining = Math.max(0, quantity - filled)
  if (remaining <= 0) return 0
  return (notional * remaining) / quantity
}

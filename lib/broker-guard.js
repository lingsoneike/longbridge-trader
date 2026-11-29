// Exit rules for a broker account.
//
// The panel's 巡检 card used to be computed from the local paper ledger in every
// mode, so under 长桥模拟 / 实盘 it reported on positions that account does not
// hold. Broker positions are shaped into the same structure `guardScanDetailed`
// expects, which keeps the thresholds in one place.
//
// One rule is intentionally dropped: MAX_HOLD. The broker reports cost and
// quantity but not when a position was opened, and inventing an open date would
// turn "unknown" into a false "holding too long" alert.
import { guardScanDetailed } from './guard.js'

/**
 * @param {Array<{symbol: string, quantity: number, avgCost?: number, costPrice?: number, currency?: string}>} positions
 * @param {{priceMap?: object, stopLossPct?: number, takeProfitPct?: number, now?: number}} options
 */
export function brokerGuardRows(positions, { priceMap = {}, stopLossPct = -0.08, takeProfitPct = 0.2, now = Date.now() } = {}) {
  const state = { positions: {}, shorts: {} }
  for (const position of Array.isArray(positions) ? positions : []) {
    const symbol = String(position?.symbol || '').trim().toUpperCase()
    const quantity = Number(position?.quantity)
    if (!symbol || !(quantity > 0)) continue
    const cost = Number(position.avgCost ?? position.costPrice)
    state.positions[symbol] = {
      symbol,
      quantity,
      avgCost: Number.isFinite(cost) && cost > 0 ? cost : Number.NaN,
      pool: null,
      pipeline: null,
      openedAt: null,
    }
  }
  // maxHoldDays: 0 — see the header. The card says so instead of pretending.
  return guardScanDetailed(state, { priceMap, stopLossPct, takeProfitPct, maxHoldDays: 0, now })
}

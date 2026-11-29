// Exit rules and pool rebalancing: the "what now" half of the loop.
//
// Scanning is pure: it takes the ledger and a price map and returns what should
// be closed. Executing is the caller's job (paper ledger only — live orders always
// stay behind a ticket plus a human confirmation).
import { POOL_IDS } from './pools.js'

export const GUARD_REASONS = {
  STOP_LOSS: '止损',
  TAKE_PROFIT: '止盈',
  MAX_HOLD: '持有到期',
}

function poolOf(id) {
  return POOL_IDS.includes(id) ? id : 'unassigned'
}

/**
 * @param {object} paperState
 * @param {{priceMap?: object, stopLossPct?: number, takeProfitPct?: number, maxHoldDays?: number, now?: number}} opts
 *   stopLossPct is negative (e.g. -0.08); takeProfitPct is positive (e.g. 0.2).
 */
export function guardScanDetailed(paperState, { priceMap = {}, stopLossPct = -0.08, takeProfitPct = 0.2, maxHoldDays = 0, now = Date.now() } = {}) {
  const rows = []
  const skipped = []
  const scan = (position, side) => {
    const quantity = Number(position.quantity)
    if (!(quantity > 0)) return
    const entry = Number(side === 'short' ? position.avgPrice : position.avgCost)
    if (!(entry > 0)) {
      skipped.push({ symbol: position.symbol, side, pipelineId: position.pipeline || null, reason: 'NO_ENTRY_PRICE' })
      return
    }
    const last = Number(priceMap[position.symbol]?.lastDone)
    // A stop-loss on a position we cannot price is not "fine": say it was not
    // evaluated instead of returning silently.
    if (!Number.isFinite(last) || last <= 0) {
      skipped.push({ symbol: position.symbol, side, pipelineId: position.pipeline || null, reason: 'NO_QUOTE' })
      return
    }
    // A short gains when the price falls, so the sign of the PnL flips.
    const pnlPct = side === 'short' ? (entry - last) / entry : (last - entry) / entry
    const openedAt = position.openedAt || position.firstFillAt || null
    const holdDays = openedAt ? (now - new Date(openedAt).getTime()) / 86_400_000 : null
    const triggers = []
    if (Number.isFinite(stopLossPct) && stopLossPct < 0 && pnlPct <= stopLossPct) triggers.push('STOP_LOSS')
    if (Number.isFinite(takeProfitPct) && takeProfitPct > 0 && pnlPct >= takeProfitPct) triggers.push('TAKE_PROFIT')
    if (maxHoldDays > 0 && holdDays !== null && holdDays >= maxHoldDays) triggers.push('MAX_HOLD')
    if (!triggers.length) return
    rows.push({
      symbol: position.symbol,
      pool: poolOf(position.pool),
      pipelineId: position.pipeline || null,
      side,
      quantity,
      avgCost: entry,
      last,
      pnlPct,
      holdDays,
      triggers,
    })
  }
  // A shadow fill is a live-mode proposal routed to the paper book for
  // calibration; it is not an account position and must not trigger a close.
  for (const position of Object.values(paperState?.positions || {})) {
    if ((position.book || 'paper') === 'shadow') continue
    scan(position, 'long')
  }
  for (const short of Object.values(paperState?.shorts || {})) {
    if ((short.book || 'paper') === 'shadow') continue
    scan(short, 'short')
  }
  return { rows, skipped }
}

export function guardScan(paperState, opts = {}) {
  return guardScanDetailed(paperState, opts).rows
}

/**
 * Value drift of each pool against its target weight, per currency (no FX table:
 * mixing currencies would invent a rate). Cash is shared, so this is about where
 * the *positions* sit, not where the cash is. A short counts as negative exposure
 * because buying it back is what closing it means.
 */
export function rebalancePlan(paperState, { weights = { short: 0.4, long: 0.6 }, priceMap = {}, minDriftPct = 0.05 } = {}) {
  const byPoolCurrency = {}
  const totals = {}
  const add = (pool, currency, value, symbol) => {
    const bucket = (byPoolCurrency[`${pool}|${currency}`] ||= { pool, currency, value: 0, symbols: [] })
    bucket.value += value
    if (!bucket.symbols.includes(symbol)) bucket.symbols.push(symbol)
    // Unassigned positions are not part of either pool's target. Counting them
    // in the denominator made both pools look under-weight and emitted bogus ADD
    // rows.
    if (pool === 'short' || pool === 'long') totals[currency] = (totals[currency] || 0) + value
  }
  for (const position of Object.values(paperState?.positions || {})) {
    if (!(position.quantity > 0)) continue
    if ((position.book || 'paper') === 'shadow') continue
    const last = Number(priceMap[position.symbol]?.lastDone)
    const mark = Number.isFinite(last) && last > 0 ? last : position.avgCost
    add(poolOf(position.pool), position.currency || 'HKD', mark * position.quantity, position.symbol)
  }
  for (const short of Object.values(paperState?.shorts || {})) {
    if (!(short.quantity > 0)) continue
    if ((short.book || 'paper') === 'shadow') continue
    const last = Number(priceMap[short.symbol]?.lastDone)
    const mark = Number.isFinite(last) && last > 0 ? last : short.avgPrice
    add(poolOf(short.pool), short.currency || 'HKD', -mark * short.quantity, short.symbol)
  }

  const rows = []
  for (const currency of Object.keys(totals)) {
    const total = totals[currency]
    for (const pool of ['short', 'long']) {
      const bucket = byPoolCurrency[`${pool}|${currency}`]
      const value = bucket?.value || 0
      // A net-short book makes `total` negative; dividing only by positives
      // reported share=0 and told the user to ADD more of an already oversized
      // short pool. Both sides carry the sign, so the ratio stays meaningful.
      const share = total !== 0 ? value / total : 0
      const target = Number(weights[pool])
      if (!Number.isFinite(target)) continue
      const drift = share - target
      let action = 'OK'
      if (drift > minDriftPct) action = 'TRIM'
      else if (drift < -minDriftPct) action = 'ADD'
      rows.push({
        pool,
        currency,
        value,
        total,
        share,
        target,
        drift,
        action,
        // Money to move, unsigned: `drift * total` is already in currency units,
        // but a net-short book makes it negative and a negative "amount" reads
        // like a second sell instead of the buy-back that trims the pool.
        amount: Math.abs(drift * total),
        symbols: bucket?.symbols || [],
      })
    }
  }
  return { rows, totals, note: '现金共用，这里只比较持仓市值（空头记为负值）；ADD 需要该池先有现金可用。' }
}

/** One-line explanation for a triggered exit. */
export function describeGuardRow(row) {
  const reasons = row.triggers.map((t) => GUARD_REASONS[t] || t).join('、')
  const pct = `${(row.pnlPct * 100).toFixed(2)}%`
  const label = row.side === 'short' ? '空头' : '多头'
  return `${row.symbol}（${row.pool}池，${label}）${reasons}：现价 ${row.last}，成本 ${row.avgCost.toFixed(3)}，${pct}`
}

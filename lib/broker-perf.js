// Realised P&L from the broker's own order history.
//
// The panel used to show the local paper ledger in every mode. Under 长桥模拟 or
// 实盘 that number is not the account: those fills never happened in the paper
// book, and the paper book is frozen while the broker mode is active. This module
// replays the broker's executed orders with FIFO matching so the panel can show
// "what this broker account actually realised" — and stays silent when the
// history is too short to answer.
//
// Pure on purpose (orders in, numbers out, no I/O): FIFO with long *and* short
// lots is the part that is easy to get quietly wrong, so it is unit-tested
// without a broker connection.

const MS_PER_DAY = 86_400_000
const EPSILON = 1e-9

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function round2(value) {
  const rounded = Math.round(value * 100) / 100
  return Object.is(rounded, -0) ? 0 : rounded
}

function sideOf(order) {
  const side = order?.side
  if (side === 2 || side === 'Sell' || side === 'sell') return 'Sell'
  if (side === 1 || side === 'Buy' || side === 'buy') return 'Buy'
  return null
}

function timeOf(order) {
  // An empty or unparsable executedAt must not mask a usable updatedAt: the
  // first *valid* timestamp wins, not the first non-empty one.
  for (const raw of [order?.executedAt, order?.updatedAt, order?.submittedAt]) {
    if (raw === null || raw === undefined || raw === '') continue
    const at = typeof raw === 'number' ? raw : new Date(raw).getTime()
    if (Number.isFinite(at) && at > 0) return at
  }
  return null
}

function feeOf(order) {
  const total = Number(order?.feesTotal)
  if (Number.isFinite(total) && total > 0) return total
  const single = Number(order?.fees?.total)
  if (Number.isFinite(single) && single > 0) return single
  return num(order?.commission)
}

/**
 * Turn broker orders into fills inside the window.
 * An order that is not (partly) executed, or has no execution price, is skipped:
 * counting it would invent a trade that never happened.
 */
export function brokerFillsFromOrders(orders, { days = 90, now = Date.now() } = {}) {
  const since = now - days * MS_PER_DAY
  const fills = []
  for (const order of Array.isArray(orders) ? orders : []) {
    const side = sideOf(order)
    const quantity = num(order?.executedQuantity)
    // A zero executedPrice is what the SDK reports before the fill price lands;
    // `??` kept that 0 and the fill was dropped, losing the closed trade.
    const price = num(order?.executedPrice) > 0 ? num(order?.executedPrice) : num(order?.avgPrice)
    const at = timeOf(order)
    if (!side || !(quantity > 0) || !(price > 0) || at === null) continue
    if (at < since) continue
    if (at > now + MS_PER_DAY) continue
    fills.push({
      symbol: String(order?.symbol || '').trim().toUpperCase(),
      side,
      quantity,
      price,
      at,
      fee: feeOf(order),
      currency: order?.currency || null,
    })
  }
  fills.sort((a, b) => a.at - b.at)
  return fills
}

/**
 * FIFO match: a fill that reduces an opposite lot closes it and books realised
 * P&L. A fill larger than everything on the other side leaves the remainder as a
 * new lot, which is how a short (sell first) becomes real instead of being
 * silently dropped.
 */
export function matchFills(fills) {
  const books = new Map()
  const closes = []
  for (const fill of fills) {
    const key = fill.symbol || '?'
    const book = books.get(key) || []
    const sign = fill.side === 'Buy' ? 1 : -1
    let remaining = fill.quantity
    while (remaining > EPSILON && book.length) {
      const lot = book[0]
      if (Math.sign(lot.quantity) === sign) break
      const matched = Math.min(remaining, Math.abs(lot.quantity))
      const realized = lot.quantity > 0 ? (fill.price - lot.price) * matched : (lot.price - fill.price) * matched
      closes.push({
        symbol: key,
        side: lot.quantity > 0 ? 'long' : 'short',
        quantity: matched,
        entry: lot.price,
        exit: fill.price,
        realized,
        at: fill.at,
        currency: fill.currency,
      })
      lot.quantity += -Math.sign(lot.quantity) * matched
      remaining -= matched
      if (Math.abs(lot.quantity) < EPSILON) book.shift()
    }
    if (remaining > EPSILON) book.push({ quantity: sign * remaining, price: fill.price })
    books.set(key, book)
  }
  return closes
}

function emptyBucket(currency) {
  return { currency, fills: 0, closes: 0, wins: 0, losses: 0, realized: 0, commission: 0 }
}

/**
 * Aggregated broker performance in the shape the panel's 业绩 card expects.
 * Fees are reported separately, exactly like the paper ledger does: `realized`
 * is gross of costs so the two modes stay comparable.
 */
export function brokerPerformanceFromOrders(orders, { days = 90, now = Date.now(), currencyOf } = {}) {
  const currencyFor = typeof currencyOf === 'function' ? currencyOf : () => 'HKD'
  // Older *available* lots seed the FIFO book; only activity in the report
  // window belongs to its totals. Broker history can be truncated and is not
  // a cost-basis statement, so callers must label this as matched-history P&L.
  const history = brokerFillsFromOrders(orders, { days: Infinity, now })
  const since = now - days * MS_PER_DAY
  const fills = history.filter((fill) => fill.at >= since)
  const closes = matchFills(history).filter((close) => close.at >= since)
  const byCurrency = {}
  const bucket = (currency) => (byCurrency[currency] = byCurrency[currency] || emptyBucket(currency))
  for (const fill of fills) {
    const row = bucket(fill.currency || currencyFor(fill.symbol))
    row.fills += 1
    row.commission += fill.fee
  }
  for (const close of closes) {
    const row = bucket(close.currency || currencyFor(close.symbol))
    row.closes += 1
    row.realized += close.realized
    if (close.realized > 0) row.wins += 1
    else if (close.realized < 0) row.losses += 1
  }
  let totalRealized = 0
  let totalCommission = 0
  let totalWins = 0
  let totalLosses = 0
  for (const row of Object.values(byCurrency)) {
    row.realized = round2(row.realized)
    row.commission = round2(row.commission)
    totalRealized += row.realized
    totalCommission += row.commission
    totalWins += row.wins
    totalLosses += row.losses
  }
  const windows = Object.keys(byCurrency)
  return {
    source: 'broker',
    basis: 'available-history-fifo',
    days,
    fills: fills.length,
    closes: closes.length,
    wins: totalWins,
    losses: totalLosses,
    winRate: closes.length ? totalWins / closes.length : null,
    realized: round2(totalRealized),
    commission: round2(totalCommission),
    byCurrency: windows.length ? byCurrency : null,
    mixedCurrency: windows.length > 1,
    lastFillAt: fills.length ? fills[fills.length - 1].at : null,
  }
}

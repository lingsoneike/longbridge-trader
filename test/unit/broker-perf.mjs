// White-box checks for lib/broker-perf.js — FIFO P&L replay of broker orders.
//
// test/modes.mjs already covers one round trip, a losing exit, a partial fill,
// a short sell-first, unfilled/out-of-window orders, two currencies +
// mixedCurrency, and currencyOf. These checks fill the edges the panel relies
// on when real account history is messy: side aliases, which price/time field
// wins, window boundaries, fee precedence, FIFO stacking across several lots,
// zero/negligible P&L, rounding, and the empty account shape.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  brokerFillsFromOrders,
  brokerPerformanceFromOrders,
  matchFills,
} from '../../lib/broker-perf.js'

const s = suite('broker-perf')
const DAY = 86_400_000
const NOW = Date.UTC(2026, 10, 20, 8, 0, 0)

function order(over = {}) {
  return {
    symbol: '700.HK',
    side: 1,
    executedQuantity: 100,
    executedPrice: 10,
    executedAt: NOW - DAY,
    ...over,
  }
}

s.test('side accepts both vendor integers and string aliases, and skips anything else', () => {
  for (const side of [2, 'Sell', 'sell']) {
    assert.equal(brokerFillsFromOrders([order({ side })], { now: NOW })[0].side, 'Sell', String(side))
  }
  for (const side of [1, 'Buy', 'buy']) {
    assert.equal(brokerFillsFromOrders([order({ side })], { now: NOW })[0].side, 'Buy', String(side))
  }
  for (const side of [3, 'SELL', 'sell ', '2', null, undefined]) {
    assert.deepEqual(brokerFillsFromOrders([order({ side })], { now: NOW }), [], String(side))
  }
})

s.test('non-array order input yields the empty-account shape', () => {
  for (const orders of [null, undefined, {}, 'nope', 42]) {
    const stats = brokerPerformanceFromOrders(orders, { now: NOW })
    assert.deepEqual(stats, {
      source: 'broker',
      basis: 'available-history-fifo',
      days: 90,
      fills: 0,
      closes: 0,
      wins: 0,
      losses: 0,
      winRate: null,
      realized: 0,
      commission: 0,
      byCurrency: null,
      mixedCurrency: false,
      lastFillAt: null,
    })
  }
  assert.equal(brokerPerformanceFromOrders([], { days: 7, now: NOW }).days, 7)
})

s.test('quantity, side and price gates reject orders that never traded', () => {
  const skip = (over) => assert.deepEqual(brokerFillsFromOrders([order(over)], { now: NOW }), [], JSON.stringify(over))
  skip({ executedQuantity: 0 })
  skip({ executedQuantity: -5 })
  skip({ executedQuantity: undefined })
  skip({ executedQuantity: 'abc' })
  skip({ executedPrice: undefined })
  skip({ executedPrice: 0 })
  skip({ executedPrice: -1 })
  skip({ executedPrice: 'abc' })
  skip({ executedPrice: null, avgPrice: undefined })
  // A zero executedPrice means "not reported yet"; the fill price falls back
  // to avgPrice instead of dropping an order that actually traded.
  assert.equal(brokerFillsFromOrders([order({ executedPrice: 0, avgPrice: 50 })], { now: NOW })[0].price, 50)
  assert.equal(brokerFillsFromOrders([order({ executedPrice: undefined, avgPrice: 50 })], { now: NOW })[0].price, 50)
  // But an order with no usable price at all still has to be skipped.
  skip({ executedPrice: 0, avgPrice: 0 })
  skip({ executedPrice: 'abc', avgPrice: -1 })
})

s.test('timeOf picks executedAt, then updatedAt, then submittedAt', () => {
  const at = (over) => brokerFillsFromOrders([order({ executedAt: undefined, ...over })], { now: NOW })[0]?.at
  const t1 = NOW - 3 * DAY
  const t2 = NOW - 2 * DAY
  const t3 = NOW - DAY
  assert.equal(at({ executedAt: t1, updatedAt: t2, submittedAt: t3 }), t1)
  assert.equal(at({ updatedAt: t2, submittedAt: t3 }), t2)
  assert.equal(at({ submittedAt: t3 }), t3)
  // A present-but-empty executedAt falls through to the next usable stamp.
  assert.equal(at({ executedAt: '', updatedAt: t2 }), t2)
  assert.equal(at({ executedAt: 'not-a-date', updatedAt: t2 }), t2)
  // Unusable timestamps cancel the fill instead of defaulting to "now".
  for (const bad of [null, 0, -1, 'not-a-date', NaN]) {
    assert.equal(at({ executedAt: bad }), undefined, String(bad))
  }
})

s.test('the 90-day window is closed on both ends and open one day into the future', () => {
  const days = 90
  const since = NOW - days * DAY
  const kept = [
    since, // exactly at the start of the window
    NOW, // now
    NOW + DAY, // one day of clock skew is tolerated
  ]
  for (const time of kept) {
    assert.equal(brokerFillsFromOrders([order({ executedAt: time })], { days, now: NOW }).length, 1, String(time))
  }
  const dropped = [since - 1, NOW + DAY + 1]
  for (const time of dropped) {
    assert.equal(brokerFillsFromOrders([order({ executedAt: time })], { days, now: NOW }).length, 0, String(time))
  }
})

s.test('fee precedence is feesTotal > fees.total > commission, and only positive numbers count', () => {
  const fee = (over) => brokerFillsFromOrders([order(over)], { now: NOW })[0].fee
  assert.equal(fee({ feesTotal: 1.5, fees: { total: 2 }, commission: 3 }), 1.5)
  assert.equal(fee({ feesTotal: '1.5', fees: { total: 2 }, commission: 3 }), 1.5)
  // Zero/invalid/negative upper fields fall through to the next source.
  assert.equal(fee({ feesTotal: 0, fees: { total: 2 } }), 2)
  assert.equal(fee({ feesTotal: -1, fees: { total: 0 } }), 0)
  assert.equal(fee({ feesTotal: 'x', fees: { total: '0.25' }, commission: 9 }), 0.25)
  assert.equal(fee({ feesTotal: 0, fees: { total: 0 }, commission: '0.75' }), 0.75)
  assert.equal(fee({}), 0)
  assert.equal(fee({ commission: undefined }), 0)
})

s.test('fills carry an uppercase trimmed symbol and the order currency, sorted by time', () => {
  const orders = [
    order({ symbol: '  aapl.us ', executedAt: NOW - DAY, currency: 'USD' }),
    order({ executedAt: NOW - 5 * DAY }),
    order({ executedAt: NOW - 2 * DAY, currency: 'USD' }),
  ]
  const fills = brokerFillsFromOrders(orders, { now: NOW })
  assert.deepEqual(fills.map((fill) => fill.at), [NOW - 5 * DAY, NOW - 2 * DAY, NOW - DAY])
  assert.equal(fills[2].symbol, 'AAPL.US')
  assert.equal(fills[2].currency, 'USD')
  assert.equal(fills[0].currency, null)
})

s.test('matchFills consumes lots FIFO and books each close against its own lot', () => {
  const closes = matchFills([
    { symbol: 'X', side: 'Buy', quantity: 10, price: 10, at: 1, currency: 'HKD' },
    { symbol: 'X', side: 'Buy', quantity: 10, price: 20, at: 2, currency: 'HKD' },
    { symbol: 'X', side: 'Sell', quantity: 15, price: 30, at: 3, currency: 'HKD' },
  ])
  assert.equal(closes.length, 2)
  assert.deepEqual(
    closes.map((close) => ({ side: close.side, quantity: close.quantity, entry: close.entry, exit: close.exit, realized: close.realized, at: close.at })),
    [
      { side: 'long', quantity: 10, entry: 10, exit: 30, realized: 200, at: 3 },
      { side: 'long', quantity: 5, entry: 20, exit: 30, realized: 50, at: 3 },
    ],
  )
  assert.equal(closes[0].symbol, 'X')
  assert.equal(closes[0].currency, 'HKD')
})

s.test('matchFills stacks same-side fills instead of netting them against each other', () => {
  const closes = matchFills([
    { symbol: 'X', side: 'Buy', quantity: 1, price: 10, at: 1 },
    { symbol: 'X', side: 'Buy', quantity: 1, price: 12, at: 2 },
    { symbol: 'X', side: 'Sell', quantity: 1, price: 15, at: 3 },
  ])
  assert.equal(closes.length, 1)
  assert.equal(closes[0].entry, 10) // FIFO: the first lot closes first
  assert.equal(closes[0].realized, 5)
})

s.test('matchFills handles a short lot: partial cover, then the remainder becomes long', () => {
  const closes = matchFills([
    { symbol: 'S', side: 'Sell', quantity: 10, price: 20, at: 1 },
    { symbol: 'S', side: 'Buy', quantity: 4, price: 15, at: 2 },
    { symbol: 'S', side: 'Buy', quantity: 10, price: 25, at: 3 },
    { symbol: 'S', side: 'Sell', quantity: 4, price: 30, at: 4 },
  ])
  assert.equal(closes.length, 3)
  assert.deepEqual(
    closes.map((close) => ({ side: close.side, quantity: close.quantity, entry: close.entry, exit: close.exit, realized: close.realized })),
    [
      { side: 'short', quantity: 4, entry: 20, exit: 15, realized: 20 },
      { side: 'short', quantity: 6, entry: 20, exit: 25, realized: -30 },
      { side: 'long', quantity: 4, entry: 25, exit: 30, realized: 20 },
    ],
  )
})

s.test('matchFills ignores negligible quantities and books a zero-P&L close as neither win nor loss', () => {
  assert.deepEqual(matchFills([]), [])
  assert.deepEqual(matchFills([{ symbol: 'X', side: 'Buy', quantity: 1e-10, price: 10, at: 1 }]), [])
  const flat = matchFills([
    { symbol: 'X', side: 'Buy', quantity: 100, price: 10, at: 1 },
    { symbol: 'X', side: 'Sell', quantity: 100, price: 10, at: 2 },
  ])
  assert.equal(flat.length, 1)
  assert.equal(flat[0].realized, 0)
  const stats = brokerPerformanceFromOrders(
    [
      order({ executedQuantity: 100, executedPrice: 10, executedAt: NOW - 2 * DAY }),
      order({ side: 2, executedQuantity: 100, executedPrice: 10, executedAt: NOW - DAY }),
    ],
    { now: NOW },
  )
  assert.equal(stats.closes, 1)
  assert.equal(stats.wins, 0)
  assert.equal(stats.losses, 0)
  assert.equal(stats.winRate, 0) // one close, zero wins
})

s.test('a sub-cent loss rounds to 0 but still counts as a loss', () => {
  const stats = brokerPerformanceFromOrders(
    [
      order({ executedQuantity: 1000, executedPrice: 100, executedAt: NOW - 2 * DAY }),
      order({ side: 2, executedQuantity: 1000, executedPrice: 99.999999, executedAt: NOW - DAY }),
    ],
    { now: NOW },
  )
  assert.equal(stats.losses, 1)
  assert.equal(stats.wins, 0)
  assert.equal(stats.realized, 0) // round2 must not return -0
  assert.equal(Object.is(stats.realized, -0), false)
  assert.equal(stats.byCurrency.HKD.realized, 0)
  assert.equal(stats.byCurrency.HKD.losses, 1)
})

s.test('reported realized is gross of fees; commission is summed and rounded separately', () => {
  const stats = brokerPerformanceFromOrders(
    [
      order({ executedQuantity: 10, executedPrice: 10, executedAt: NOW - 2 * DAY, feesTotal: 0.1 }),
      order({ side: 2, executedQuantity: 10, executedPrice: 11, executedAt: NOW - DAY, commission: 0.2 }),
    ],
    { now: NOW },
  )
  assert.equal(stats.realized, 10)
  assert.equal(stats.commission, 0.3)
  assert.equal(stats.byCurrency.HKD.commission, 0.3)
  assert.equal(stats.byCurrency.HKD.fills, 2)
  assert.equal(stats.byCurrency.HKD.closes, 1)
})

s.test('currency buckets come from each fill, else currencyOf(symbol), else HKD', () => {
  const orders = [
    order({ symbol: '700.HK', executedAt: NOW - 3 * DAY }), // no currency -> currencyOf -> HKD
    order({ symbol: 'AAPL.US', executedAt: NOW - 2 * DAY }), // no currency -> currencyOf -> USD
    order({ symbol: 'AAPL.US', side: 2, executedAt: NOW - DAY, currency: 'USD' }), // explicit USD
  ]
  const stats = brokerPerformanceFromOrders(orders, { now: NOW, currencyOf: (symbol) => (symbol.endsWith('.US') ? 'USD' : 'HKD') })
  assert.deepEqual(Object.keys(stats.byCurrency), ['HKD', 'USD'])
  assert.equal(stats.byCurrency.HKD.fills, 1)
  assert.equal(stats.byCurrency.USD.fills, 2)
  assert.equal(stats.byCurrency.USD.closes, 1) // the close lands in the closing fill's bucket
  assert.equal(stats.mixedCurrency, true)
  // Default currencyOf buckets everything under HKD when orders omit currency.
  const defaults = brokerPerformanceFromOrders([order({ symbol: '700.HK' })], { now: NOW })
  assert.deepEqual(Object.keys(defaults.byCurrency), ['HKD'])
  assert.equal(defaults.mixedCurrency, false)
})

s.test('winRate is wins over closes and lastFillAt is the newest fill, not the last input', () => {
  const stats = brokerPerformanceFromOrders(
    [
      // Input order deliberately not chronological.
      order({ side: 2, executedQuantity: 1, executedPrice: 12, executedAt: NOW - 1 * DAY }),
      order({ side: 2, executedQuantity: 1, executedPrice: 9, executedAt: NOW - 2 * DAY }),
      order({ executedQuantity: 2, executedPrice: 10, executedAt: NOW - 3 * DAY }),
      order({ side: 2, executedQuantity: 1, executedPrice: 11, executedAt: NOW - 4 * DAY }),
    ],
    { now: NOW },
  )
  // Buy 2@10 closes against sells 1@9 (-1) first, then 1@11 (+1); the extra
  // sell 1@12 opens a short (no close).
  assert.equal(stats.closes, 2)
  assert.equal(stats.wins, 1)
  assert.equal(stats.losses, 1)
  assert.equal(stats.winRate, 0.5)
  assert.equal(stats.realized, 0)
  assert.equal(stats.lastFillAt, NOW - DAY)
})

s.test('an account with only opening fills reports fills but no performance verdict', () => {
  const stats = brokerPerformanceFromOrders([order({ executedAt: NOW - DAY, feesTotal: 5 })], { now: NOW })
  assert.equal(stats.fills, 1)
  assert.equal(stats.closes, 0)
  assert.equal(stats.winRate, null)
  assert.equal(stats.realized, 0)
  assert.equal(stats.commission, 5)
  assert.equal(stats.byCurrency.HKD.fills, 1)
  assert.equal(stats.byCurrency.HKD.closes, 0)
})

s.test('available opening lots seed FIFO without adding old fills or fees to window totals', () => {
  const oldBuy = order({ executedQuantity: 1, executedPrice: 100, feesTotal: 7, executedAt: NOW - 120 * DAY })
  const sell = order({ side: 2, executedQuantity: 1, executedPrice: 120, feesTotal: 1, executedAt: NOW - 2 * DAY })
  const reentry = order({ executedQuantity: 1, executedPrice: 110, feesTotal: 2, executedAt: NOW - DAY })
  const stats = brokerPerformanceFromOrders([sell, reentry, oldBuy], { days: 90, now: NOW })
  assert.equal(stats.fills, 2)
  assert.equal(stats.closes, 1)
  assert.equal(stats.realized, 20)
  assert.equal(stats.commission, 3)
  assert.equal(stats.basis, 'available-history-fifo')
})

await s.run()

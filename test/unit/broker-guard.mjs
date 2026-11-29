// White-box checks for lib/broker-guard.js — broker positions through the exit scan.
//
// test/modes.mjs already covers one stop loss, one take profit, a healthy
// position, and a position with no cost being skipped. These checks fill the
// adapter edges: malformed position lists, symbol/quantity/cost coercion,
// NO_ENTRY_PRICE vs NO_QUOTE skip reasons, exact threshold boundaries, disabled
// thresholds, duplicate symbols, and the fact that MAX_HOLD is intentionally
// never evaluated for a broker account.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { brokerGuardRows } from '../../lib/broker-guard.js'

const s = suite('broker-guard')

function position(over = {}) {
  return { symbol: '700.HK', quantity: 100, avgCost: 100, ...over }
}

function scanAll(positions, priceMap, options = {}) {
  return brokerGuardRows(positions, { priceMap, ...options })
}

s.test('non-array or empty positions scan to nothing', () => {
  for (const positions of [null, undefined, {}, 'nope', 7, []]) {
    assert.deepEqual(brokerGuardRows(positions), { rows: [], skipped: [] })
  }
})

s.test('positions without a usable symbol or positive quantity are dropped silently', () => {
  const positions = [
    { symbol: '', quantity: 100, avgCost: 100 },
    { symbol: '   ', quantity: 100, avgCost: 100 },
    { quantity: 100, avgCost: 100 },
    { symbol: '700.HK', quantity: 0, avgCost: 100 },
    { symbol: '700.HK', quantity: -1, avgCost: 100 },
    { symbol: '700.HK', quantity: 'abc', avgCost: 100 },
    { symbol: '700.HK', avgCost: 100 },
    null,
    undefined,
  ]
  const result = scanAll(positions, { '700.HK': { lastDone: 50 } })
  // Not an exit candidate and not a skipped one: there is no position to explain.
  assert.deepEqual(result, { rows: [], skipped: [] })
})

s.test('symbol and quantity are normalised before the scan', () => {
  const result = scanAll([position({ symbol: '  aapl.us  ', quantity: '100' })], { 'AAPL.US': { lastDone: 90 } })
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0].symbol, 'AAPL.US')
  assert.equal(result.rows[0].quantity, 100)
})

s.test('a missing cost is reported as NO_ENTRY_PRICE, not silently ignored', () => {
  const result = scanAll([position({ avgCost: undefined })], { '700.HK': { lastDone: 50 } })
  assert.deepEqual(result.rows, [])
  assert.deepEqual(result.skipped, [{ symbol: '700.HK', side: 'long', pipelineId: null, reason: 'NO_ENTRY_PRICE' }])
})

s.test('costPrice is the fallback when avgCost is absent; non-positive costs are unusable', () => {
  // undefined/null avgCost fall through to costPrice and the position is scanned.
  const viaUndefined = scanAll([position({ avgCost: undefined, costPrice: 50 })], { '700.HK': { lastDone: 20 } })
  assert.equal(viaUndefined.rows.length, 1)
  assert.equal(viaUndefined.rows[0].avgCost, 50)
  const fallback = scanAll([position({ avgCost: null, costPrice: 100 })], { '700.HK': { lastDone: 80 } })
  assert.equal(fallback.rows.length, 1)
  assert.equal(fallback.rows[0].avgCost, 100)

  // avgCost 0 is a *present* value, so it wins over costPrice and then counts as
  // unusable: the position is skipped even though costPrice was valid.
  const zero = scanAll([position({ avgCost: 0, costPrice: 100 })], { '700.HK': { lastDone: 80 }, '9988.HK': { lastDone: 80 } })
  assert.deepEqual(zero.rows, [])
  assert.equal(zero.skipped[0].reason, 'NO_ENTRY_PRICE')

  for (const avgCost of [-5, 'abc', NaN, Infinity]) {
    assert.equal(scanAll([position({ avgCost })], { '700.HK': { lastDone: 80 } }).skipped[0].reason, 'NO_ENTRY_PRICE', String(avgCost))
  }
  // Numeric strings are accepted.
  assert.equal(scanAll([position({ avgCost: '100' })], { '700.HK': { lastDone: 80 } }).rows[0].avgCost, 100)
})

s.test('an unpriced position is reported as NO_QUOTE with the symbol normalised', () => {
  const cases = [undefined, { lastDone: 0 }, { lastDone: -1 }, { lastDone: 'abc' }, { lastDone: null }, { lastDone: Infinity }]
  for (const quote of cases) {
    const priceMap = quote === undefined ? {} : { '700.HK': quote }
    const result = scanAll([position()], priceMap)
    assert.deepEqual(result.rows, [], JSON.stringify(quote))
    assert.deepEqual(result.skipped, [{ symbol: '700.HK', side: 'long', pipelineId: null, reason: 'NO_QUOTE' }], JSON.stringify(quote))
  }
  // A numeric string is a usable quote.
  assert.equal(scanAll([position()], { '700.HK': { lastDone: '92' } }).rows[0].last, 92)
  // The lookup is by normalised symbol, so a lowercase price key misses.
  assert.equal(scanAll([position()], { '700.hk': { lastDone: 92 } }).skipped[0].reason, 'NO_QUOTE')
})

s.test('stop loss triggers at exactly -8% and stays quiet just above it', () => {
  const atBoundary = scanAll([position()], { '700.HK': { lastDone: 92 } })
  assert.equal(atBoundary.rows.length, 1)
  assert.deepEqual(atBoundary.rows[0].triggers, ['STOP_LOSS'])
  assert.equal(atBoundary.rows[0].pnlPct, -0.08)
  assert.equal(atBoundary.rows[0].last, 92)
  assert.equal(atBoundary.rows[0].avgCost, 100)
  assert.equal(atBoundary.rows[0].side, 'long')
  assert.equal(atBoundary.rows[0].pool, 'unassigned') // broker rows are not pool-attributed
  assert.equal(atBoundary.rows[0].pipelineId, null)
  assert.equal(atBoundary.rows[0].holdDays, null)
  assert.equal(atBoundary.skipped.length, 0)

  assert.deepEqual(scanAll([position()], { '700.HK': { lastDone: 92.01 } }), { rows: [], skipped: [] })
  assert.equal(scanAll([position()], { '700.HK': { lastDone: 91.99 } }).rows.length, 1)
})

s.test('take profit triggers at exactly +20% and stays quiet just below it', () => {
  const atBoundary = scanAll([position()], { '700.HK': { lastDone: 120 } })
  assert.equal(atBoundary.rows.length, 1)
  assert.deepEqual(atBoundary.rows[0].triggers, ['TAKE_PROFIT'])
  assert.equal(atBoundary.rows[0].pnlPct, 0.2)
  assert.deepEqual(scanAll([position()], { '700.HK': { lastDone: 119.99 } }), { rows: [], skipped: [] })
  assert.equal(scanAll([position()], { '700.HK': { lastDone: 120.01 } }).rows.length, 1)
})

s.test('custom thresholds replace the defaults', () => {
  // -8% would trip the default stop, but not a -50% stop.
  assert.deepEqual(scanAll([position()], { '700.HK': { lastDone: 92 } }, { stopLossPct: -0.5, takeProfitPct: 0.2 }), { rows: [], skipped: [] })
  // +20% would trip the default take profit, but not a +50% target.
  assert.deepEqual(scanAll([position()], { '700.HK': { lastDone: 120 } }, { stopLossPct: -0.08, takeProfitPct: 0.5 }), { rows: [], skipped: [] })
})

s.test('non-positive / non-finite thresholds disable that rule instead of mis-firing', () => {
  const priceMap = { '700.HK': { lastDone: 50 } } // a -50% crash
  for (const stopLossPct of [0, 0.1, NaN, Infinity, -Infinity]) {
    const result = scanAll([position()], priceMap, { stopLossPct, takeProfitPct: 0.2 })
    assert.deepEqual(result, { rows: [], skipped: [] }, String(stopLossPct))
  }
  const spiked = { '700.HK': { lastDone: 200 } } // +100%
  for (const takeProfitPct of [0, -0.2, NaN, Infinity]) {
    const result = scanAll([position()], spiked, { stopLossPct: -0.08, takeProfitPct })
    assert.deepEqual(result, { rows: [], skipped: [] }, String(takeProfitPct))
  }
})

s.test('MAX_HOLD is never evaluated because the broker does not report an open date', () => {
  // Even a position that would be ancient if openedAt existed carries none.
  const result = scanAll([position({ openedAt: '2000-01-01T00:00:00.000Z' })], { '700.HK': { lastDone: 95 } })
  assert.deepEqual(result, { rows: [], skipped: [] })
  const triggered = scanAll([position({ openedAt: '2000-01-01T00:00:00.000Z' })], { '700.HK': { lastDone: 50 } })
  assert.equal(triggered.rows.length, 1)
  assert.equal(triggered.rows[0].holdDays, null)
  assert.deepEqual(triggered.rows[0].triggers, ['STOP_LOSS']) // never MAX_HOLD
})

s.test('a mixed book reports rows and skipped positions separately', () => {
  const positions = [
    position({ symbol: '700.HK', avgCost: 100 }), // -20% -> stop loss
    position({ symbol: '9988.HK', avgCost: 100 }), // +25% -> take profit
    position({ symbol: '0005.HK', avgCost: 100 }), // -2% -> healthy
    position({ symbol: 'NVDA.US' }), // no price -> NO_QUOTE
    position({ symbol: 'TSLA.US', avgCost: undefined }), // no cost -> NO_ENTRY_PRICE
  ]
  const result = scanAll(positions, {
    '700.HK': { lastDone: 80 },
    '9988.HK': { lastDone: 125 },
    '0005.HK': { lastDone: 98 },
  })
  assert.deepEqual(result.rows.map((row) => row.symbol), ['700.HK', '9988.HK'])
  assert.deepEqual(result.rows.map((row) => row.triggers), [['STOP_LOSS'], ['TAKE_PROFIT']])
  assert.deepEqual(result.skipped, [
    { symbol: 'NVDA.US', side: 'long', pipelineId: null, reason: 'NO_QUOTE' },
    { symbol: 'TSLA.US', side: 'long', pipelineId: null, reason: 'NO_ENTRY_PRICE' },
  ])
})

s.test('duplicate symbols collapse to the last position (map keyed by symbol)', () => {
  const result = scanAll(
    [position({ symbol: '700.HK', avgCost: 100 }), position({ symbol: '700.HK', avgCost: 200 })],
    { '700.HK': { lastDone: 100 } },
  )
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0].avgCost, 200) // the later object overwrote the earlier one
})

await s.run()

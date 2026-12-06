// White-box unit tests for lib/paper.js (local paper-trading ledger).
//
// Expectations are built two ways:
//   * hard-coded contract numbers for the common cases (fills, fees, cost basis),
//   * the same pure helpers the ledger composes (roundToTick/applySlippage/estimateFees)
//     when a scenario has too many legs to hand-compute, so a failure still names
//     the ledger field rather than a copied constant.
// The ledger never touches the network; order paths are driven with an explicit
// `session` so the tests do not depend on the wall clock.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import {
  PaperLedger,
  POOL_IDS,
  SHORT_MARGIN_RATIO,
  currencyOf,
  estimateCommission,
  normalizePool,
  tierShares,
} from '../../lib/paper.js'
import { applySlippage, estimateFees } from '../../lib/costs.js'
import { roundToTick } from '../../lib/market.js'

const s = suite('paper')

// Wednesday 2026-11-26 10:00 Asia/Hong_Kong: mid-morning for HK/CN, pre-market US.
const NOW = new Date('2026-11-26T02:00:00.000Z')
const HK_OPEN = { market: 'HK', open: true, session: 'open', reason: null }
const HK_CLOSED = { market: 'HK', open: false, session: 'closed', reason: '周末休市' }
const US_OPEN = { market: 'US', open: true, session: 'open', reason: null }
const CN_OPEN = { market: 'CN', open: true, session: 'open', reason: null }
const MARKETS = { HKD: 'HK', USD: 'US', CNH: 'CN' }

let ledgerCounter = 0

function makeLedger(dir, cash) {
  return new PaperLedger(join(dir, `paper-${(ledgerCounter += 1)}.json`), cash)
}

function near(actual, expected, eps = 1e-6) {
  assert.equal(typeof actual, 'number', `expected a number, got ${typeof actual}`)
  assert.ok(Number.isFinite(actual), `expected a finite number, got ${actual}`)
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} is not within ${eps} of ${expected}`)
}

/** Fill price the ledger should produce for an immediately-executed order. */
function fillPrice(market, last, side, limit, bps = 5) {
  const slipped = roundToTick(market, applySlippage(last, { side, bps }))
  if (limit === undefined) return slipped
  return side === 'Buy' ? Math.min(limit, slipped) : Math.max(limit, slipped)
}

function fee(market, side, quantity, price) {
  return estimateFees({ market, side, quantity, price })
}

/** Place a resting HK limit order (limit below last for a buy, above for a sell). */
function resting(ledger, { symbol = '700.HK', side = 'Buy', quantity = 100, price = 99, lastDone = 100, ...rest } = {}) {
  const res = ledger.place({
    symbol,
    side,
    quantity,
    orderType: 'LO',
    price,
    quote: { lastDone },
    now: NOW,
    session: HK_OPEN,
    ...rest,
  })
  assert.equal(res.ok, true, res.message)
  assert.equal(res.order.status, 'New', `expected a resting order, got ${res.order.status}`)
  return res.order
}

function openShort(ledger, { symbol = '700.HK', quantity = 100, lastDone = 100, price = 99, session = HK_OPEN, ...rest } = {}) {
  const res = ledger.place({
    symbol,
    side: 'Sell',
    quantity,
    orderType: 'LO',
    price,
    quote: { lastDone },
    now: NOW,
    session,
    allowShort: true,
    pool: 'short',
    ...rest,
  })
  assert.equal(res.ok, true, res.message)
  return res
}

// ---------------------------------------------------------------------------
// Exported constants and pure helpers
// ---------------------------------------------------------------------------

s.test('exports: SHORT_MARGIN_RATIO and POOL_IDS', () => {
  assert.equal(SHORT_MARGIN_RATIO, 0.5)
  assert.deepEqual(POOL_IDS, ['short', 'long', 'unassigned'])
})

s.test('currencyOf: suffix mapping and USD fallback', () => {
  assert.equal(currencyOf('700.HK'), 'HKD')
  assert.equal(currencyOf('aapl.us'), 'USD')
  assert.equal(currencyOf('600519.SH'), 'CNH')
  assert.equal(currencyOf('000001.SZ'), 'CNH')
  assert.equal(currencyOf('AAPL'), 'USD')
  assert.equal(currencyOf(1), 'USD')
  assert.equal(currencyOf(''), 'USD')
  assert.equal(currencyOf(null), 'USD')
  assert.equal(currencyOf(undefined), 'USD')
})

s.test('estimateCommission: HK/US/CN minimums and rates', () => {
  // HK: 0.03% with a 3 HKD floor.
  assert.equal(estimateCommission(1000), 3)
  assert.equal(estimateCommission(100000), 30)
  assert.equal(estimateCommission(100000, 'HKD'), 30)
  // US: 0.05% with a 1 USD floor.
  assert.equal(estimateCommission(1000, 'US'), 1)
  assert.equal(estimateCommission(100000, 'US'), 50)
  // CN: 0.025% with a 5 CNH floor.
  assert.equal(estimateCommission(1000, 'CN'), 5)
  assert.equal(estimateCommission(100000, 'CN'), 25)
  // Invalid/zero notional books nothing; the sign is discarded (Math.abs inside).
  assert.equal(estimateCommission(0), 0)
  assert.equal(estimateCommission(-500), 3)
  assert.equal(estimateCommission('nope'), 0)
  assert.equal(estimateCommission(null), 0)
})

s.test('normalizePool: canonical ids only', () => {
  assert.equal(normalizePool('short'), 'short')
  assert.equal(normalizePool(' LONG '), 'long')
  assert.equal(normalizePool('Long'), 'long')
  assert.equal(normalizePool('unassigned'), 'unassigned')
  assert.equal(normalizePool('hedge'), 'unassigned')
  assert.equal(normalizePool(123), 'unassigned')
  assert.equal(normalizePool(null), 'unassigned')
})

s.test('tierShares: filtered tierQty, then evidenceTier, then none', () => {
  assert.deepEqual(tierShares({ tierQty: { filing: 5, none: 0, tiny: 1e-10 }, quantity: 5 }), { filing: 5 })
  // An all-empty tierQty falls back to the single evidence tier.
  assert.deepEqual(tierShares({ tierQty: { zero: 0 }, evidenceTier: 'wire', quantity: 7 }), { wire: 7 })
  assert.deepEqual(tierShares({ quantity: 10 }), { none: 10 })
  assert.deepEqual(tierShares({ quantity: 3, evidenceTier: 'filing' }), { filing: 3 })
})

// ---------------------------------------------------------------------------
// Construction, persistence and migration
// ---------------------------------------------------------------------------

s.test('constructor: a new file starts from configured capital and writes v3 JSON', () => {
  const dir = s.dir()
  const file = join(dir, 'nested', 'paper.json')
  assert.equal(existsSync(file), false)
  const ledger = new PaperLedger(file, { HKD: 5000 })
  assert.equal(ledger.file, file)
  assert.equal(ledger.state.version, 3)
  assert.equal(ledger.state.seq, 0)
  assert.equal(ledger.state.orders.length, 0)
  assert.deepEqual(ledger.state.cash, { HKD: 5000, USD: 100000, CNH: 500000 })
  assert.equal(ledger.migratedFrom, null)
  assert.equal(existsSync(file), true)
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(raw.version, 3)
  assert.equal(raw.cash.HKD, 5000)
  assert.deepEqual(raw.positions, {})
  assert.deepEqual(raw.shorts, {})
})

s.test('constructor: reloading the file restores cash, positions and sequence', () => {
  const dir = s.dir()
  const file = join(dir, 'paper.json')
  const first = new PaperLedger(file)
  const res = first.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, true)
  const reloaded = new PaperLedger(file)
  assert.equal(reloaded.migratedFrom, null)
  near(reloaded.state.cash.HKD, first.state.cash.HKD)
  assert.deepEqual(reloaded.state.cash, first.state.cash)
  assert.equal(reloaded.state.seq, first.state.seq)
  assert.equal(reloaded.state.orders.length, 1)
  assert.equal(reloaded.state.orders[0].id, res.order.id)
  assert.equal(reloaded.state.orders[0].status, 'Filled')
  assert.equal(reloaded.state.positions['700.HK'].quantity, 100)
  near(reloaded.state.positions['700.HK'].avgCost, first.state.positions['700.HK'].avgCost)
})

s.test('constructor: a corrupt file is renamed and the book starts from configured cash', () => {
  const dir = s.dir()
  const file = join(dir, 'paper.json')
  writeFileSync(file, '{ this is not json')
  const ledger = new PaperLedger(file, { HKD: 777 })
  assert.ok(ledger.recovered, 'expected the corrupt file to be kept')
  assert.match(ledger.recovered, /\.corrupt-/)
  assert.equal(existsSync(ledger.recovered), true)
  assert.equal(readFileSync(ledger.recovered, 'utf8'), '{ this is not json')
  assert.equal(existsSync(file), false)
  assert.equal(ledger.migratedFrom, null)
  assert.equal(ledger.cashOf('HKD'), 777)
  assert.equal(ledger.cashOf('USD'), 100000)
})

s.test('constructor: literal null JSON is treated like a fresh book', () => {
  const dir = s.dir()
  const file = join(dir, 'paper.json')
  writeFileSync(file, 'null')
  const ledger = new PaperLedger(file, { HKD: 1234 })
  assert.equal(ledger.migratedFrom, null)
  assert.equal(ledger.cashOf('HKD'), 1234)
  assert.equal(ledger.state.orders.length, 0)
})

s.test('constructor: v2 ledger migrates version, pools, shorts and adjustments', () => {
  const file = s.json('v2.json', {
    version: 2,
    cash: { HKD: 123, USD: 5 },
    realized: { long: 5 },
    positions: {
      '700.HK': { symbol: '700.HK', currency: 'HKD', quantity: 10, avgCost: 20, pool: null },
      '5.HK': { symbol: '5.HK', currency: 'HKD', quantity: 5, avgCost: 40, evidenceTier: 'media' },
    },
    orders: [{ id: 'P000009', symbol: '700.HK', side: 'Buy', status: 'Filled', quantity: 10, filledQuantity: 10 }],
  })
  const ledger = new PaperLedger(file)
  assert.equal(ledger.migratedFrom, 2)
  assert.equal(ledger.state.version, 3)
  assert.deepEqual(ledger.state.realized, { short: 0, long: 5, unassigned: 0 })
  assert.deepEqual(ledger.state.shorts, {})
  assert.deepEqual(ledger.state.adjustments, [])
  assert.equal(ledger.state.orders[0].pool, 'unassigned')
  const held = ledger.state.positions['700.HK']
  assert.equal(held.pool, 'unassigned')
  assert.equal(held.book, 'paper')
  assert.deepEqual(held.tierQty, { none: 10 })
  // No fills exist for 5.HK, so its tier split falls back to the declared tier.
  const orphan = ledger.state.positions['5.HK']
  assert.equal(orphan.pool, 'unassigned')
  assert.deepEqual(orphan.tierQty, { media: 5 })
  // A v2 fixture that omitted a currency leaves it at 0 rather than backfilled.
  assert.equal(ledger.cashOf('HKD'), 123)
  assert.equal(ledger.cashOf('USD'), 5)
  assert.equal(ledger.cashOf('CNH'), 0)
})

s.test('constructor: v1 ledger folds position realizedPnl and backfills attribution', () => {
  const file = s.json('v1.json', {
    version: 1,
    cash: { HKD: 123 },
    positions: {
      '700.HK': { symbol: '700.HK', currency: 'HKD', quantity: 50, avgCost: 10, realizedPnl: 12.5 },
    },
    orders: [
      {
        id: 'P000001',
        symbol: '700.HK',
        side: 'Buy',
        status: 'Filled',
        quantity: 100,
        filledQuantity: 100,
        filledAt: '2026-01-02T00:00:00.000Z',
        evidenceTier: 'filing',
        book: 'shadow',
        pipeline: 'PL000001',
      },
      {
        id: 'P000002',
        symbol: '700.HK',
        side: 'Buy',
        status: 'Filled',
        quantity: 50,
        filledQuantity: 50,
        filledAt: '2026-01-03T00:00:00.000Z',
      },
    ],
  })
  const ledger = new PaperLedger(file)
  assert.equal(ledger.migratedFrom, 1)
  assert.equal(ledger.state.realized.unassigned, 12.5)
  const held = ledger.state.positions['700.HK']
  assert.equal(held.pool, 'unassigned')
  assert.equal(held.book, 'shadow')
  assert.equal(held.openedAt, '2026-01-02T00:00:00.000Z')
  assert.equal(held.pipeline, 'PL000001')
  // 100 filing + 50 none shares scaled down to the surviving 50.
  near(held.tierQty.filing, 100 / 3)
  near(held.tierQty.none, 50 / 3)
  assert.equal(ledger.state.orders[0].pool, 'unassigned')
})

s.test('constructor: an unknown ledger version is not trusted', () => {
  const dir = s.dir()
  const file = join(dir, 'paper.json')
  writeFileSync(file, JSON.stringify({ version: 9, cash: { HKD: 1 } }))
  const ledger = new PaperLedger(file, { HKD: 555 })
  assert.equal(ledger.migratedFrom, null)
  assert.equal(ledger.cashOf('HKD'), 555)
  assert.equal(ledger.state.version, 3)
  // The unknown file is left untouched for inspection (not renamed, not overwritten).
  assert.equal(existsSync(file), true)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 9)
})

s.test('cashOf/cashTotalIn/positions/openOrders/reset', () => {
  const dir = s.dir()
  const file = join(dir, 'paper.json')
  const ledger = new PaperLedger(file, { HKD: 10000 })
  assert.equal(ledger.cashOf('HKD'), 10000)
  assert.equal(ledger.cashOf('JPY'), 0)
  assert.deepEqual(ledger.cashTotalIn('HKD'), { HKD: 10000 })
  // Filled orders are not open; zero-quantity positions are hidden.
  ledger.state.positions['ZERO.HK'] = { symbol: 'ZERO.HK', quantity: 0, currency: 'HKD', avgCost: 1 }
  assert.equal(ledger.positions().length, 0)
  assert.equal(ledger.openOrders().length, 0)
  const restingOrder = resting(ledger, { quantity: 10, price: 99, lastDone: 100 })
  assert.equal(ledger.openOrders().length, 1)
  assert.equal(ledger.openOrders('700.HK').length, 1)
  assert.equal(ledger.openOrders('AAPL.US').length, 0)
  assert.equal(ledger.openOrders()[0].id, restingOrder.id)
  // reset wipes positions/orders/cash and rewrites the file.
  ledger.reset()
  assert.deepEqual(ledger.state.cash, { HKD: 10000, USD: 100000, CNH: 500000 })
  assert.equal(ledger.state.positions['ZERO.HK'], undefined)
  assert.deepEqual(ledger.state.positions, {})
  assert.deepEqual(ledger.state.orders, [])
  assert.equal(ledger.state.seq, 0)
  assert.equal(ledger.openOrders().length, 0)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).seq, 0)
})

// ---------------------------------------------------------------------------
// place(): validation, fills, cost basis
// ---------------------------------------------------------------------------

s.test('place: rejects bad quantities without consuming an order id', () => {
  const ledger = makeLedger(s.dir())
  for (const quantity of [0, -5, 1.5, 'abc', null, '', NaN]) {
    const res = ledger.place({ symbol: '700.HK', side: 'Buy', quantity, orderType: 'LO', price: 100, now: NOW, session: HK_OPEN })
    assert.equal(res.ok, false, `quantity ${String(quantity)} should be rejected`)
    assert.equal(res.code, 'BAD_QUANTITY')
    assert.match(res.message, /正整数/)
  }
  assert.equal(ledger.state.seq, 0)
  assert.equal(ledger.state.orders.length, 0)
  assert.equal(ledger.state.cash.HKD, 1000000)
})

s.test('place: accepts a numeric string quantity and stores the integer', () => {
  const ledger = makeLedger(s.dir())
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: '10',
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, true, res.message)
  assert.equal(res.order.quantity, 10)
  assert.equal(typeof res.order.quantity, 'number')
  assert.equal(res.order.filledQuantity, 10)
})

s.test('place: HK buy fills at the slipped price with real fees and cost basis', () => {
  const ledger = makeLedger(s.dir())
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, true, res.message)
  const price = fillPrice('HK', 100, 'Buy', 101)
  assert.equal(price, 100)
  assert.equal(res.order.avgFillPrice, price)
  assert.equal(res.order.id, 'P000001')
  assert.equal(res.order.status, 'Filled')
  assert.equal(res.order.mode, 'paper')
  assert.equal(res.order.book, 'paper')
  assert.equal(res.order.role, 'unassigned')
  assert.equal(res.order.filledAt, NOW.toISOString())
  assert.deepEqual(res.order.evidenceIds, [])
  assert.equal(res.order.commission, 3)
  assert.equal(res.order.fees.commission, 3)
  assert.equal(res.order.fees.total, 15.85)
  assert.equal(res.order.notional, 10000)
  assert.match(res.message, /模拟成交/)
  near(ledger.state.cash.HKD, 1000000 - 10000 - 15.85)
  const position = ledger.state.positions['700.HK']
  assert.equal(position.quantity, 100)
  near(position.avgCost, 100.1585)
  assert.equal(position.pool, 'unassigned')
  assert.equal(position.pipeline, null)
  assert.equal(position.book, 'paper')
  assert.equal(position.openedAt, NOW.toISOString())
  assert.deepEqual(position.tierQty, { none: 100 })
  // Documented current behaviour (see report): an absent claimedConfidence is
  // counted as 0 by addConfidence instead of being ignored.
  assert.equal(position.confidenceAvg, 0)
  assert.equal(ledger.state.orders.length, 1)
})

s.test('place: limit price caps the slipped fill price', () => {
  const ledger = makeLedger(s.dir())
  const res = ledger.place({
    symbol: 'AAPL.US',
    side: 'Buy',
    quantity: 10,
    orderType: 'LO',
    price: 100.02,
    quote: { lastDone: 100 },
    now: NOW,
    session: US_OPEN,
  })
  assert.equal(res.ok, true, res.message)
  // Slipped price would be 100.05; the limit is better for the buyer.
  assert.equal(res.order.avgFillPrice, 100.02)
  near(res.order.notional, 1000.2)
  assert.equal(res.order.commission, 1)
  near(ledger.state.cash.USD, 100000 - 1000.2 - fee('US', 'Buy', 10, 100.02).total)
  near(ledger.state.positions['AAPL.US'].avgCost, (1000.2 + fee('US', 'Buy', 10, 100.02).total) / 10)
})

s.test('place: adding to a position weights the cost basis including fees', () => {
  const ledger = makeLedger(s.dir())
  const first = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(first.ok, true)
  const secondPrice = fillPrice('HK', 120, 'Buy', 121)
  const second = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 121,
    quote: { lastDone: 120 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(second.ok, true, second.message)
  assert.equal(second.order.avgFillPrice, secondPrice)
  const secondFee = fee('HK', 'Buy', 100, secondPrice)
  const expectedAvg = (first.order.avgFillPrice * 100 + secondPrice * 100 + first.order.fees.total + secondFee.total) / 200
  const position = ledger.state.positions['700.HK']
  assert.equal(position.quantity, 200)
  near(position.avgCost, expectedAvg)
  assert.deepEqual(position.tierQty, { none: 200 })
  assert.equal(ledger.state.orders.length, 2)
  assert.equal(ledger.state.orders[1].id, 'P000002')
})

s.test('place: MO fills at the slipped last price and refuses without a quote/session', () => {
  const ledger = makeLedger(s.dir())
  const price = fillPrice('US', 100, 'Buy')
  const res = ledger.place({
    symbol: 'AAPL.US',
    side: 'Buy',
    quantity: 10,
    orderType: 'MO',
    quote: { lastDone: 100 },
    now: NOW,
    session: US_OPEN,
  })
  assert.equal(res.ok, true, res.message)
  assert.equal(res.order.avgFillPrice, price)
  assert.equal(price, 100.05)
  assert.equal(res.order.limitPrice, null)
  near(res.order.notional, 1000.5)
  assert.equal(res.order.commission, 1)
  assert.equal(res.order.fees.total, 1)
  near(ledger.state.cash.USD, 100000 - 1000.5 - 1)

  const noQuote = ledger.place({
    symbol: 'AAPL.US',
    side: 'Buy',
    quantity: 10,
    orderType: 'MO',
    now: NOW,
    session: US_OPEN,
  })
  assert.equal(noQuote.ok, false)
  assert.equal(noQuote.code, 'NO_QUOTE')
  assert.match(noQuote.message, /市价单无法成交/)

  const closed = ledger.place({
    symbol: 'AAPL.US',
    side: 'Buy',
    quantity: 10,
    orderType: 'MO',
    quote: { lastDone: 100 },
    now: NOW,
    session: { market: 'US', open: false, session: 'closed', reason: '周末休市' },
  })
  assert.equal(closed.ok, false)
  assert.equal(closed.code, 'MARKET_CLOSED')
  assert.match(closed.message, /不在交易时段/)
})

s.test('place: a closed session parks a limit order instead of filling it', () => {
  const ledger = makeLedger(s.dir())
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_CLOSED,
  })
  assert.equal(res.ok, true, res.message)
  assert.equal(res.order.status, 'New')
  assert.equal(res.order.filledQuantity, 0)
  assert.match(res.message, /限价单已挂单/)
  assert.equal(ledger.state.cash.HKD, 1000000)
  assert.equal(ledger.openOrders().length, 1)
})

s.test('place: a zero last price never fills a limit order for free', () => {
  const ledger = makeLedger(s.dir())
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 10,
    orderType: 'LO',
    price: 100,
    quote: { lastDone: 0 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, true, res.message)
  assert.equal(res.order.status, 'New')
  assert.equal(res.order.filledQuantity, 0)
  near(res.order.reservation, 1000 + fee('HK', 'Buy', 10, 100).total)
  assert.equal(ledger.state.positions['700.HK'], undefined)
})

s.test('place: an immediate buy beyond available cash is rejected and recorded', () => {
  const ledger = makeLedger(s.dir(), { HKD: 1000 })
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INSUFFICIENT_CASH')
  assert.match(res.message, /可用现金不足/)
  assert.equal(ledger.state.orders.length, 1)
  assert.equal(ledger.state.orders[0].status, 'Rejected')
  assert.equal(ledger.state.orders[0].reason, 'INSUFFICIENT_CASH')
  assert.equal(ledger.state.cash.HKD, 1000)
  assert.equal(ledger.state.positions['700.HK'], undefined)
})

s.test('place: a resting buy whose reservation exceeds cash is refused', () => {
  const ledger = makeLedger(s.dir(), { HKD: 1000 })
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 99,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INSUFFICIENT_CASH')
  assert.match(res.message, /冻结额/)
  assert.equal(ledger.state.orders.length, 0)
  assert.equal(ledger.availableCash('HKD'), 1000)
})

s.test('place: selling without a holding is rejected unless allowShort is set', () => {
  const ledger = makeLedger(s.dir())
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 10,
    orderType: 'LO',
    price: 99,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INSUFFICIENT_POSITION')
  assert.match(res.message, /allowShort/)
  assert.equal(ledger.state.orders.length, 1)
  assert.equal(ledger.state.orders[0].status, 'Rejected')
  assert.equal(ledger.state.orders[0].reason, 'INSUFFICIENT_POSITION')
})

s.test('place: overselling a held position is rejected', () => {
  const ledger = makeLedger(s.dir())
  const buy = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(buy.ok, true)
  const cashBefore = ledger.state.cash.HKD
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 150,
    orderType: 'LO',
    price: 99,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INSUFFICIENT_POSITION')
  assert.match(res.message, /持有 100，卖出 150/)
  assert.equal(ledger.state.positions['700.HK'].quantity, 100)
  assert.equal(ledger.state.cash.HKD, cashBefore)
  assert.equal(ledger.state.orders.at(-1).status, 'Rejected')
})

s.test('place: a partial sell books realized PnL net of fees and leaves the cost basis', () => {
  const ledger = makeLedger(s.dir())
  const buy = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(buy.ok, true)
  const avgCost = ledger.state.positions['700.HK'].avgCost
  const cashBefore = ledger.state.cash.HKD
  const price = fillPrice('HK', 110, 'Sell', 109)
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 40,
    orderType: 'LO',
    price: 109,
    quote: { lastDone: 110 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, true, res.message)
  const sellFee = fee('HK', 'Sell', 40, price)
  const realized = (price - avgCost) * 40 - sellFee.total
  assert.equal(res.order.avgFillPrice, price)
  assert.equal(res.order.commission, sellFee.commission)
  assert.equal(res.order.fees.total, sellFee.total)
  near(res.order.notional, price * 40)
  near(res.order.realizedPnl, realized)
  near(res.order.realizedByTier.none, realized)
  assert.equal(res.order.realizedByPipeline, null)
  near(ledger.state.realized.unassigned, realized)
  near(ledger.state.cash.HKD, cashBefore + price * 40 - sellFee.total)
  const position = ledger.state.positions['700.HK']
  assert.equal(position.quantity, 60)
  near(position.avgCost, avgCost)
  near(position.realizedPnl, realized)
  assert.deepEqual(position.tierQty, { none: 60 })
  // The position was seeded by a buy with no claimed confidence, so the held
  // confidence snapshot is the reported 0 rather than null.
  assert.equal(res.order.heldConfidence, 0)
  assert.deepEqual(res.order.heldEvidenceSnapshot, [])
  assert.match(res.message, /实现盈亏|模拟成交/)
})

s.test('place: a full sell deletes the position and can exit across pipelines', () => {
  const dir = s.dir()
  const file = join(dir, 'paper.json')
  const ledger = new PaperLedger(file)
  const buy = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    pipeline: 'PL000001',
  })
  assert.equal(buy.ok, true, buy.message)
  assert.equal(ledger.state.positions['700.HK'].pipeline, 'PL000001')
  const avgCost = ledger.state.positions['700.HK'].avgCost
  const price = fillPrice('HK', 110, 'Sell', 109)
  const sell = ledger.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 100,
    orderType: 'LO',
    price: 109,
    quote: { lastDone: 110 },
    now: NOW,
    session: HK_OPEN,
    pipeline: 'PL000002',
  })
  assert.equal(sell.ok, true, sell.message)
  const realized = (price - avgCost) * 100 - fee('HK', 'Sell', 100, price).total
  near(sell.order.realizedPnl, realized)
  // The exit belongs to the pipeline that owned the position.
  near(sell.order.realizedByPipeline.PL000001, realized)
  assert.deepEqual(ledger.state.positions, {})
  assert.equal(ledger.positions().length, 0)
  near(ledger.state.realized.unassigned, realized)
  const reloaded = new PaperLedger(file)
  assert.deepEqual(reloaded.state.positions, {})
  assert.equal(reloaded.state.orders.at(-1).side, 'Sell')
})

s.test('place: sell attribution falls back to the submitting pipeline', () => {
  const ledger = makeLedger(s.dir())
  const buy = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(buy.ok, true)
  const sell = ledger.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 100,
    orderType: 'LO',
    price: 109,
    quote: { lastDone: 110 },
    now: NOW,
    session: HK_OPEN,
    pipeline: 'PL000007',
  })
  assert.equal(sell.ok, true, sell.message)
  assert.equal(Object.keys(sell.order.realizedByPipeline)[0], 'PL000007')
})

// ---------------------------------------------------------------------------
// Pool / book / pipeline guards
// ---------------------------------------------------------------------------

s.test('pool guard: a symbol belongs to one pool, including resting orders', () => {
  const ledger = makeLedger(s.dir())
  const buy = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    pool: 'short',
  })
  assert.equal(buy.ok, true, buy.message)
  assert.equal(ledger.state.positions['700.HK'].pool, 'short')
  assert.equal(ledger.poolConflict('700.HK', 'short'), null)
  assert.equal(ledger.poolConflict('700.HK', 'SHORT'), null)
  const conflict = ledger.poolConflict('700.HK', 'long')
  assert.match(conflict, /已由短线池持有/)
  const cross = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 10,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    pool: 'long',
  })
  assert.equal(cross.ok, false)
  assert.equal(cross.code, 'POOL_CONFLICT')
  assert.equal(ledger.state.positions['700.HK'].quantity, 100)
})

s.test('pool guard: a resting order and an open short block other pools too', () => {
  const dir = s.dir()
  const restingLedger = makeLedger(dir)
  const parked = resting(restingLedger, { quantity: 10, price: 95, lastDone: 100, pool: 'short' })
  const crossResting = restingLedger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 10,
    orderType: 'LO',
    price: 94,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    pool: 'long',
  })
  assert.equal(crossResting.ok, false)
  assert.equal(crossResting.code, 'POOL_CONFLICT')
  assert.match(crossResting.message, new RegExp(parked.id))
  assert.match(crossResting.message, /未成交挂单/)

  const shortLedger = makeLedger(dir)
  const opened = openShort(shortLedger)
  assert.equal(opened.ok, true)
  const coverWrongPool = shortLedger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 10,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    pool: 'long',
  })
  assert.equal(coverWrongPool.ok, false)
  assert.equal(coverWrongPool.code, 'POOL_CONFLICT')
  assert.match(coverWrongPool.message, /空头属于短线池/)
})

s.test('book guard: paper and shadow positions cannot be merged', () => {
  const dir = s.dir()
  const shadowLedger = makeLedger(dir)
  const shadow = shadowLedger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    book: 'shadow',
  })
  assert.equal(shadow.ok, true, shadow.message)
  assert.equal(shadow.order.book, 'shadow')
  assert.equal(shadowLedger.state.positions['700.HK'].book, 'shadow')
  const paperCross = shadowLedger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 10,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(paperCross.ok, false)
  assert.equal(paperCross.code, 'BOOK_CONFLICT')
  assert.match(paperCross.message, /两个账本/)
  // Resting orders are checked as well.
  const restingCross = shadowLedger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 10,
    orderType: 'LO',
    price: 95,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(restingCross.ok, false)
  assert.equal(restingCross.code, 'BOOK_CONFLICT')

  // And the reverse direction: a paper position refuses shadow adds.
  const paperLedger = makeLedger(dir)
  const paper = paperLedger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(paper.ok, true)
  const shadowCross = paperLedger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 10,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    book: 'shadow',
  })
  assert.equal(shadowCross.ok, false)
  assert.equal(shadowCross.code, 'BOOK_CONFLICT')
})

s.test('pipeline guard: adding across pipelines is refused, both immediate and resting', () => {
  const ledger = makeLedger(s.dir())
  const buy = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    pipeline: 'PL000001',
  })
  assert.equal(buy.ok, true)
  const add = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 10,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    pipeline: 'PL000002',
  })
  assert.equal(add.ok, false)
  assert.equal(add.code, 'PIPELINE_CONFLICT')
  assert.match(add.message, /已经挂在管线 PL000001/)
  const restingAdd = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 10,
    orderType: 'LO',
    price: 95,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    pipeline: 'PL000002',
  })
  assert.equal(restingAdd.ok, false)
  assert.equal(restingAdd.code, 'PIPELINE_CONFLICT')
  assert.match(restingAdd.message, /加仓只能在同一管线/)
})

// ---------------------------------------------------------------------------
// Shorts
// ---------------------------------------------------------------------------

s.test('short: opening credits proceeds, freezes 50% margin and books fees', () => {
  const ledger = makeLedger(s.dir())
  const res = openShort(ledger, { pipeline: 'PL000001' })
  const price = 99.95 // 100 less 5 bps; 99.95 is itself a valid tick.
  const openFee = fee('HK', 'Sell', 100, price).total
  const margin = price * 100 * SHORT_MARGIN_RATIO
  assert.equal(res.order.avgFillPrice, price)
  assert.equal(res.order.effect, 'OpenShort')
  assert.equal(res.order.realizedPnl, 0)
  assert.equal(res.order.pool, 'short')
  assert.equal(res.order.pipeline, 'PL000001')
  assert.equal(res.order.role, 'short')
  const short = ledger.state.shorts['700.HK']
  assert.equal(short.quantity, 100)
  near(short.avgPrice, price)
  near(short.margin, margin)
  near(short.feesPaid, openFee)
  assert.equal(short.pool, 'short')
  assert.equal(short.book, 'paper')
  near(ledger.state.cash.HKD, 1000000 + price * 100 - openFee)
  near(ledger.shortMarginOf('HKD'), margin)
  assert.equal(ledger.shortMarginOf('USD'), 0)
  near(ledger.availableCash('HKD'), ledger.state.cash.HKD - margin)
  near(ledger.reservedCash('HKD'), margin)
  assert.equal(ledger.shortPositions().length, 1)
  assert.equal(ledger.positions().length, 0)
  near(ledger.cashTotalIn('HKD').HKD, ledger.state.cash.HKD)
  assert.match(res.message, /模拟开空/)
  assert.match(res.message, /保证金/)
})

s.test('short: opening beyond available margin is refused', () => {
  const ledger = makeLedger(s.dir(), { HKD: 2000 })
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 100,
    orderType: 'LO',
    price: 99,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    allowShort: true,
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INSUFFICIENT_MARGIN')
  assert.match(res.message, /保证金/)
  assert.equal(ledger.state.orders.length, 0)
  assert.deepEqual(ledger.state.shorts, {})
  assert.equal(ledger.state.cash.HKD, 2000)
})

s.test('short: a cover releases margin and books realized net of the open fee share', () => {
  const ledger = makeLedger(s.dir())
  const opened = openShort(ledger, { pipeline: 'PL000001' })
  assert.equal(opened.ok, true)
  const openFee = opened.order.fees.total
  const cashAfterOpen = ledger.state.cash.HKD
  const coverPrice = fillPrice('HK', 90, 'Buy', 95)
  const cover = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 40,
    orderType: 'LO',
    price: 95,
    quote: { lastDone: 90 },
    now: NOW,
    session: HK_OPEN,
    pool: 'short',
  })
  assert.equal(cover.ok, true, cover.message)
  const coverFee = fee('HK', 'Buy', 40, coverPrice)
  const openFeeShare = (openFee * 40) / 100
  const realized = (opened.order.avgFillPrice - coverPrice) * 40 - coverFee.total - openFeeShare
  assert.equal(cover.order.avgFillPrice, coverPrice)
  assert.equal(cover.order.effect, 'CloseShort')
  near(cover.order.realizedPnl, realized)
  near(cover.order.realizedByPipeline.PL000001, realized)
  assert.equal(cover.order.pipeline, 'PL000001')
  const short = ledger.state.shorts['700.HK']
  assert.equal(short.quantity, 60)
  const remainingMargin = opened.order.avgFillPrice * 60 * SHORT_MARGIN_RATIO
  near(short.margin, remainingMargin)
  near(short.feesPaid, openFee - openFeeShare)
  // Snapshot the remaining open-fee share: the ledger mutates this live object.
  const remainingFeeShare = short.feesPaid
  near(ledger.state.cash.HKD, cashAfterOpen - coverPrice * 40 - coverFee.total)
  near(ledger.state.realized.short, realized)
  near(ledger.availableCash('HKD'), ledger.state.cash.HKD - remainingMargin)

  // Cover the rest: the short disappears and its margin is fully released.
  const cashBeforeSecond = ledger.state.cash.HKD
  const restPrice = fillPrice('HK', 85, 'Buy', 90)
  const second = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 60,
    orderType: 'LO',
    price: 90,
    quote: { lastDone: 85 },
    now: NOW,
    session: HK_OPEN,
    pool: 'short',
  })
  assert.equal(second.ok, true, second.message)
  const secondFee = fee('HK', 'Buy', 60, restPrice)
  const secondRealized = (opened.order.avgFillPrice - restPrice) * 60 - secondFee.total - remainingFeeShare
  near(second.order.realizedPnl, secondRealized)
  assert.deepEqual(ledger.state.shorts, {})
  assert.equal(ledger.shortPositions().length, 0)
  assert.equal(ledger.shortMarginOf('HKD'), 0)
  near(ledger.state.cash.HKD, cashBeforeSecond - restPrice * 60 - secondFee.total)
  near(ledger.availableCash('HKD'), ledger.state.cash.HKD)
  near(ledger.state.realized.short, realized + secondRealized)
})

s.test('short: covering more than the short quantity is refused', () => {
  const ledger = makeLedger(s.dir())
  const opened = openShort(ledger)
  assert.equal(opened.ok, true)
  const ordersBefore = ledger.state.orders.length
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 150,
    orderType: 'LO',
    price: 95,
    quote: { lastDone: 90 },
    now: NOW,
    session: HK_OPEN,
    pool: 'short',
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INSUFFICIENT_POSITION')
  assert.match(res.message, /空头只有 100 股/)
  assert.equal(ledger.state.shorts['700.HK'].quantity, 100)
  assert.equal(ledger.state.orders.length, ordersBefore)
})

s.test('short: a cover with no cash is rejected and recorded', () => {
  const ledger = makeLedger(s.dir())
  const opened = openShort(ledger)
  assert.equal(opened.ok, true)
  ledger.state.cash.HKD = 100
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 95,
    quote: { lastDone: 90 },
    now: NOW,
    session: HK_OPEN,
    pool: 'short',
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INSUFFICIENT_CASH')
  // Covering buys are judged against total cash, not cash minus short margin.
  assert.match(res.message, /可用 100\.00/)
  assert.equal(ledger.state.orders.at(-1).status, 'Rejected')
  assert.equal(ledger.state.shorts['700.HK'].quantity, 100)
})

s.test('short: adding to a short averages the entry price and accumulates fees', () => {
  const ledger = makeLedger(s.dir())
  const opened = openShort(ledger, { pipeline: 'PL000001' })
  assert.equal(opened.ok, true)
  const cashAfterOpen = ledger.state.cash.HKD
  const price = fillPrice('HK', 110, 'Sell', 109)
  const add = ledger.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 100,
    orderType: 'LO',
    price: 109,
    quote: { lastDone: 110 },
    now: NOW,
    session: HK_OPEN,
    allowShort: true,
    pool: 'short',
    pipeline: 'PL000001',
  })
  assert.equal(add.ok, true, add.message)
  const addFee = fee('HK', 'Sell', 100, price)
  const short = ledger.state.shorts['700.HK']
  assert.equal(short.quantity, 200)
  near(short.avgPrice, (opened.order.avgFillPrice * 100 + price * 100) / 200)
  near(short.margin, (opened.order.avgFillPrice + price) * 100 * SHORT_MARGIN_RATIO)
  near(short.feesPaid, opened.order.fees.total + addFee.total)
  near(ledger.state.cash.HKD, cashAfterOpen + price * 100 - addFee.total)
  assert.equal(add.order.effect, 'OpenShort')
})

s.test('short: a different pipeline cannot add to an existing short', () => {
  const ledger = makeLedger(s.dir())
  const opened = openShort(ledger, { pipeline: 'PL000001' })
  assert.equal(opened.ok, true)
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 10,
    orderType: 'LO',
    price: 99,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    allowShort: true,
    pool: 'short',
    pipeline: 'PL000002',
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'PIPELINE_CONFLICT')
  assert.match(res.message, /不能由管线 PL000002 加空/)
})

s.test('short: a different book cannot merge into an existing short', () => {
  const ledger = makeLedger(s.dir())
  const opened = openShort(ledger)
  assert.equal(opened.ok, true)
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 10,
    orderType: 'LO',
    price: 99,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    allowShort: true,
    pool: 'short',
    book: 'shadow',
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'BOOK_CONFLICT')
  assert.match(res.message, /另一本账/)
})

s.test('short: a cover on an unattributed short has no pipeline attribution', () => {
  const ledger = makeLedger(s.dir())
  const opened = openShort(ledger)
  assert.equal(opened.ok, true)
  assert.equal(ledger.state.shorts['700.HK'].pipeline, null)
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 95,
    quote: { lastDone: 90 },
    now: NOW,
    session: HK_OPEN,
    pool: 'short',
  })
  assert.equal(res.ok, true, res.message)
  assert.equal(res.order.realizedByPipeline, null)
  assert.deepEqual(ledger.state.shorts, {})
})

// ---------------------------------------------------------------------------
// cancel() and cash accounting
// ---------------------------------------------------------------------------

s.test('cancel: releases the reservation; repeat/missing/filled orders are refused', () => {
  const dir = s.dir()
  const file = join(dir, 'paper.json')
  const ledger = new PaperLedger(file)
  const order = resting(ledger, { quantity: 10, price: 99, lastDone: 100 })
  near(ledger.availableCash('HKD'), 1000000 - order.reservation)
  const res = ledger.cancel(order.id)
  assert.equal(res.ok, true)
  assert.match(res.message, /已撤销/)
  assert.equal(res.order.status, 'Cancelled')
  assert.ok(res.order.cancelledAt)
  assert.equal(ledger.openOrders().length, 0)
  near(ledger.availableCash('HKD'), 1000000)

  const again = ledger.cancel(order.id)
  assert.equal(again.ok, false)
  assert.equal(again.code, 'NOT_CANCELLABLE')
  assert.match(again.message, /不能撤单/)
  const missing = ledger.cancel('P999999')
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'NOT_FOUND')
  assert.match(missing.message, /没有订单/)

  const filled = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 10,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(filled.ok, true)
  const filledCancel = ledger.cancel(filled.order.id)
  assert.equal(filledCancel.ok, false)
  assert.equal(filledCancel.code, 'NOT_CANCELLABLE')

  const reloaded = new PaperLedger(file)
  assert.equal(reloaded.state.orders.find((o) => o.id === order.id).status, 'Cancelled')
})

s.test('availableCash: legacy orders fall back to limit×quantity and keep currencies apart', () => {
  const ledger = makeLedger(s.dir())
  ledger.state.orders.push({ id: 'LEGACY1', symbol: '700.HK', side: 'Buy', status: 'New', quantity: 10, limitPrice: 10, currency: 'HKD' })
  near(ledger.availableCash('HKD'), 999900)
  near(ledger.reservedCash('HKD'), 100)
  ledger.state.orders.push({ id: 'LEGACY2', symbol: 'AAPL.US', side: 'Buy', status: 'New', quantity: 10, limitPrice: 10, currency: 'USD' })
  near(ledger.availableCash('USD'), 99900)
  near(ledger.availableCash('HKD'), 999900)
  // A missing currency defaults to HKD, matching old ledger rows.
  ledger.state.orders.push({ id: 'LEGACY3', symbol: '700.HK', side: 'Buy', status: 'New', quantity: 5, limitPrice: 10 })
  near(ledger.availableCash('HKD'), 999850)
  // Legacy shorts without an explicit currency are bucketed by symbol.
  ledger.state.shorts['AAPL.US'] = { symbol: 'AAPL.US', quantity: 1, margin: 50 }
  assert.equal(ledger.shortMarginOf('USD'), 50)
})

// ---------------------------------------------------------------------------
// sweep(): resting-order fills, expiry, partial fills, skips
// ---------------------------------------------------------------------------

s.test('sweep: expired orders are dropped and their reservation released', () => {
  const ledger = makeLedger(s.dir())
  const order = resting(ledger, { quantity: 10, price: 99, lastDone: 100, orderTtlMs: 60_000 })
  assert.equal(order.expiresAt, NOW.getTime() + 60_000)
  near(ledger.availableCash('HKD'), 1000000 - order.reservation)
  const touched = ledger.sweep({}, { now: NOW.getTime() + 60_001, sessions: { HK: { open: true } } })
  assert.equal(touched.length, 1)
  assert.equal(order.status, 'Expired')
  assert.ok(order.expiredAt)
  assert.equal(ledger.openOrders().length, 0)
  near(ledger.availableCash('HKD'), 1000000)
})

s.test('sweep: skips missing, stale, closed-market, non-marketable and invalid-limit orders', () => {
  const ledger = makeLedger(s.dir())
  const order = resting(ledger, { quantity: 10, price: 100, lastDone: 110 })
  const now = NOW.getTime()
  const sessions = { HK: { open: true } }
  assert.deepEqual(ledger.sweep({}, { now, sessions }), [])
  assert.deepEqual(ledger.sweep({ '700.HK': { lastDone: 0 } }, { now, sessions }), [])
  // timestamp-based staleness (> 15 minutes)
  assert.deepEqual(
    ledger.sweep({ '700.HK': { lastDone: 90, timestamp: now - 16 * 60_000 } }, { now, sessions }),
    [],
  )
  // quotedAt-based staleness
  assert.deepEqual(
    ledger.sweep(
      { '700.HK': { lastDone: 90, quotedAt: new Date(now - 16 * 60_000).toISOString() } },
      { now, sessions },
    ),
    [],
  )
  // market closed
  assert.deepEqual(
    ledger.sweep({ '700.HK': { lastDone: 90, timestamp: now } }, { now, sessions: { HK: { open: false } } }),
    [],
  )
  // buy limit below the market: not marketable
  assert.deepEqual(ledger.sweep({ '700.HK': { lastDone: 101, timestamp: now } }, { now, sessions }), [])
  assert.equal(order.status, 'New')
  // A fresh, marketable quote does fill it.
  const touched = ledger.sweep({ '700.HK': { lastDone: 90, timestamp: now } }, { now, sessions })
  assert.equal(touched.length, 1)
  assert.equal(order.status, 'Filled')
  assert.equal(order.avgFillPrice, fillPrice('HK', 90, 'Buy', 100))

  // place() now refuses a LO with no limit price (BAD_PRICE). A legacy or
  // hand-edited order of that shape can still be on disk, and sweep() must not
  // treat it as marketable.
  const broken = makeLedger(s.dir())
  const refused = broken.place({ symbol: '700.HK', side: 'Buy', quantity: 10, orderType: 'LO', now: NOW, session: HK_OPEN })
  assert.equal(refused.ok, false)
  assert.equal(refused.code, 'BAD_PRICE')
  const dead = { order: { id: 'O-legacy-1', symbol: '700.HK', side: 'Buy', orderType: 'LO', limitPrice: null, quantity: 10, filledQuantity: 0, status: 'New', effect: 'Buy' } }
  broken.state.orders.push(dead.order)
  assert.deepEqual(broken.sweep({ '700.HK': { lastDone: 10, timestamp: now } }, { now, sessions }), [])
  assert.equal(dead.order.status, 'New')
})

s.test('sweep: fills a resting buy and updates cash, position and the order', () => {
  const ledger = makeLedger(s.dir())
  const order = resting(ledger, { quantity: 10, price: 99, lastDone: 100 })
  const price = fillPrice('HK', 98, 'Buy', 99)
  const fillFee = fee('HK', 'Buy', 10, price)
  const now = NOW.getTime()
  const touched = ledger.sweep({ '700.HK': { lastDone: 98, timestamp: now } }, { now, sessions: { HK: { open: true } } })
  assert.equal(touched.length, 1)
  assert.equal(touched[0].id, order.id)
  assert.equal(order.status, 'Filled')
  assert.equal(order.filledQuantity, 10)
  assert.equal(order.avgFillPrice, price)
  assert.equal(order.commission, fillFee.commission)
  near(order.feesTotal, fillFee.total)
  near(order.filledNotional, price * 10)
  assert.equal(order.reservation, 0)
  assert.equal(order.effect, 'Buy')
  assert.equal(order.filledAt, new Date(now).toISOString())
  near(ledger.state.cash.HKD, 1000000 - price * 10 - fillFee.total)
  const position = ledger.state.positions['700.HK']
  assert.equal(position.quantity, 10)
  near(position.avgCost, (price * 10 + fillFee.total) / 10)
  // Persisted immediately.
  const reloaded = new PaperLedger(ledger.file)
  assert.equal(reloaded.state.orders[0].status, 'Filled')
  assert.equal(reloaded.state.positions['700.HK'].quantity, 10)
})

s.test('sweep: a buy fills partly when cash covers fewer shares, then the rest later', () => {
  const dir = s.dir()
  const ledger = new PaperLedger(join(dir, 'paper.json'), { HKD: 5000 })
  const order = resting(ledger, { quantity: 100, price: 49.5, lastDone: 100 })
  near(order.reservation, 4960.42)
  const now = NOW.getTime()
  const sessions = { HK: { open: true } }
  const touched = ledger.sweep({ '700.HK': { lastDone: 49.4, timestamp: now } }, { now, sessions })
  assert.equal(touched.length, 1)
  const firstPrice = fillPrice('HK', 49.4, 'Buy', 49.5)
  const firstFee = fee('HK', 'Buy', 90, firstPrice)
  assert.equal(order.status, 'New')
  assert.equal(order.filledQuantity, 90)
  assert.equal(order.quantity, 10)
  assert.equal(order.avgFillPrice, firstPrice)
  assert.equal(order.commission, firstFee.commission)
  near(order.feesTotal, firstFee.total)
  near(order.filledNotional, firstPrice * 90)
  assert.equal(order.partialAt, new Date(now).toISOString())
  near(order.notional, 10 * 49.5)
  near(order.reservation, 10 * 49.5 + fee('HK', 'Buy', 10, 49.5).total)
  near(ledger.state.cash.HKD, 5000 - firstPrice * 90 - firstFee.total)
  const position = ledger.state.positions['700.HK']
  assert.equal(position.quantity, 90)
  near(position.avgCost, (firstPrice * 90 + firstFee.total) / 90)
  const avgCostBeforeSecond = position.avgCost

  // Second sweep fills the remainder at a better price; avgFillPrice is weighted.
  const cashBeforeSecond = ledger.state.cash.HKD
  const secondPrice = fillPrice('HK', 45, 'Buy', 49.5)
  const secondFee = fee('HK', 'Buy', 10, secondPrice)
  const touchedSecond = ledger.sweep({ '700.HK': { lastDone: 45, timestamp: now } }, { now, sessions })
  assert.equal(touchedSecond.length, 1)
  assert.equal(order.status, 'Filled')
  assert.equal(order.filledQuantity, 100)
  near(order.avgFillPrice, (firstPrice * 90 + secondPrice * 10) / 100)
  assert.equal(order.commission, firstFee.commission + secondFee.commission)
  near(order.feesTotal, firstFee.total + secondFee.total)
  assert.equal(order.reservation, 0)
  assert.ok(order.filledAt)
  near(ledger.state.cash.HKD, cashBeforeSecond - secondPrice * 10 - secondFee.total)
  near(ledger.availableCash('HKD'), ledger.state.cash.HKD)
  const grown = ledger.state.positions['700.HK']
  assert.equal(grown.quantity, 100)
  near(grown.avgCost, (avgCostBeforeSecond * 90 + secondPrice * 10 + secondFee.total) / 100)
})

s.test('sweep: a resting buy against an open short closes it instead of opening a long', () => {
  const ledger = makeLedger(s.dir())
  const opened = openShort(ledger, { pipeline: 'PL000001' })
  assert.equal(opened.ok, true)
  const order = resting(ledger, { quantity: 40, price: 95, lastDone: 100, pool: 'short' })
  const cashAfterOpen = ledger.state.cash.HKD
  const now = NOW.getTime()
  // An exact touch is a queue position, not a fill: with the default fill model
  // the order waits behind everyone who was there first.
  const untouched = ledger.sweep({ '700.HK': { lastDone: 95, timestamp: now } }, { now, sessions: { HK: { open: true } } })
  assert.equal(untouched.length, 0)
  assert.equal(order.filledQuantity, 0)
  const touched = ledger.sweep(
    { '700.HK': { lastDone: 95, timestamp: now } },
    { now, sessions: { HK: { open: true } }, fillOnTouch: true },
  )
  assert.equal(touched.length, 1)
  const coverPrice = fillPrice('HK', 95, 'Buy', 95)
  const coverFee = fee('HK', 'Buy', 40, coverPrice)
  const openFeeShare = (opened.order.fees.total * 40) / 100
  const realized = (opened.order.avgFillPrice - coverPrice) * 40 - coverFee.total - openFeeShare
  assert.equal(order.effect, 'CloseShort')
  assert.equal(order.status, 'Filled')
  assert.equal(order.filledQuantity, 40)
  assert.equal(order.avgFillPrice, coverPrice)
  near(order.realizedPnl, realized)
  assert.equal(order.pipeline, 'PL000001')
  near(order.realizedByPipeline.PL000001, realized)
  const short = ledger.state.shorts['700.HK']
  assert.equal(short.quantity, 60)
  near(short.margin, opened.order.avgFillPrice * 60 * SHORT_MARGIN_RATIO)
  near(short.feesPaid, opened.order.fees.total - openFeeShare)
  near(ledger.state.cash.HKD, cashAfterOpen - coverPrice * 40 - coverFee.total)
  near(ledger.state.realized.short, realized)
  assert.equal(ledger.state.positions['700.HK'], undefined)
})

s.test('sweep: an oversized resting sell is accepted, fills what is held and strands the rest', () => {
  // Reported source issue: the resting path (unlike an immediate sell) never
  // compares quantity to the holding, and sweep can only fill the held shares.
  const ledger = makeLedger(s.dir())
  const buy = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(buy.ok, true)
  const avgCost = ledger.state.positions['700.HK'].avgCost
  // place() now rejects a sell larger than the holding (INSUFFICIENT_POSITION),
  // so build a valid 100-share sell and enlarge it the way a hand-edited or
  // pre-fix record could be: sweep() must still never sell more than is held.
  const order = resting(ledger, { side: 'Sell', quantity: 100, price: 110, lastDone: 105 })
  order.quantity = 150
  assert.equal(order.quantity, 150)
  const now = NOW.getTime()
  const sessions = { HK: { open: true } }
  const touched = ledger.sweep({ '700.HK': { lastDone: 112, timestamp: now } }, { now, sessions })
  assert.equal(touched.length, 1)
  const price = fillPrice('HK', 112, 'Sell', 110)
  const sellFee = fee('HK', 'Sell', 100, price)
  const realized = (price - avgCost) * 100 - sellFee.total
  assert.equal(order.status, 'New')
  assert.equal(order.filledQuantity, 100)
  assert.equal(order.quantity, 50)
  assert.equal(order.avgFillPrice, price)
  assert.equal(order.effect, 'Sell')
  near(order.realizedPnl, realized)
  near(order.realizedByTier.none, realized)
  assert.ok(order.partialAt)
  assert.deepEqual(ledger.state.positions, {})
  near(ledger.state.realized.unassigned, realized)
  // The remainder cannot fill because there is no holding left to sell.
  assert.deepEqual(ledger.sweep({ '700.HK': { lastDone: 120, timestamp: now } }, { now, sessions }), [])
  assert.equal(order.status, 'New')
  assert.equal(order.quantity, 50)
})

s.test('sweep: a resting sell fills fully and attributes PnL to the position pipeline', () => {
  const ledger = makeLedger(s.dir())
  const buy = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    pipeline: 'PL000001',
  })
  assert.equal(buy.ok, true)
  const avgCost = ledger.state.positions['700.HK'].avgCost
  const order = resting(ledger, { side: 'Sell', quantity: 100, price: 110, lastDone: 105 })
  const now = NOW.getTime()
  const touched = ledger.sweep({ '700.HK': { lastDone: 112, timestamp: now } }, { now, sessions: { HK: { open: true } } })
  assert.equal(touched.length, 1)
  const price = fillPrice('HK', 112, 'Sell', 110)
  const realized = (price - avgCost) * 100 - fee('HK', 'Sell', 100, price).total
  assert.equal(order.status, 'Filled')
  assert.equal(order.filledQuantity, 100)
  assert.equal(order.effect, 'Sell')
  near(order.realizedPnl, realized)
  near(order.realizedByPipeline.PL000001, realized)
  assert.equal(order.heldConfidence, 0)
  assert.deepEqual(order.heldEvidenceSnapshot, [])
  assert.deepEqual(ledger.state.positions, {})
  near(ledger.state.realized.unassigned, realized)
})

s.test('sweep: holds back orders that cross pool, book or pipeline, or have no position', () => {
  const dir = s.dir()
  const push = (ledger, extra) => {
    const order = {
      id: `X${(ledgerCounter += 1)}`,
      symbol: '700.HK',
      side: 'Buy',
      quantity: 10,
      orderType: 'LO',
      limitPrice: 200,
      status: 'New',
      currency: 'HKD',
      pool: 'unassigned',
      book: 'paper',
      filledQuantity: 0,
      reservation: 0,
      expiresAt: NOW.getTime() + 100_000,
      ...extra,
    }
    ledger.state.orders.push(order)
    return order
  }
  const now = NOW.getTime()
  const sessions = { HK: { open: true } }
  const quote = { '700.HK': { lastDone: 90, timestamp: now } }

  // Pool: position belongs to short, order claims long.
  const poolLedger = makeLedger(dir)
  const poolBuy = poolLedger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    pool: 'short',
  })
  assert.equal(poolBuy.ok, true)
  const poolOrder = push(poolLedger, { pool: 'long' })
  assert.deepEqual(poolLedger.sweep(quote, { now, sessions }), [])
  assert.equal(poolOrder.status, 'New')

  // Book: shadow position, paper order.
  const bookLedger = makeLedger(dir)
  const shadowBuy = bookLedger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    book: 'shadow',
  })
  assert.equal(shadowBuy.ok, true)
  const bookOrder = push(bookLedger, { book: 'paper' })
  assert.deepEqual(bookLedger.sweep(quote, { now, sessions }), [])
  assert.equal(bookOrder.status, 'New')

  // Pipeline: position PL1, order PL2 (buy).
  const pipelineLedger = makeLedger(dir)
  const pipeBuy = pipelineLedger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    pipeline: 'PL000001',
  })
  assert.equal(pipeBuy.ok, true)
  const pipeOrder = push(pipelineLedger, { pipeline: 'PL000002' })
  assert.deepEqual(pipelineLedger.sweep(quote, { now, sessions }), [])
  assert.equal(pipeOrder.status, 'New')

  // Sell with no holding: nothing to fill.
  const emptyLedger = makeLedger(dir)
  const sellOrder = push(emptyLedger, { side: 'Sell', limitPrice: 100 })
  assert.deepEqual(emptyLedger.sweep({ '700.HK': { lastDone: 101, timestamp: now } }, { now, sessions }), [])
  assert.equal(sellOrder.status, 'New')
})

s.test('place: a resting sell with no holding is refused before it parks', () => {
  const ledger = makeLedger(s.dir())
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 10,
    orderType: 'LO',
    price: 120,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'INSUFFICIENT_POSITION')
  assert.match(res.message, /allowShort=false/)
  assert.equal(ledger.state.orders.length, 0)
  assert.equal(ledger.openOrders().length, 0)
})

s.test('sweep: a resting sell can fill in slices and keep the residual position', () => {
  const ledger = makeLedger(s.dir())
  const buy = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(buy.ok, true)
  const avgCost = ledger.state.positions['700.HK'].avgCost
  const cashBefore = ledger.state.cash.HKD
  const order = resting(ledger, { side: 'Sell', quantity: 40, price: 110, lastDone: 105 })
  const now = NOW.getTime()
  const touched = ledger.sweep({ '700.HK': { lastDone: 112, timestamp: now } }, { now, sessions: { HK: { open: true } } })
  assert.equal(touched.length, 1)
  const price = fillPrice('HK', 112, 'Sell', 110)
  const sellFee = fee('HK', 'Sell', 40, price)
  const realized = (price - avgCost) * 40 - sellFee.total
  assert.equal(order.status, 'Filled')
  assert.equal(order.filledQuantity, 40)
  assert.equal(order.effect, 'Sell')
  assert.equal(order.avgFillPrice, price)
  near(order.realizedPnl, realized)
  near(order.realizedByTier.none, realized)
  near(ledger.state.cash.HKD, cashBefore + price * 40 - sellFee.total)
  const position = ledger.state.positions['700.HK']
  assert.equal(position.quantity, 60)
  near(position.avgCost, avgCost)
  near(position.realizedPnl, realized)
  assert.deepEqual(position.tierQty, { none: 60 })
  near(ledger.state.realized.unassigned, realized)
})

s.test('sweep: skips a short cover when cash or the short is missing', () => {
  const dir = s.dir()
  const now = NOW.getTime()
  const sessions = { HK: { open: true } }
  // Cover with no cash.
  const poorLedger = makeLedger(dir)
  const opened = openShort(poorLedger)
  assert.equal(opened.ok, true)
  const coverOrder = resting(poorLedger, { quantity: 100, price: 95, lastDone: 100, pool: 'short' })
  poorLedger.state.cash.HKD = 10
  assert.deepEqual(poorLedger.sweep({ '700.HK': { lastDone: 95, timestamp: now } }, { now, sessions }), [])
  assert.equal(coverOrder.status, 'New')
  assert.equal(poorLedger.state.shorts['700.HK'].quantity, 100)
  // A zero-quantity short row yields nothing to cover.
  const zeroLedger = makeLedger(dir)
  zeroLedger.state.shorts['700.HK'] = { symbol: '700.HK', quantity: 0, currency: 'HKD', book: 'paper', pool: 'short' }
  zeroLedger.state.orders.push({
    id: 'Z1',
    symbol: '700.HK',
    side: 'Buy',
    quantity: 5,
    orderType: 'LO',
    limitPrice: 10,
    status: 'New',
    currency: 'HKD',
    pool: 'short',
    book: 'paper',
    filledQuantity: 0,
    reservation: 0,
    expiresAt: now + 100_000,
  })
  assert.deepEqual(zeroLedger.sweep({ '700.HK': { lastDone: 9, timestamp: now } }, { now, sessions }), [])
  assert.equal(zeroLedger.state.orders[0].status, 'New')
})

s.test('sweep: a resting buy that cannot afford one share stays working', () => {
  const dir = s.dir()
  const ledger = new PaperLedger(join(dir, 'paper.json'), { HKD: 5000 })
  const order = resting(ledger, { quantity: 10, price: 50, lastDone: 60 })
  ledger.state.cash.HKD = 1
  const now = NOW.getTime()
  const touched = ledger.sweep({ '700.HK': { lastDone: 50, timestamp: now } }, { now, sessions: { HK: { open: true } } })
  assert.deepEqual(touched, [])
  assert.equal(order.status, 'New')
  assert.equal(order.filledQuantity, 0)
  assert.equal(order.quantity, 10)
})

// ---------------------------------------------------------------------------
// mark() and snapshot()
// ---------------------------------------------------------------------------

s.test('mark: stores long/short marks, skips bad quotes and unchanged prices', () => {
  const ledger = makeLedger(s.dir())
  assert.equal(ledger.place({ symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 101, quote: { lastDone: 100 }, now: NOW, session: HK_OPEN }).ok, true)
  assert.equal(openShort(ledger, { symbol: 'AAPL.US', quantity: 10, lastDone: 100, price: 99, session: US_OPEN }).ok, true)
  assert.equal(ledger.mark({ '700.HK': { lastDone: 120 } }), 1)
  const position = ledger.state.positions['700.HK']
  assert.equal(position.lastPrice, 120)
  assert.ok(position.markedAt)
  assert.equal(ledger.mark({ '700.HK': { lastDone: 120 } }), 0)
  assert.equal(ledger.mark({ '700.HK': { lastDone: 0 }, 'AAPL.US': { lastDone: Number.NaN } }), 0)
  assert.equal(ledger.mark({}), 0)
  assert.equal(ledger.mark({ 'AAPL.US': { lastDone: 90 } }), 1)
  assert.equal(ledger.state.shorts['AAPL.US'].lastPrice, 90)
  assert.equal(ledger.mark({ '700.HK': { lastDone: 130 }, 'AAPL.US': { lastDone: 80 } }), 2)
})

s.test('snapshot: prices longs and shorts, falls back to marks, aggregates by currency', () => {
  const ledger = makeLedger(s.dir())
  const buy = ledger.place({ symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 101, quote: { lastDone: 100 }, now: NOW, session: HK_OPEN })
  assert.equal(buy.ok, true)
  const short = openShort(ledger, { symbol: 'AAPL.US', quantity: 10, lastDone: 100, price: 99, session: US_OPEN })
  assert.equal(short.ok, true)
  const avgCost = ledger.state.positions['700.HK'].avgCost
  const shortAvg = ledger.state.shorts['AAPL.US'].avgPrice
  const snap = ledger.snapshot({ '700.HK': { lastDone: 120 }, 'AAPL.US': { lastDone: 90 } })
  assert.equal(snap.rows.length, 1)
  const row = snap.rows[0]
  assert.equal(row.symbol, '700.HK')
  assert.equal(row.lastPrice, 120)
  near(row.marketValue, 12000)
  near(row.unrealizedPnl, 12000 - avgCost * 100)
  near(row.unrealizedPct, (12000 - avgCost * 100) / (avgCost * 100))
  assert.equal(snap.shorts.length, 1)
  const shortRow = snap.shorts[0]
  assert.equal(shortRow.side, 'short')
  assert.equal(shortRow.lastPrice, 90)
  near(shortRow.marketValue, -900)
  near(shortRow.unrealizedPnl, (shortAvg - 90) * 10)
  near(shortRow.unrealizedPct, (shortAvg - 90) / shortAvg)
  near(snap.byCurrency.HKD.marketValue, 12000)
  near(snap.byCurrency.HKD.cost, avgCost * 100)
  near(snap.byCurrency.HKD.unrealizedPnl, 12000 - avgCost * 100)
  near(snap.byCurrency.USD.marketValue, -900)
  near(snap.byCurrency.USD.cost, shortAvg * 10)
  near(snap.byCurrency.USD.unrealizedPnl, (shortAvg - 90) * 10)
  // Pure: snapshot never writes the quote into the ledger.
  assert.equal(ledger.state.positions['700.HK'].lastPrice, undefined)
  assert.equal(ledger.state.shorts['AAPL.US'].lastPrice, undefined)

  // With no quote it falls back to the stored mark, then to cost.
  assert.equal(ledger.mark({ '700.HK': { lastDone: 120 } }), 1)
  const markedSnap = ledger.snapshot({})
  assert.equal(markedSnap.rows[0].lastPrice, 120)
  near(markedSnap.rows[0].unrealizedPnl, 12000 - avgCost * 100)
  assert.equal(markedSnap.shorts[0].lastPrice, null)
  near(markedSnap.shorts[0].unrealizedPnl, 0)
  near(markedSnap.shorts[0].marketValue, -shortAvg * 10)
  near(markedSnap.byCurrency.USD.cost, shortAvg * 10)

  const fresh = makeLedger(s.dir())
  const freshBuy = fresh.place({ symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 101, quote: { lastDone: 100 }, now: NOW, session: HK_OPEN })
  assert.equal(freshBuy.ok, true)
  const freshSnap = fresh.snapshot({})
  assert.equal(freshSnap.rows[0].lastPrice, null)
  near(freshSnap.rows[0].marketValue, fresh.state.positions['700.HK'].avgCost * 100)
  assert.equal(freshSnap.rows[0].unrealizedPnl, 0)
  assert.equal(freshSnap.rows[0].unrealizedPct, 0)
})

// ---------------------------------------------------------------------------
// applySplit()
// ---------------------------------------------------------------------------

s.test('applySplit: scales a long position, cost basis and tiers, then persists', () => {
  const dir = s.dir()
  const file = join(dir, 'paper.json')
  const ledger = new PaperLedger(file)
  const buy = ledger.place({ symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 101, quote: { lastDone: 100 }, now: NOW, session: HK_OPEN })
  assert.equal(buy.ok, true)
  assert.equal(ledger.mark({ '700.HK': { lastDone: 120 } }), 1)
  const cashBefore = ledger.state.cash.HKD
  const avgCost = ledger.state.positions['700.HK'].avgCost
  const res = ledger.applySplit('700.HK', { ratio: 2, now: NOW })
  assert.equal(res.ok, true, res.message)
  assert.deepEqual(res.adjustment, { symbol: '700.HK', kind: 'split', ratio: 2, at: NOW.toISOString(), ordersRescaled: 0 })
  const position = ledger.state.positions['700.HK']
  assert.equal(position.quantity, 200)
  near(position.avgCost, avgCost / 2)
  assert.equal(position.lastPrice, 60)
  assert.deepEqual(position.tierQty, { none: 200 })
  assert.equal(position.adjustedAt, NOW.toISOString())
  assert.equal(ledger.state.cash.HKD, cashBefore)
  assert.equal(ledger.state.realized.unassigned, 0)
  assert.equal(ledger.state.adjustments.length, 1)
  assert.match(res.message, /不产生盈亏/)
  const reloaded = new PaperLedger(file)
  assert.equal(reloaded.state.positions['700.HK'].quantity, 200)
  near(reloaded.state.positions['700.HK'].avgCost, avgCost / 2)
  assert.equal(reloaded.state.adjustments.length, 1)
})

s.test('applySplit: scales shorts and resting orders, keeping filled money unchanged', () => {
  const dir = s.dir()
  const file = join(dir, 'paper.json')
  const ledger = new PaperLedger(file)
  const opened = openShort(ledger)
  assert.equal(opened.ok, true)
  assert.equal(ledger.mark({ '700.HK': { lastDone: 100 } }), 1)
  const order = resting(ledger, { quantity: 100, price: 400, lastDone: 500, pool: 'short' })
  assert.equal(order.reservation, 40000 + fee('HK', 'Buy', 100, 400).total)
  // Simulate a partially filled resting order before the split.
  order.filledQuantity = 50
  order.avgFillPrice = 400

  const res = ledger.applySplit('700.HK', { ratio: 2, now: NOW })
  assert.equal(res.ok, true, res.message)
  assert.equal(res.adjustment.ordersRescaled, 1)
  const short = ledger.state.shorts['700.HK']
  assert.equal(short.quantity, 200)
  near(short.avgPrice, opened.order.avgFillPrice / 2)
  assert.equal(short.lastPrice, 50)
  near(short.margin, opened.order.avgFillPrice * 100 * SHORT_MARGIN_RATIO)
  assert.equal(short.adjustedAt, NOW.toISOString())
  assert.equal(order.quantity, 200)
  assert.equal(order.limitPrice, 200)
  near(order.notional, 40000)
  near(order.reservation, 40000 + fee('HK', 'Buy', 200, 200).total)
  assert.equal(order.filledQuantity, 100)
  near(order.avgFillPrice, 200)
  assert.equal(order.adjustedAt, NOW.toISOString())

  // Reverse split (2:1 consolidation) puts the shares and prices back.
  const reverse = ledger.applySplit('700.HK', { ratio: 0.5, now: NOW })
  assert.equal(reverse.ok, true, reverse.message)
  const consolidated = ledger.state.shorts['700.HK']
  assert.equal(consolidated.quantity, 100)
  near(consolidated.avgPrice, opened.order.avgFillPrice)
  assert.equal(consolidated.lastPrice, 100)
  assert.equal(order.quantity, 100)
  assert.equal(order.limitPrice, 400)
  near(order.notional, 40000)
  assert.equal(order.filledQuantity, 50)
  near(order.avgFillPrice, 400)
  assert.equal(ledger.state.adjustments.length, 2)
})

s.test('applySplit: refusals and the order-only / invalid-order cases', () => {
  const ledger = makeLedger(s.dir())
  for (const ratio of [0, -2, undefined, 'abc']) {
    const res = ledger.applySplit('700.HK', { ratio })
    assert.equal(res.ok, false, `ratio ${String(ratio)} should be refused`)
    assert.equal(res.code, 'BAD_RATIO')
    assert.match(res.message, /ratio 必须是正数/)
  }
  const empty = ledger.applySplit('5.HK', { ratio: 2 })
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'NO_POSITION')
  assert.match(empty.message, /无需处理公司行动/)

  // A numeric-string ratio is accepted.
  const buy = ledger.place({ symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 101, quote: { lastDone: 100 }, now: NOW, session: HK_OPEN })
  assert.equal(buy.ok, true)
  const res = ledger.applySplit('700.HK', { ratio: '2', now: NOW })
  assert.equal(res.ok, true, res.message)
  assert.equal(ledger.state.positions['700.HK'].quantity, 200)

  // An order with no usable limit price counts as "present" but is not rescaled.
  // place() refuses to create such an order now, so seed the legacy row directly.
  const broken = makeLedger(s.dir())
  const held = broken.place({ symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 101, quote: { lastDone: 100 }, now: NOW, session: HK_OPEN })
  assert.equal(held.ok, true)
  assert.equal(held.order.status, 'Filled')
  const dead = { id: 'O-legacy-2', symbol: '700.HK', side: 'Buy', orderType: 'LO', limitPrice: null, quantity: 10, filledQuantity: 0, status: 'New', effect: 'Buy' }
  broken.state.orders.push(dead)
  const rescaled = broken.applySplit('700.HK', { ratio: 2, now: NOW })
  assert.equal(rescaled.ok, true, rescaled.message)
  assert.equal(rescaled.adjustment.ordersRescaled, 0)
  assert.equal(dead.quantity, 10)
  assert.equal(dead.limitPrice, null)
})

// ---------------------------------------------------------------------------
// applyDividend()
// ---------------------------------------------------------------------------

s.test('applyDividend: HK long position is credited gross with no withholding', () => {
  const dir = s.dir()
  const file = join(dir, 'paper.json')
  const ledger = new PaperLedger(file)
  const buy = ledger.place({ symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 101, quote: { lastDone: 100 }, now: NOW, session: HK_OPEN })
  assert.equal(buy.ok, true)
  const cashBefore = ledger.state.cash.HKD
  const res = ledger.applyDividend('700.HK', { perShare: 2, now: NOW })
  assert.equal(res.ok, true, res.message)
  assert.equal(res.adjustment.kind, 'dividend')
  assert.equal(res.adjustment.perShare, 2)
  assert.equal(res.adjustment.taxRate, 0)
  assert.deepEqual(res.adjustment.records, [
    { side: 'long', gross: 200, net: 200, pool: 'unassigned', pipeline: null, currency: 'HKD' },
  ])
  assert.equal(res.adjustment.at, NOW.toISOString())
  near(ledger.state.cash.HKD, cashBefore + 200)
  near(ledger.state.realized.unassigned, 200)
  assert.equal(ledger.state.positions['700.HK'].dividends, 200)
  assert.match(res.message, /派息/)
  assert.match(res.message, /预扣 0%/)
  const reloaded = new PaperLedger(file)
  assert.equal(reloaded.state.adjustments.length, 1)
  assert.equal(reloaded.state.positions['700.HK'].dividends, 200)
})

s.test('applyDividend: US/CN withholding by default and via an explicit rate', () => {
  const dir = s.dir()
  // Omitting taxRate used to fall into Number(null) === 0 and pay out gross;
  // a missing rate now means "use the market default" (US 30%, CN 10%).
  const usLedger = makeLedger(dir)
  const usBuy = usLedger.place({ symbol: 'AAPL.US', side: 'Buy', quantity: 10, orderType: 'LO', price: 101, quote: { lastDone: 100 }, now: NOW, session: US_OPEN })
  assert.equal(usBuy.ok, true)
  const usCash = usLedger.state.cash.USD
  const usDefault = usLedger.applyDividend('AAPL.US', { perShare: 1, now: NOW })
  assert.equal(usDefault.ok, true, usDefault.message)
  assert.equal(usDefault.adjustment.taxRate, 0.3)
  assert.equal(usDefault.adjustment.records[0].net, 7)
  const us = usLedger.applyDividend('AAPL.US', { perShare: 1, taxRate: 0.3, now: NOW })
  assert.equal(us.ok, true, us.message)
  assert.equal(us.adjustment.taxRate, 0.3)
  assert.deepEqual(us.adjustment.records[0], { side: 'long', gross: 10, net: 7, pool: 'unassigned', pipeline: null, currency: 'USD' })
  // A non-numeric rate also falls back to the market default.
  const usFallback = usLedger.applyDividend('AAPL.US', { perShare: 1, taxRate: 'abc', now: NOW })
  assert.equal(usFallback.adjustment.taxRate, 0.3)
  assert.equal(usFallback.adjustment.records[0].net, 7)
  near(usLedger.state.cash.USD, usCash + 7 + 7 + 7) // default, explicit, fallback: all net 7

  // CN: 10% withholding on gross 500 → 450, again only when passed explicitly.
  const cnLedger = makeLedger(dir)
  const cnBuy = cnLedger.place({ symbol: '600519.SH', side: 'Buy', quantity: 100, orderType: 'LO', price: 21, quote: { lastDone: 20 }, now: NOW, session: CN_OPEN })
  assert.equal(cnBuy.ok, true, cnBuy.message)
  const cnCash = cnLedger.state.cash.CNH
  const cnDefault = cnLedger.applyDividend('600519.SH', { perShare: 5, now: NOW })
  assert.equal(cnDefault.ok, true, cnDefault.message)
  assert.equal(cnDefault.adjustment.taxRate, 0.1)
  assert.equal(cnDefault.adjustment.records[0].net, 450)
  const cn = cnLedger.applyDividend('600519.SH', { perShare: 5, taxRate: 0.1, now: NOW })
  assert.equal(cn.ok, true, cn.message)
  assert.equal(cn.adjustment.taxRate, 0.1)
  assert.equal(cn.adjustment.records[0].gross, 500)
  assert.equal(cn.adjustment.records[0].net, 450)
  const cnFallback = cnLedger.applyDividend('600519.SH', { perShare: 5, taxRate: 'abc', now: NOW })
  assert.equal(cnFallback.adjustment.taxRate, 0.1)
  assert.equal(cnFallback.adjustment.records[0].net, 450)
  near(cnLedger.state.cash.CNH, cnCash + 450 + 450 + 450) // default, explicit, fallback: all net 450
})

s.test('applyDividend: explicit tax rate is clamped to [0, 0.5]', () => {
  const ledger = makeLedger(s.dir())
  const buy = ledger.place({ symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 101, quote: { lastDone: 100 }, now: NOW, session: HK_OPEN })
  assert.equal(buy.ok, true)
  const quarter = ledger.applyDividend('700.HK', { perShare: 2, taxRate: 0.25, now: NOW })
  assert.equal(quarter.adjustment.taxRate, 0.25)
  assert.equal(quarter.adjustment.records[0].net, 150)
  const clampedHigh = ledger.applyDividend('700.HK', { perShare: 2, taxRate: 9, now: NOW })
  assert.equal(clampedHigh.adjustment.taxRate, 0.5)
  assert.equal(clampedHigh.adjustment.records[0].net, 100)
  const clampedLow = ledger.applyDividend('700.HK', { perShare: 2, taxRate: -3, now: NOW })
  assert.equal(clampedLow.adjustment.taxRate, 0)
  assert.equal(clampedLow.adjustment.records[0].net, 200)
  // A non-numeric rate falls back to the market default (HK → 0).
  const fallback = ledger.applyDividend('700.HK', { perShare: 2, taxRate: 'abc', now: NOW })
  assert.equal(fallback.adjustment.taxRate, 0)
  assert.equal(fallback.adjustment.records[0].net, 200)
  assert.equal(ledger.state.positions['700.HK'].dividends, 650)
})

s.test('applyDividend: a short pays the dividend without withholding credit', () => {
  const ledger = makeLedger(s.dir())
  const opened = openShort(ledger, { pipeline: 'PL000001' })
  assert.equal(opened.ok, true)
  const cashBefore = ledger.state.cash.HKD
  const res = ledger.applyDividend('700.HK', { perShare: 1, now: NOW })
  assert.equal(res.ok, true, res.message)
  assert.equal(res.adjustment.taxRate, 0)
  assert.deepEqual(res.adjustment.records, [
    { side: 'short', gross: 100, net: -100, pool: 'short', pipeline: 'PL000001', currency: 'HKD' },
  ])
  near(ledger.state.cash.HKD, cashBefore - 100)
  near(ledger.state.realized.short, -100)
  assert.equal(ledger.state.positions['700.HK'], undefined)
  assert.match(res.message, /空头付出/)
})

s.test('applyDividend: refusals', () => {
  const ledger = makeLedger(s.dir())
  for (const perShare of [0, -1, 'abc', null]) {
    const res = ledger.applyDividend('700.HK', { perShare })
    assert.equal(res.ok, false, `perShare ${String(perShare)} should be refused`)
    assert.equal(res.code, 'BAD_AMOUNT')
    assert.match(res.message, /perShare 必须是正数/)
  }
  const missing = ledger.applyDividend('5.HK', { perShare: 1 })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'NO_POSITION')
  assert.match(missing.message, /不派息/)
})

// ---------------------------------------------------------------------------
// save()/safeSave() and persistence format
// ---------------------------------------------------------------------------

s.test('save: throws PERSIST_FAILED; safeSave only warns and returns the message', () => {
  const dir = s.dir()
  const blocker = join(dir, 'blocker')
  writeFileSync(blocker, 'x')
  const ledger = new PaperLedger(join(dir, 'paper.json'))
  ledger.file = join(blocker, 'nested', 'paper.json')
  assert.throws(
    () => ledger.save(),
    (error) => {
      assert.equal(error.code, 'PERSIST_FAILED')
      assert.match(error.message, /\[PERSIST_FAILED\]/)
      assert.match(error.message, /模拟盘账本写盘失败/)
      return true
    },
  )
  const originalWarn = console.warn
  console.warn = () => {}
  try {
    const message = ledger.safeSave()
    assert.equal(typeof message, 'string')
    assert.match(message, /PERSIST_FAILED/)
  } finally {
    console.warn = originalWarn
  }
  // A successful save returns true and leaves no temp file behind.
  assert.equal(ledger.save === undefined, false)
  const good = new PaperLedger(join(s.dir(), 'paper.json'))
  assert.equal(good.save(), true)
})

s.test('save: writes indented JSON with a trailing newline and no temp leftovers', () => {
  const dir = s.dir()
  const file = join(dir, 'nested', 'paper.json')
  const ledger = new PaperLedger(file)
  const text = readFileSync(file, 'utf8')
  assert.ok(text.endsWith('\n'))
  const raw = JSON.parse(text)
  assert.equal(raw.version, 3)
  assert.equal(typeof raw.createdAt, 'string')
  assert.equal(raw.seq, 0)
  assert.deepEqual(raw.orders, [])
  const leftovers = readdirSync(dir, { recursive: true }).filter((name) => String(name).endsWith('.tmp'))
  assert.deepEqual(leftovers, [])
  ledger.state.seq = 3
  assert.equal(ledger.save(), true)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).seq, 3)
})

// ---------------------------------------------------------------------------
// Attribution payloads and known validation gaps (documented, reported)
// ---------------------------------------------------------------------------

s.test('place: stores attribution fields, dedupes evidence snapshots and weights confidence', () => {
  const ledger = makeLedger(s.dir())
  const snapshot = Array.from({ length: 8 }, (_, index) => ({
    tier: index % 2 ? 'wire' : 'filing',
    freshness: index,
    site: `site-${index}`,
    direction: 'bullish',
  }))
  const first = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    ticketId: 'T000001',
    role: 'long',
    evidenceIds: Array.from({ length: 25 }, (_, index) => `E${index}`),
    evidenceTier: 'filing',
    reason: 'earnings beat',
    claimedConfidence: 0.9,
    evidenceSnapshot: snapshot,
    pool: 'long',
  })
  assert.equal(first.ok, true, first.message)
  assert.equal(first.order.ticketId, 'T000001')
  assert.equal(first.order.role, 'long')
  assert.equal(first.order.evidenceTier, 'filing')
  assert.equal(first.order.reason, 'earnings beat')
  assert.equal(first.order.evidenceIds.length, 20)
  assert.equal(first.order.evidenceSnapshot.length, 6)
  assert.equal(first.order.claimedConfidence, 0.9)
  assert.equal(ledger.state.positions['700.HK'].confidenceAvg, 0.9)
  assert.equal(ledger.state.positions['700.HK'].evidenceSnapshot.length, 6)
  // Duplicate site|tier pairs are dropped on the next fill.
  const duplicates = Array.from({ length: 3 }, () => ({ tier: 'wire', site: 'site-0', freshness: 1, direction: 'bullish' }))
  const second = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
    claimedConfidence: 0.5,
    evidenceSnapshot: duplicates,
    pool: 'long',
  })
  assert.equal(second.ok, true, second.message)
  const position = ledger.state.positions['700.HK']
  near(position.confidenceAvg, (0.9 * 100 + 0.5 * 100) / 200)
  // site-0|wire was new to the first snapshot, so exactly one survives the dedupe.
  assert.equal(position.evidenceSnapshot.filter((item) => item.site === 'site-0').length, 1)
})

s.test('place: a missing limit price and a lowercase side are both rejected', () => {
  // A LO without a limit price used to be parked as a dead resting order with a
  // NaN reservation; a lowercase side was parked and later read as a Sell.
  const ledger = makeLedger(s.dir())
  const noPrice = ledger.place({ symbol: '700.HK', side: 'Buy', quantity: 10, orderType: 'LO', now: NOW, session: HK_OPEN })
  assert.equal(noPrice.ok, false)
  assert.equal(noPrice.code, 'BAD_PRICE')
  assert.equal(ledger.state.orders.length, 0)

  // Reported source issue: `side` is never validated, so 'buy' is parked and
  // later interpreted as a Sell by sweep().
  const lower = makeLedger(s.dir())
  const res = lower.place({
    symbol: '700.HK',
    side: 'buy',
    quantity: 10,
    orderType: 'LO',
    price: 99,
    quote: { lastDone: 100 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'BAD_SIDE')
  assert.equal(lower.state.orders.length, 0)
})

s.test('place: refuses a symbol whose exchange suffix is not HK/US/SH/SZ', () => {
  // currencyOf() used to fall back to USD, so a Tokyo name was booked as a US
  // trade and charged SEC/TAF fees on it. Refuse instead of guessing.
  const ledger = makeLedger(s.dir(), { USD: 100_000 })
  const res = ledger.place({
    symbol: '7203.T',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 2000,
    quote: { lastDone: 2000 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'UNKNOWN_MARKET')
  assert.match(res.message, /7203\.T/)
})

// ---- fill realism: participation and queue ---------------------------------

s.test('place: a market order bigger than the day\'s volume slice is refused, not filled', () => {
  const ledger = makeLedger(s.dir(), { HKD: 1_000_000 })
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 1000,
    orderType: 'MO',
    quote: { lastDone: 100, volume: 1000 },
    now: NOW,
    session: HK_OPEN,
  })
  // 5% of 1,000 traded shares is 50; a 1,000-share market order cannot be "now".
  assert.equal(res.ok, false)
  assert.equal(res.code, 'VOLUME_LIMIT')
  assert.match(res.message, /50/)
})

s.test('place: a marketable limit order that exceeds the slice rests instead of filling whole', () => {
  const ledger = makeLedger(s.dir(), { HKD: 1_000_000 })
  const res = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 1000,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100, volume: 1000 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(res.ok, true, res.message)
  assert.equal(res.order.status, 'New')
  assert.equal(res.order.filledQuantity || 0, 0)
  // The volume at placement is stored so the sweep does not subtract nothing.
  assert.equal(res.order.volumeAtPlace, 1000)
})

s.test('sweep: a fill is capped at a slice of the day\'s volume', () => {
  const ledger = makeLedger(s.dir(), { HKD: 1_000_000 })
  const order = resting(ledger, { quantity: 1000, price: 99 })
  const now = NOW.getTime()
  const touched = ledger.sweep(
    { '700.HK': { lastDone: 98, timestamp: now, volume: 4000 } },
    { now, sessions: { HK: { open: true } } },
  )
  assert.equal(touched.length, 1)
  // 5% of 4,000 = 200 shares, not the whole 1,000.
  assert.equal(order.filledQuantity, 200)
  assert.equal(order.status, 'New')
  assert.equal(order.quantity, 800)
})

s.test('sweep: the same volume is never spent twice; more volume unlocks the rest', () => {
  const ledger = makeLedger(s.dir(), { HKD: 1_000_000 })
  const order = resting(ledger, { quantity: 1000, price: 99 })
  const now = NOW.getTime()
  const quote = (volume) => ({ '700.HK': { lastDone: 98, timestamp: now, volume } })
  const opts = { now, sessions: { HK: { open: true } } }
  ledger.sweep(quote(4000), opts)
  assert.equal(order.filledQuantity, 200)
  const repeated = ledger.sweep(quote(4000), opts)
  assert.equal(repeated.length, 0, 'the same 4,000 shares cannot fill another 200')
  assert.equal(order.filledQuantity, 200)
  ledger.sweep(quote(8000), opts)
  assert.equal(order.filledQuantity, 400, 'doubling the volume allows another 200')
})

s.test('place: a quote reporting zero volume is respected, not treated as unknown', () => {
  const ledger = makeLedger(s.dir(), { HKD: 1_000_000 })
  const limit = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 101,
    quote: { lastDone: 100, volume: 0 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(limit.ok, true, limit.message)
  assert.equal(limit.order.status, 'New', 'nothing traded, so a marketable limit cannot fill')
  const market = ledger.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'MO',
    quote: { lastDone: 100, volume: 0 },
    now: NOW,
    session: HK_OPEN,
  })
  assert.equal(market.ok, false)
  assert.equal(market.code, 'VOLUME_LIMIT')
})

s.test('sweep: a new session resets the participation budget instead of counting yesterday\'s fills', () => {
  const ledger = makeLedger(s.dir(), { HKD: 1_000_000 })
  const order = resting(ledger, { quantity: 1000, price: 99, quote: { lastDone: 100, volume: 4000 } })
  // No expiry: this test is about the volume budget across sessions, not the TTL.
  order.expiresAt = 0
  const dayOne = NOW.getTime()
  const dayTwo = new Date('2026-11-27T02:00:00.000Z').getTime()
  ledger.sweep(
    { '700.HK': { lastDone: 98, timestamp: dayOne, volume: 8000 } },
    { now: dayOne, sessions: { HK: { open: true } } },
  )
  assert.equal(order.filledQuantity, 200, '5% of the 4,000 shares after the baseline')
  ledger.sweep(
    { '700.HK': { lastDone: 98, timestamp: dayTwo, volume: 8000 } },
    { now: dayTwo, sessions: { HK: { open: true } } },
  )
  // Day two starts at baseline 0: 5% of 8,000 = 400, not 400 minus yesterday's 200.
  assert.equal(order.filledQuantity, 600)
})

s.test('sweep: fillOnTouch can still be asked for explicitly', () => {
  const ledger = makeLedger(s.dir(), { HKD: 1_000_000 })
  const order = resting(ledger, { quantity: 100, price: 99 })
  const now = NOW.getTime()
  const touched = ledger.sweep(
    { '700.HK': { lastDone: 99, timestamp: now } },
    { now, sessions: { HK: { open: true } }, fillOnTouch: true },
  )
  assert.equal(touched.length, 1)
  assert.equal(order.filledQuantity, 100)
})

await s.run()

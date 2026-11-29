// White-box suite for lib/exposure.js — the broker-side exposure soft gate.
//
// brokerExposure() turns broker positions and live buy orders into committed
// capital per currency; exposureGate() compares that with converted pool
// budgets; describeExposure() renders one paragraph for the panel. Everything
// is injected (no clock, no files, no broker connection), so the checks below
// pin exact numbers.
//
// Order fixtures follow the shape lib/broker-orders.js:brokerOrderRow emits
// (`executed` instead of `executedQuantity`, `open` already decided), plus raw
// rows that pin the status fallback used for shapes from the SDK directly.
import assert from 'node:assert/strict'
import { brokerOrderRow } from '../../lib/broker-orders.js'
import { brokerExposure, exposureGate, describeExposure } from '../../lib/exposure.js'
import { suite } from './_harness.mjs'

const s = suite('exposure')

const currencyOfSymbol = (symbol) => (symbol.endsWith('.US') ? 'USD' : 'HKD')

/** Empty result of brokerExposure(), the "nothing counted" baseline. */
const ZERO = {
  byCurrency: {},
  currencies: [],
  committed: 0,
  heldValue: 0,
  openBuyNotional: 0,
  unpriced: [],
  symbols: [],
}

const position = (over = {}) => ({ symbol: '700.HK', quantity: 100, avgCost: 100, ...over })
const buyOrder = (over = {}) => ({ symbol: '700.HK', side: 'Buy', status: 'New', quantity: 100, price: 10, ...over })

/** HKD 10 000 held (100 @ 100) + HKD 600 working buy ((100 - 40) @ 10). */
function mixedExposure() {
  return brokerExposure({
    positions: [position()],
    orders: [buyOrder({ symbol: '0005.HK', executedQuantity: 40 })],
  })
}

s.test('empty input has zero exposure and does not throw', () => {
  assert.deepEqual(brokerExposure({}), ZERO)
  assert.deepEqual(brokerExposure({ positions: null, orders: null }), ZERO)
  assert.deepEqual(brokerExposure(), ZERO)
})

s.test('long positions mark to the last price and fall back to cost; symbols dedupe', () => {
  const exposure = brokerExposure({
    positions: [
      { symbol: '700.HK', quantity: 100, avgCost: 100 }, // quoted at 120 -> 12 000
      { symbol: '0005.HK', quantity: 200, avgCost: 50 }, // no quote -> cost 50 -> 10 000
      { symbol: '700.HK', quantity: 10, avgCost: 100 }, // same symbol again -> 1 200
    ],
    priceMap: { '700.HK': 120 },
  })
  assert.deepEqual(exposure.byCurrency.HKD, {
    heldValue: 23200,
    openBuyNotional: 0,
    positions: 3,
    workingOrders: 0,
    committed: 23200,
  })
  assert.equal(exposure.heldValue, 23200)
  assert.equal(exposure.openBuyNotional, 0)
  assert.equal(exposure.committed, 23200)
  assert.deepEqual(exposure.currencies, ['HKD'])
  assert.deepEqual(exposure.symbols, ['700.HK', '0005.HK'])
  assert.deepEqual(exposure.unpriced, [])
})

s.test('a short position counts as absolute exposure, not as a negative offset', () => {
  const short = brokerExposure({
    positions: [{ symbol: 'AAPL.US', quantity: -100, avgCost: 50 }],
    currencyOf: currencyOfSymbol,
  })
  assert.deepEqual(short.byCurrency.USD, {
    heldValue: 5000,
    openBuyNotional: 0,
    positions: 1,
    workingOrders: 0,
    committed: 5000,
  })
  assert.equal(short.heldValue, 5000)
  assert.equal(short.committed, 5000)
  assert.deepEqual(short.currencies, ['USD'])

  // Long and short of the same symbol are both added, never netted.
  const both = brokerExposure({
    positions: [position({ quantity: -100 }), position({ quantity: 100 })],
  })
  assert.equal(both.byCurrency.HKD.heldValue, 20000)
  assert.equal(both.committed, 20000)
})

s.test('a working buy adds only its unfilled remainder; a sell does not add exposure', () => {
  const exposure = brokerExposure({
    orders: [
      buyOrder({ quantity: 100, executedQuantity: 40, price: 10 }),
      buyOrder({ side: 'Sell', quantity: 50, price: 10 }),
    ],
  })
  assert.deepEqual(exposure.byCurrency.HKD, {
    heldValue: 0,
    openBuyNotional: 600,
    positions: 0,
    workingOrders: 1,
    committed: 600,
  })
  assert.equal(exposure.heldValue, 0)
  assert.equal(exposure.openBuyNotional, 600)
  assert.equal(exposure.committed, 600)
  assert.deepEqual(exposure.symbols, ['700.HK'])

  assert.deepEqual(brokerExposure({ orders: [buyOrder({ side: 'Sell' })] }), ZERO)
})

s.test('open === false wins over the status: terminal rows are skipped', () => {
  const rows = [
    buyOrder({ open: false }),
    buyOrder({ status: 'Filled', open: false }),
    buyOrder({ status: 'Rejected', open: false }),
  ]
  for (const row of rows) assert.deepEqual(brokerExposure({ orders: [row] }), ZERO)

  // `open` is the normalised row's own verdict, so it wins in the other
  // direction too even when the raw status string looks terminal.
  const trusted = brokerExposure({ orders: [buyOrder({ status: 'Filled', open: true })] })
  assert.equal(trusted.openBuyNotional, 1000)
})

s.test('rows without open fall back to the WORKING status set', () => {
  // Copied from lib/exposure.js:15-27. Every one of these reserves buying power.
  const WORKING = [
    'WaitToNew',
    'PendingSubmit',
    'Submitted',
    'New',
    'PartialFilled',
    'PartiallyFilled',
    'PendingCancel',
    'WaitToCancel',
    'PendingReplace',
    'WaitToReplace',
    'DelayedNotReported',
  ]
  for (const status of WORKING) {
    assert.equal(brokerExposure({ orders: [buyOrder({ status })] }).openBuyNotional, 1000, status)
  }
  for (const status of ['Filled', 'Canceled', 'Rejected', 'Expired', 'Unknown', '', undefined]) {
    assert.deepEqual(brokerExposure({ orders: [buyOrder({ status })] }), ZERO, String(status))
  }
})

s.test('a working row with no buy/sell side is ignored', () => {
  // sideOf() only recognises Buy (buy/1) and Sell (sell/2); anything else —
  // absent, null, empty, or an unknown label — is neither and must not reserve.
  for (const side of [undefined, null, '', 'Hold', 'Margin', '3']) {
    assert.deepEqual(brokerExposure({ orders: [buyOrder({ side })] }), ZERO, String(side))
  }
  assert.equal(brokerExposure({ orders: [buyOrder({ side: 1 })] }).openBuyNotional, 1000)
  assert.equal(brokerExposure({ orders: [buyOrder({ side: 2 })] }).openBuyNotional, 0)
})

s.test('the brokerOrderRow shape (open, executed, price) is counted correctly', () => {
  const row = brokerOrderRow({
    orderId: 'O-1',
    symbol: '700.HK',
    side: 1,
    quantity: 100,
    executedQuantity: 40,
    price: 10,
    status: 'New',
  })
  assert.equal(row.open, true)
  assert.equal(row.side, 'Buy')
  assert.equal(row.executed, 40)
  assert.equal(brokerExposure({ orders: [row] }).openBuyNotional, 600)

  // A market buy has no limit price; the injected quote fills the gap.
  const marketRow = brokerOrderRow({
    orderId: 'O-2',
    symbol: '700.HK',
    side: 1,
    quantity: 100,
    executedQuantity: 40,
    price: null,
    status: 'New',
  })
  assert.equal(marketRow.price, null)
  assert.equal(brokerExposure({ orders: [marketRow], priceMap: { '700.HK': 10 } }).openBuyNotional, 600)
})

s.test('remaining comes from executedQuantity/filledQuantity/executed; non-positive rows are skipped', () => {
  const notional = (order) => brokerExposure({ orders: [order] }).openBuyNotional
  assert.equal(notional(buyOrder({ executedQuantity: 40 })), 600)
  assert.equal(notional(buyOrder({ executedQuantity: undefined, filledQuantity: 60 })), 400)
  assert.equal(notional(buyOrder({ executedQuantity: undefined, executed: 80 })), 200)

  for (const order of [
    buyOrder({ executedQuantity: 100 }), // fully filled -> remaining 0
    buyOrder({ executedQuantity: 150 }), // over-filled -> remaining negative
    buyOrder({ symbol: '' }),
    buyOrder({ quantity: undefined }),
  ]) {
    assert.deepEqual(brokerExposure({ orders: [order] }), ZERO)
  }
})

s.test('a working buy with no price and no quote is reported as unpriced', () => {
  const exposure = brokerExposure({ orders: [buyOrder({ symbol: 'AAPL.US', price: null })] })
  assert.equal(exposure.committed, 0)
  assert.equal(exposure.openBuyNotional, 0)
  assert.deepEqual(exposure.currencies, [])
  assert.deepEqual(exposure.unpriced, ['AAPL.US'])
  assert.deepEqual(exposure.symbols, ['AAPL.US'])
})

s.test('an unpriced position is reported and raises committed by nothing', () => {
  const onlyUnpriced = brokerExposure({ positions: [{ symbol: 'AAPL.US', quantity: 100 }] })
  assert.equal(onlyUnpriced.committed, 0)
  assert.equal(onlyUnpriced.heldValue, 0)
  assert.deepEqual(onlyUnpriced.currencies, [])
  assert.deepEqual(onlyUnpriced.unpriced, ['AAPL.US'])
  assert.deepEqual(onlyUnpriced.symbols, ['AAPL.US'])

  const mixed = brokerExposure({
    positions: [
      position({ quantity: 10, avgCost: 100 }),
      { symbol: 'AAPL.US', quantity: 5 },
      { symbol: 'AAPL.US', quantity: 1 },
    ],
    currencyOf: currencyOfSymbol,
  })
  assert.equal(mixed.byCurrency.HKD.heldValue, 1000)
  assert.equal(mixed.heldValue, 1000)
  assert.deepEqual(mixed.currencies, ['HKD'])
  assert.deepEqual(mixed.unpriced, ['AAPL.US']) // deduped
})

s.test('position symbols, quantities and costs are normalised; currencies default/upper-case', () => {
  const exposure = brokerExposure({
    positions: [
      { code: ' 0005.hk ', quantity: '2', averageCost: '50' }, // code fallback -> 100
      { symbol: '0005.HK', availableQuantity: 1, avgCost: 50 }, // availableQuantity -> 50
      { symbol: '0005.HK', quantity: 0, avgCost: 10 }, // zero -> skipped
      { symbol: '0005.HK', quantity: 'abc', avgCost: 10 }, // non-numeric -> skipped
      { symbol: '0005.HK', avgCost: 10 }, // no quantity -> skipped
      { symbol: '700.HK', quantity: 1, costPrice: 20 }, // costPrice fallback -> 20
    ],
  })
  assert.deepEqual(exposure.byCurrency.HKD, {
    heldValue: 170,
    openBuyNotional: 0,
    positions: 3,
    workingOrders: 0,
    committed: 170,
  })
  assert.deepEqual(exposure.symbols, ['0005.HK', '700.HK'])
  assert.deepEqual(exposure.unpriced, [])

  // Falsy currency codes fall back to HKD; the bucket key is upper-cased.
  const defaulted = brokerExposure({ positions: [position({ quantity: 1 })], currencyOf: () => null })
  assert.deepEqual(defaulted.currencies, ['HKD'])
  const lower = brokerExposure({
    positions: [{ symbol: 'AAPL.US', quantity: 1, avgCost: 10 }],
    currencyOf: () => 'usd',
  })
  assert.deepEqual(lower.currencies, ['USD'])
  // A non-object priceMap is ignored, not crashed on.
  assert.equal(brokerExposure({ positions: [position({ quantity: 1, avgCost: 10 })], priceMap: 'nope' }).heldValue, 10)
})

s.test('non-object entries in positions/orders are ignored', () => {
  const exposure = brokerExposure({
    positions: [null, undefined, 'nope', 7, position({ quantity: 1, avgCost: 10 })],
    orders: [null, 'x', 3, buyOrder({ quantity: 1, price: 10 })],
  })
  assert.equal(exposure.heldValue, 10)
  assert.equal(exposure.openBuyNotional, 10)
  assert.equal(exposure.committed, 20)
})

s.test('gate: committed within budget is ok with positive headroom', () => {
  const gate = exposureGate({ exposure: mixedExposure(), budgets: { HKD: 20000 } })
  assert.deepEqual(gate.rows, [
    { currency: 'HKD', committed: 10600, pending: 0, projected: 10600, budget: 20000, verdict: 'ok', headroom: 9400 },
  ])
  assert.deepEqual(gate.blocking, [])
  assert.equal(gate.any, false)
  assert.equal(gate.label, '券商持仓与未成交买入都在预算内。')

  // No arguments at all is the same empty gate.
  assert.deepEqual(exposureGate(), {
    rows: [],
    blocking: [],
    any: false,
    label: '券商持仓与未成交买入都在预算内。',
  })
})

s.test('gate: committed over budget is over, blocking, and labelled', () => {
  const gate = exposureGate({ exposure: mixedExposure(), budgets: { HKD: 10000 } })
  assert.deepEqual(gate.rows, [
    { currency: 'HKD', committed: 10600, pending: 0, projected: 10600, budget: 10000, verdict: 'over', headroom: -600 },
  ])
  assert.deepEqual(gate.blocking, [
    { currency: 'HKD', committed: 10600, pending: 0, projected: 10600, budget: 10000, verdict: 'over', headroom: -600 },
  ])
  assert.equal(gate.any, true)
  assert.equal(gate.label, '券商持仓＋未成交买入已超出预算：HKD 超 600')
})

s.test('gate: missing budget is unknown; a budget without exposure is ok with full headroom', () => {
  const noBudget = exposureGate({ exposure: mixedExposure(), budgets: {} })
  assert.deepEqual(noBudget.rows, [
    { currency: 'HKD', committed: 10600, pending: 0, projected: 10600, budget: null, verdict: 'unknown', headroom: null },
  ])
  assert.deepEqual(noBudget.blocking, [])
  assert.equal(noBudget.any, false)

  const budgetElsewhere = exposureGate({ exposure: mixedExposure(), budgets: { USD: 5000 } })
  assert.deepEqual(budgetElsewhere.rows, [
    { currency: 'HKD', committed: 10600, pending: 0, projected: 10600, budget: null, verdict: 'unknown', headroom: null },
    { currency: 'USD', committed: 0, pending: 0, projected: 0, budget: 5000, verdict: 'ok', headroom: 5000 },
  ])
  assert.equal(budgetElsewhere.any, false)
})

s.test('gate: committed exactly at the budget is ok with zero headroom', () => {
  const gate = exposureGate({ exposure: mixedExposure(), budgets: { HKD: 10600 } })
  assert.deepEqual(gate.rows, [
    { currency: 'HKD', committed: 10600, pending: 0, projected: 10600, budget: 10600, verdict: 'ok', headroom: 0 },
  ])
  assert.equal(gate.any, false)
})

s.test('gate: null/undefined/non-numeric/non-positive budgets fall to unknown without throwing', () => {
  const exposure = brokerExposure({ positions: [position({ quantity: 1, avgCost: 100 })] }) // HKD 100
  const gate = exposureGate({
    exposure,
    budgets: { HKD: null, USD: undefined, EUR: 'x', JPY: '', GBP: Number.NaN, NZD: -100, CHF: '5000' },
  })
  assert.deepEqual(gate.rows.map((row) => row.currency), ['CHF', 'EUR', 'GBP', 'HKD', 'JPY', 'NZD', 'USD'])
  const rows = Object.fromEntries(gate.rows.map((row) => [row.currency, row]))
  assert.deepEqual(rows.CHF, { currency: 'CHF', committed: 0, pending: 0, projected: 0, budget: 5000, verdict: 'ok', headroom: 5000 })
  assert.deepEqual(rows.HKD, { currency: 'HKD', committed: 100, pending: 0, projected: 100, budget: null, verdict: 'unknown', headroom: null })
  for (const code of ['EUR', 'GBP', 'JPY', 'NZD', 'USD']) {
    assert.deepEqual(
      rows[code],
      { currency: code, committed: 0, pending: 0, projected: 0, budget: null, verdict: 'unknown', headroom: null },
      code,
    )
  }
  assert.equal(gate.any, false)
  assert.deepEqual(gate.blocking, [])
})

s.test('gate: a prospective buy is counted in projected, so the buy itself can be refused', () => {
  // 10 600 committed against a 11 000 budget: a further 1 000 buy must be over,
  // even though the account on its own still fits.
  const gate = exposureGate({
    exposure: mixedExposure(),
    budgets: { HKD: 11000 },
    prospective: { currency: 'HKD', notional: 1000 },
  })
  assert.deepEqual(gate.rows, [
    {
      currency: 'HKD',
      committed: 10600,
      pending: 1000,
      projected: 11600,
      budget: 11000,
      verdict: 'over',
      headroom: -600,
    },
  ])
  assert.equal(gate.any, true)
  assert.equal(gate.label, '券商持仓＋未成交买入（含本笔）已超出预算：HKD 超 600')

  // A buy that still fits keeps the old verdict and the old label.
  const fits = exposureGate({
    exposure: mixedExposure(),
    budgets: { HKD: 20000 },
    prospective: { currency: 'HKD', notional: 1000 },
  })
  assert.equal(fits.rows[0].projected, 11600)
  assert.equal(fits.rows[0].verdict, 'ok')
  assert.equal(fits.rows[0].headroom, 8400)
  assert.equal(fits.any, false)

  // Another currency's buy leaves this currency's row alone.
  const elsewhere = exposureGate({
    exposure: mixedExposure(),
    budgets: { HKD: 20000, USD: 5000 },
    prospective: { currency: 'USD', notional: 4000 },
  })
  const byCode = Object.fromEntries(elsewhere.rows.map((row) => [row.currency, row]))
  assert.equal(byCode.HKD.pending, 0)
  assert.equal(byCode.HKD.projected, 10600)
  assert.equal(byCode.USD.pending, 4000)
  assert.equal(byCode.USD.projected, 4000)

  // Junk prospects are ignored instead of failing the gate.
  for (const prospective of [null, undefined, {}, { currency: 'HKD' }, { currency: 'HKD', notional: 0 }, { currency: 'HKD', notional: Number.NaN }, { notional: 500 }]) {
    const flat = exposureGate({ exposure: mixedExposure(), budgets: { HKD: 20000 }, prospective })
    assert.equal(flat.rows[0].pending, 0)
    assert.equal(flat.rows[0].projected, 10600)
  }
})


s.test('describeExposure: empty book prints the empty-state sentence', () => {
  assert.equal(describeExposure(brokerExposure({})), '券商账户没有可计价的持仓或未成交买入。')
  assert.equal(describeExposure(brokerExposure({ positions: [], orders: [] })), '券商账户没有可计价的持仓或未成交买入。')
})

s.test('describeExposure: prints the per-currency committed total', () => {
  const exposure = mixedExposure()
  const gate = exposureGate({ exposure, budgets: { HKD: 20000 } })
  assert.equal(describeExposure(exposure, gate), '券商账户已占用：HKD 10600。')
})

s.test('describeExposure: marks over-budget currencies and lists unpriced symbols', () => {
  const exposure = mixedExposure()
  const overGate = exposureGate({ exposure, budgets: { HKD: 10000 } })
  assert.equal(describeExposure(exposure, overGate), '券商账户已占用：HKD 10600（超预算 600）。')

  const unpricedExposure = brokerExposure({
    positions: [position({ quantity: 10, avgCost: 100 }), { symbol: 'AAPL.US', quantity: 5 }],
    currencyOf: currencyOfSymbol,
  })
  const gate = exposureGate({ exposure: unpricedExposure, budgets: { HKD: 5000 } })
  assert.equal(describeExposure(unpricedExposure, gate), '券商账户已占用：HKD 1000；AAPL.US 没有价格，未计入。')
})

s.test('describeExposure: multiple currencies print in sorted order', () => {
  const exposure = brokerExposure({
    positions: [
      { symbol: 'AAPL.US', quantity: 2, avgCost: 1000 }, // USD 2 000, inserted first
      { symbol: '700.HK', quantity: 10, avgCost: 100 }, // HKD 1 000
    ],
    currencyOf: currencyOfSymbol,
  })
  assert.deepEqual(exposure.currencies, ['HKD', 'USD'])
  const gate = exposureGate({ exposure, budgets: { HKD: 1500, USD: 2000 } })
  assert.equal(describeExposure(exposure, gate), '券商账户已占用：HKD 1000，USD 2000。')
})

s.test('describeExposure: a flat book and null/undefined input stay readable', () => {
  // Only zero-quantity rows: nothing is held, so the empty-state sentence is right.
  const flat = brokerExposure({ positions: [position({ quantity: 0 })] })
  assert.deepEqual(flat, ZERO)
  assert.equal(describeExposure(flat), '券商账户没有可计价的持仓或未成交买入。')
  assert.equal(describeExposure(null), '券商账户没有可计价的持仓或未成交买入。')
  assert.equal(describeExposure(undefined), '券商账户没有可计价的持仓或未成交买入。')
  assert.equal(describeExposure({}), '券商账户没有可计价的持仓或未成交买入。')
  assert.equal(describeExposure({ currencies: [] }), '券商账户没有可计价的持仓或未成交买入。')
})

// The gate is optional: the tool-side callers have an exposure but no budget
// rows to compare against, and they still must not print 0 for a book that
// holds money. The amount comes from the exposure itself when the gate is absent.
s.test('describeExposure without a gate still prints what the account holds', () => {
  const exposure = mixedExposure()
  assert.equal(exposure.committed, 10600)
  assert.equal(describeExposure(exposure), '券商账户已占用：HKD 10600。')
})

await s.run()

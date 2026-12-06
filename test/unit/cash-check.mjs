import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { cashCheck, describeCashCheck } from '../../lib/cash-check.js'

const s = suite('cash-check')

const initialCash = { HKD: 100_000 }

s.test('cash rebuilt from fills matches the stored pot', () => {
  const state = {
    cash: { HKD: 95_000 },
    orders: [
      { side: 'Buy', currency: 'HKD', filledQuantity: 100, filledNotional: 5_000, feesTotal: 0, avgFillPrice: 50 },
    ],
  }
  const out = cashCheck({ state, initialCash })
  assert.equal(out.ok, true)
  assert.equal(out.fills, 1)
  assert.deepEqual(out.byCurrency, [{ currency: 'HKD', expected: 95_000, actual: 95_000, diff: 0 }])
})

s.test('a hand-edited cash pot is reported with the exact gap', () => {
  const state = {
    cash: { HKD: 96_000 },
    orders: [{ side: 'Buy', currency: 'HKD', filledQuantity: 100, filledNotional: 5_000, feesTotal: 0 }],
  }
  const out = cashCheck({ state, initialCash })
  assert.equal(out.ok, false)
  assert.equal(out.byCurrency[0].diff, 1_000)
  assert.match(describeCashCheck(out), /CASH_MISMATCH/)
  assert.match(describeCashCheck(out), /差 1000/)
})

s.test('fees and both directions are included', () => {
  const state = {
    cash: { HKD: 100_050 },
    orders: [
      { side: 'Buy', currency: 'HKD', filledQuantity: 100, filledNotional: 10_000, feesTotal: 50 },
      { side: 'Sell', currency: 'HKD', filledQuantity: 100, filledNotional: 10_100, feesTotal: 0 },
    ],
  }
  const out = cashCheck({ state, initialCash })
  assert.equal(out.ok, true)
  assert.equal(out.byCurrency[0].expected, 100_050)
})

s.test('an empty book skips instead of claiming a mismatch', () => {
  const out = cashCheck({ state: { cash: { HKD: 100_000 }, orders: [] }, initialCash })
  assert.equal(describeCashCheck(out), '现金对账：账本里还没有成交，跳过。')
})

s.test('a missing stored currency is a real gap, not a crash', () => {
  const out = cashCheck({ state: { cash: {}, orders: [] }, initialCash })
  assert.equal(out.ok, false)
  assert.equal(out.byCurrency[0].currency, 'HKD')
  assert.equal(out.byCurrency[0].actual, 0)
})

s.test('nested historical fees reconcile both sides of the HKD round trip', () => {
  const out = cashCheck({ initialCash: { HKD: 1_000_000 }, state: {
    cash: { HKD: 999987.63 },
    orders: [
      { side: 'Buy', filledQuantity: 1, avgFillPrice: 87.05, commission: 3, fees: { total: 6.01 } },
      { side: 'Sell', filledQuantity: 1, avgFillPrice: 86.70, commission: 3, fees: { total: 6.01 } },
    ],
  } })
  assert.deepEqual(out, { ok: true, fills: 2, byCurrency: [{ currency: 'HKD', expected: 999987.63, actual: 999987.63, diff: 0 }] })
})

s.test('cumulative partial-fill fees take precedence, with commission-only fallback', () => {
  const out = cashCheck({ initialCash, state: { cash: { HKD: 99890 }, orders: [
    { side: 'Buy', filledQuantity: 2, filledNotional: 80, feesTotal: 7, fees: { total: 4 }, commission: 3 },
    { side: 'Buy', filledQuantity: 1, filledNotional: 20, commission: 3 },
  ] } })
  assert.equal(out.ok, true)
})

await s.run()

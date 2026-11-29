import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { priceLivePositions } from '../../lib/position-pricing.js'

const s = suite('position-pricing')

s.test('prices a position from lastDone and avgCost', () => {
  const { positions, totals } = priceLivePositions(
    [{ symbol: '700.HK', name: '腾讯', quantity: 100, available: 80, avgCost: 400, currency: 'HKD' }],
    { '700.HK': { lastDone: 500 } },
  )
  assert.equal(positions[0].lastPrice, 500)
  assert.equal(positions[0].marketValue, 50_000)
  assert.equal(positions[0].unrealizedPnl, 10_000)
  assert.equal(positions[0].unrealizedPct, 0.25)
  assert.equal(positions[0].book, 'broker')
  assert.deepEqual(totals, [{ currency: 'HKD', marketValue: 50_000, unrealizedPnl: 10_000 }])
})

s.test('falls back to costPrice and defaults the currency to HKD', () => {
  const { positions } = priceLivePositions(
    [{ symbol: 'AAPL.US', quantity: 2, costPrice: 200 }],
    { 'AAPL.US': { lastDone: 210 } },
  )
  assert.equal(positions[0].avgCost, 200)
  assert.equal(positions[0].currency, 'HKD')
  assert.equal(positions[0].unrealizedPnl, 20)
})

s.test('a missing quote leaves derived numbers NaN', () => {
  const { positions, totals } = priceLivePositions(
    [{ symbol: '700.HK', quantity: 100, avgCost: 400, currency: 'HKD' }],
    {},
  )
  assert.ok(Number.isNaN(positions[0].lastPrice))
  assert.ok(Number.isNaN(positions[0].marketValue))
  assert.ok(Number.isNaN(positions[0].unrealizedPnl))
  assert.ok(Number.isNaN(positions[0].unrealizedPct))
  assert.deepEqual(totals, [{ currency: 'HKD', marketValue: 0, unrealizedPnl: 0 }])
})

s.test('totals are bucketed by currency and skip unpriceable rows', () => {
  const { totals } = priceLivePositions(
    [
      { symbol: '700.HK', quantity: 100, avgCost: 400, currency: 'HKD' },
      { symbol: '9988.HK', quantity: 10, avgCost: 100, currency: 'HKD' },
      { symbol: 'AAPL.US', quantity: 1, avgCost: 200, currency: 'USD' },
      { symbol: 'MISSING.HK', quantity: 5, avgCost: 1, currency: 'HKD' },
    ],
    {
      '700.HK': { lastDone: 500 },
      '9988.HK': { lastDone: 90 },
      'AAPL.US': { lastDone: 220 },
    },
  )
  assert.deepEqual(totals, [
    { currency: 'HKD', marketValue: 50_900, unrealizedPnl: 9_900 },
    { currency: 'USD', marketValue: 220, unrealizedPnl: 20 },
  ])
})

s.test('a non-positive cost still prices the position but skips the pct', () => {
  const { positions } = priceLivePositions(
    [{ symbol: '700.HK', quantity: 100, avgCost: 0, currency: 'HKD' }],
    { '700.HK': { lastDone: 500 } },
  )
  assert.equal(positions[0].unrealizedPnl, 50_000)
  assert.ok(Number.isNaN(positions[0].unrealizedPct))
})

await s.run()

import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { limitsView } from '../../lib/limits-view.js'

const s = suite('limits-view')

const settings = {
  maxOrderNotional: { HKD: 100000, USD: 12000 },
  maxDailyOrders: 5,
  maxDailyNotional: { HKD: 300000 },
  allowShort: 1,
  slippageBps: 8,
  allowOffHoursOrders: 0,
  maxPriceDriftPct: 0.5,
  minConfidence: 0.65,
  targetConfidence: 0.9,
  stopLossPct: -0.08,
  takeProfitPct: 0.2,
  maxHoldDays: 10,
}

s.test('keeps numeric headlines and per-currency tables separate', () => {
  const view = limitsView({
    settings,
    limitFor: (value, currency) => (typeof value === 'object' ? value[currency] : value),
    dailyCount: (currency) => (currency === 'HKD' ? 2 : 0),
    dailyNotionalToday: (currency) => (currency === 'HKD' ? 25000 : 0),
    dailyUsage: () => ({ HKD: { count: 2, notional: 25000 } }),
  })
  assert.equal(view.maxOrderNotional, 100000)
  assert.deepEqual(view.maxOrderNotionalByCurrency, { HKD: 100000, USD: 12000 })
  assert.equal(view.dailyOrders, 2)
  assert.equal(view.dailyNotional, 25000)
  assert.deepEqual(view.dailyByCurrency, { HKD: { count: 2, notional: 25000 } })
})

s.test('booleans are coerced from stored flags', () => {
  const view = limitsView({
    settings,
    limitFor: (value) => value,
    dailyCount: () => 0,
    dailyNotionalToday: () => 0,
    dailyUsage: () => ({}),
  })
  assert.equal(view.allowShort, true)
  assert.equal(view.allowOffHoursOrders, false)
})

s.test('scalar limits pass through untouched', () => {
  const view = limitsView({
    settings,
    limitFor: (value) => value,
    dailyCount: () => 0,
    dailyNotionalToday: () => 0,
    dailyUsage: () => ({}),
  })
  assert.equal(view.slippageBps, 8)
  assert.equal(view.maxPriceDriftPct, 0.5)
  assert.equal(view.stopLossPct, -0.08)
  assert.equal(view.maxHoldDays, 10)
})

await s.run()

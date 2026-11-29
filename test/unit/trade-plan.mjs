// White-box tests for lib/trade-plan.js: reward/risk from targets or guards.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { proposalTradePlan } from '../../lib/trade-plan.js'

const s = suite('trade-plan')

s.test('without targets it falls back to the guard thresholds', () => {
  const plan = proposalTradePlan({}, { side: 'Buy', price: 100 }, null, { takeProfitPct: 0.2, stopLossPct: -0.08 })
  assert.equal(plan.entry, 100)
  assert.equal(plan.rewardPct, 0.2)
  assert.equal(plan.riskPct, 0.08)
  assert.equal(plan.rewardRisk, 2.5)
  assert.equal(plan.source, '护栏阈值')
})

s.test('a buy target/stop are measured from the entry', () => {
  const plan = proposalTradePlan({ targetPrice: 120, stopPrice: 90 }, { side: 'Buy', price: 100 }, null)
  assert.equal(plan.rewardPct, 0.2)
  assert.equal(plan.riskPct, 0.1)
  assert.equal(plan.source, '提案目标/止损')
})

s.test('a sell target/stop are inverted', () => {
  const plan = proposalTradePlan({ targetPrice: 80, stopPrice: 110 }, { side: 'Sell', price: 100 }, null)
  assert.equal(plan.rewardPct, 0.2)
  assert.equal(plan.riskPct, 0.1)
})

s.test('half a plan and a direction mismatch are refused', () => {
  assert.throws(() => proposalTradePlan({ targetPrice: 120 }, { side: 'Buy', price: 100 }, null), /\[BAD_TRADE_PLAN\]/)
  assert.throws(() => proposalTradePlan({ targetPrice: 90, stopPrice: 80 }, { side: 'Buy', price: 100 }, null), /方向不一致/)
})

s.test('a snapshot price is used when the order has no limit price', () => {
  const plan = proposalTradePlan({}, { side: 'Buy', price: 0 }, { lastDone: 50 })
  assert.equal(plan.entry, 50)
})

await s.run()

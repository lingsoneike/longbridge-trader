// White-box tests for lib/risk-reduction.js: when a Sell counts as an exit.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { isRiskReducing } from '../../lib/risk-reduction.js'

const s = suite('risk-reduction')
const sell = (quantity) => ({ symbol: '700.HK', side: 'Sell', quantity })

s.test('buys and zero sizes are never exits', () => {
  assert.equal(isRiskReducing({ side: 'Buy', quantity: 100 }, { mode: 'paper' }), false)
  assert.equal(isRiskReducing(sell(0), { mode: 'paper' }), false)
  assert.equal(isRiskReducing(sell(-5), { mode: 'paper' }), false)
})

s.test('paper mode with shorting disabled: any sell is an exit', () => {
  assert.equal(isRiskReducing(sell(100), { mode: 'paper', paperHeld: 0, allowShort: false }), true)
})

s.test('paper mode with shorting enabled needs a real holding', () => {
  assert.equal(isRiskReducing(sell(100), { mode: 'paper', paperHeld: 40, allowShort: true }), false)
  assert.equal(isRiskReducing(sell(100), { mode: 'paper', paperHeld: 100 }), true)
})

s.test('broker modes fail closed without a readable holding', () => {
  assert.equal(isRiskReducing(sell(100), { mode: 'live', liveHeld: null }), false)
  assert.equal(isRiskReducing(sell(100), { mode: 'live', liveHeld: 50 }), false)
  assert.equal(isRiskReducing(sell(100), { mode: 'broker-paper', liveHeld: 100 }), true)
})

await s.run()

// The parity contract in docs/parity.md, checked where it can be checked offline.
// Differences that need a broker connection are documented, not asserted here.
import assert from 'node:assert/strict'
import { suite } from './unit/_harness.mjs'
import { capabilitiesFor } from '../lib/capabilities.js'
import { estimateFees } from '../lib/costs.js'
import { boardLot } from '../lib/market.js'
import { brokerGuardRows } from '../lib/broker-guard.js'

const s = suite('parity')

s.test('limits are a venue property: paper and live enforce, broker-paper does not', () => {
  assert.equal(capabilitiesFor('paper').limits, true)
  assert.equal(capabilitiesFor('live').limits, true)
  assert.equal(capabilitiesFor('broker-paper').limits, false)
  assert.equal(capabilitiesFor('paper').guard, 'apply')
  assert.equal(capabilitiesFor('live').guard, 'report')
})

s.test('board lot is one function, so paper and broker review cannot disagree', () => {
  assert.equal(boardLot('700.HK', { quote: { lotSize: 500 }, config: {} }), 500)
  assert.equal(boardLot('AAPL.US', { quote: {}, config: {} }), 1)
  assert.equal(boardLot('700.HK', { quote: {}, config: {} }), null)
})

s.test('fees come from the one cost table shared with backtests', () => {
  const fee = estimateFees({ market: 'HK', side: 'BUY', quantity: 100, price: 400 })
  assert.ok(fee.total > 0)
  assert.equal(fee.total, fee.lines.reduce((sum, line) => sum + line.amount, 0))
  assert.ok(fee.lines.some((line) => line.code === 'COMMISSION'))
})

s.test('broker guard rows cannot use hold-days because broker positions have no openedAt', () => {
  const out = brokerGuardRows([{ symbol: '700.HK', quantity: 100, avgCost: 400 }], {
    priceMap: { '700.HK': { lastDone: 360 } },
    stopLossPct: -0.08,
    takeProfitPct: 0.2,
  })
  assert.equal(out.rows.length, 1)
  assert.ok(out.rows[0].triggers.includes('STOP_LOSS'))
  assert.ok(!out.rows[0].triggers.includes('MAX_HOLD'))
})

await s.run()

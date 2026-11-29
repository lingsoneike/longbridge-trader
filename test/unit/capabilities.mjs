// White-box tests for lib/capabilities.js.
//
// The table is small but load-bearing: every panel card decides what to show by
// reading it, so a flipped field silently mislabels the ledger.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { capabilitiesFor, CAPABILITY_KEYS } from '../../lib/capabilities.js'

const s = suite('capabilities')
const modes = ['paper', 'broker-paper', 'live']

s.test('every mode returns exactly the documented keys', () => {
  for (const mode of modes) {
    const caps = capabilitiesFor(mode)
    assert.deepEqual(Object.keys(caps).sort(), [...CAPABILITY_KEYS].sort())
  }
})

s.test('paper is the local book with every gate enforced', () => {
  const caps = capabilitiesFor('paper')
  assert.equal(caps.ledger, 'local')
  assert.equal(caps.orders, 'local')
  assert.equal(caps.cancel, 'local')
  assert.equal(caps.limits, true)
  assert.equal(caps.pools, 'enforced')
  assert.equal(caps.guard, 'apply')
  assert.equal(caps.rebalance, 'apply')
  assert.equal(caps.performance, 'local')
  assert.equal(caps.confirmCode, false)
  assert.equal(caps.shadowBook, false)
})

s.test('live is the broker book with the live-only extras', () => {
  const caps = capabilitiesFor('live')
  assert.equal(caps.ledger, 'broker')
  assert.equal(caps.orders, 'broker')
  assert.equal(caps.cancel, 'broker-own')
  assert.equal(caps.limits, true)
  assert.equal(caps.pools, 'advisory')
  assert.equal(caps.guard, 'report')
  assert.equal(caps.rebalance, 'none')
  assert.equal(caps.performance, 'broker')
  assert.equal(caps.confirmCode, true)
  assert.equal(caps.shadowBook, true)
})

s.test('broker-paper reads the broker but skips limits and the confirm code', () => {
  const caps = capabilitiesFor('broker-paper')
  assert.equal(caps.ledger, 'broker')
  assert.equal(caps.orders, 'broker')
  assert.equal(caps.cancel, 'broker-own')
  assert.equal(caps.limits, false, 'longbridge paper does not enforce plugin limits')
  assert.equal(caps.pools, 'advisory')
  assert.equal(caps.guard, 'report')
  assert.equal(caps.rebalance, 'none')
  assert.equal(caps.performance, 'broker')
  assert.equal(caps.confirmCode, false)
  assert.equal(caps.shadowBook, false, 'a longbridge paper fill is not a shadow order')
})

s.test('an unknown mode degrades to the local book rather than claiming broker data', () => {
  const caps = capabilitiesFor('nonsense')
  assert.equal(caps.ledger, 'local')
  assert.equal(caps.orders, 'local')
  assert.equal(caps.limits, false)
  assert.equal(caps.performance, 'local')
})

s.test('the table is pure: two calls never share state', () => {
  const first = capabilitiesFor('paper')
  first.ledger = 'broker'
  assert.equal(capabilitiesFor('paper').ledger, 'local')
})

await s.run()

import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { orderTruthOf, cancelledOrderTruth, unfilledShare } from '../../lib/order-truth.js'

const s = suite('unit-order-truth')

s.test('orderTruthOf reads the common gateway spellings and clamps', () => {
  assert.deepEqual(orderTruthOf({ quantity: 100, filledQuantity: 40, status: 'PartialFilled' }), {
    quantity: 100,
    filled: 40,
    status: 'PartialFilled',
  })
  assert.deepEqual(orderTruthOf({ totalQuantity: 200, executedQuantity: 250 }), { quantity: 200, filled: 200, status: '' })
  assert.equal(orderTruthOf({}), null)
  assert.equal(orderTruthOf(null), null)
})

s.test('a broker row without a filled figure stays unknown', () => {
  assert.deepEqual(orderTruthOf({ quantity: 100 }), { quantity: 100, filled: null, status: '' })
})

s.test('cancelledOrderTruth returns null when the broker cannot answer', async () => {
  assert.equal(await cancelledOrderTruth({}, 'X'), null)
  assert.equal(await cancelledOrderTruth({ orderDetail: async () => { throw new Error('boom') } }, 'X'), null)
  const row = await cancelledOrderTruth({ orderDetail: async () => ({ quantity: 100, filledQuantity: 25 }) }, 'X')
  assert.deepEqual(row, { quantity: 100, filled: 25, status: '' })
})

s.test('unfilledShare releases only the part that never traded', () => {
  const order = { quantity: 100, notional: 10000 }
  assert.equal(unfilledShare(order, { quantity: 100, filled: 40 }), 6000)
  assert.equal(unfilledShare(order, { quantity: 100, filled: 100 }), 0)
  assert.equal(unfilledShare(order, { quantity: 100, filled: null }), 0)
  assert.equal(unfilledShare(order, null), 0)
})

await s.run()

import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { paperOrderRow, paperRestingRow } from '../../lib/paper-orders.js'

const s = suite('paper-orders')
const order = {
  id: 'P000001',
  symbol: '700.HK',
  side: 'Buy',
  quantity: 100,
  limitPrice: 410,
  pool: 'short',
  currency: 'HKD',
}

s.test('orders card marks a local resting order as open and cancelable', () => {
  const row = paperOrderRow(order)
  assert.equal(row.price, 410)
  assert.equal(row.status, 'New')
  assert.equal(row.statusLabel, '挂单')
  assert.equal(row.open, true)
  assert.equal(row.cancelable, true)
  assert.equal(row.pool, 'short')
})

s.test('orders card tolerates a market order without a limit price', () => {
  const row = paperOrderRow({ ...order, limitPrice: undefined, pool: undefined })
  assert.equal(row.price, null)
  assert.equal(row.pool, null)
})

s.test('resting row keeps the compact trade-page shape', () => {
  assert.deepEqual(paperRestingRow(order), {
    id: 'P000001',
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    limitPrice: 410,
    pool: 'short',
    currency: 'HKD',
  })
})

await s.run()

import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  channelPositions,
  countOpenHoldings,
  selectBuyingPower,
  sumHeldQuantity,
} from '../../lib/broker-holdings.js'

const s = suite('broker-holdings')

s.test('buying power skips other currencies and non-numeric rows', () => {
  const rows = [
    { currency: 'USD', buyPower: 500 },
    { currency: 'HKD', netAssets: 9_999_999 },
    { currency: 'HKD', buyPower: '12500.5' },
  ]
  assert.equal(selectBuyingPower(rows, 'hkd'), 12500.5)
})

s.test('buying power returns null when nothing usable is present', () => {
  assert.equal(selectBuyingPower([{ currency: 'USD', buyPower: 1 }], 'HKD'), null)
  assert.equal(selectBuyingPower([], 'HKD'), null)
  assert.equal(selectBuyingPower(null, 'HKD'), null)
})

s.test('a row without a currency code is accepted when no currency was asked', () => {
  assert.equal(selectBuyingPower([{ buyPower: 7 }], null), 7)
})

s.test('held quantity matches the symbol case-insensitively', () => {
  const rows = [{ symbol: '700.hk', quantity: 300, availableQuantity: 200 }]
  assert.equal(sumHeldQuantity(rows, '700.HK'), 200)
  assert.equal(sumHeldQuantity(rows, '9988.HK'), 0)
})

s.test('frozen shares are excluded when availability is known', () => {
  const rows = [
    { symbol: '700.HK', quantity: 300, availableQuantity: 100 },
    { symbol: '700.HK', quantity: 50, availableQuantity: 50 },
  ]
  assert.equal(sumHeldQuantity(rows, '700.HK'), 150)
})

s.test('missing availability counts the full holding', () => {
  const rows = [{ symbol: '700.HK', quantity: 300 }]
  assert.equal(sumHeldQuantity(rows, '700.HK'), 300)
})

s.test('over-reported availability cannot inflate the holding', () => {
  const rows = [{ symbol: '700.HK', quantity: 100, availableQuantity: 500 }]
  assert.equal(sumHeldQuantity(rows, '700.HK'), 100)
})

s.test('custom accessors cover the CLI field names', () => {
  const rows = [{ symbol: '700.HK', qty: 300, available: 120 }]
  assert.equal(sumHeldQuantity(rows, '700.HK', {
    quantityOf: (row) => row.qty,
    availableOf: (row) => row.available,
  }), 120)
})

s.test('an empty symbol yields null', () => {
  assert.equal(sumHeldQuantity([{ symbol: '700.HK', quantity: 1 }], '  '), null)
})



s.test('channelPositions flattens channels and tolerates odd shapes', () => {
  const flat = channelPositions({
    channels: [
      { positions: [{ symbol: '700.HK' }, { symbol: '9988.HK' }] },
      { positions: [{ symbol: 'AAPL.US' }] },
      { positions: null },
    ],
  })
  assert.deepEqual(flat.map((row) => row.symbol), ['700.HK', '9988.HK', 'AAPL.US'])
  assert.deepEqual(channelPositions({}), [])
  assert.deepEqual(channelPositions(null), [])
})

s.test('countOpenHoldings counts shorts but not flat rows', () => {
  assert.equal(countOpenHoldings([{ quantity: '100' }, { quantity: '-3' }, { quantity: 0 }]), 2)
  assert.equal(countOpenHoldings([], {}), 0)
  assert.equal(countOpenHoldings(null), 0)
  assert.equal(countOpenHoldings([{ qty: 5 }], { quantityOf: (row) => row.qty }), 1)
})
await s.run()

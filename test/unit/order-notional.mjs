import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { prospectiveNotionalOf } from '../../lib/order-notional.js'

const s = suite('order-notional')
const currencyOf = (symbol) => (String(symbol).toUpperCase().endsWith('.US') ? 'USD' : 'HKD')

s.test('quantity × price keeps the symbol currency', () => {
  assert.deepEqual(
    prospectiveNotionalOf({ symbol: '700.HK', quantity: 100, price: 410 }, currencyOf),
    { currency: 'HKD', notional: 41000 },
  )
  assert.deepEqual(
    prospectiveNotionalOf({ symbol: 'AAPL.US', quantity: '3', price: '231.4' }, currencyOf),
    { currency: 'USD', notional: 694.2000000000001 },
  )
})

s.test('an unusable quantity or price returns null', () => {
  assert.equal(prospectiveNotionalOf({ symbol: '700.HK', quantity: 0, price: 410 }, currencyOf), null)
  assert.equal(prospectiveNotionalOf({ symbol: '700.HK', quantity: -1, price: 410 }, currencyOf), null)
  assert.equal(prospectiveNotionalOf({ symbol: '700.HK', quantity: 100, price: 0 }, currencyOf), null)
  assert.equal(prospectiveNotionalOf({ symbol: '700.HK', quantity: 100 }, currencyOf), null)
  assert.equal(prospectiveNotionalOf({ symbol: '700.HK', price: 410 }, currencyOf), null)
  assert.equal(prospectiveNotionalOf({ symbol: '700.HK', quantity: 'x', price: 410 }, currencyOf), null)
  assert.equal(prospectiveNotionalOf(null, currencyOf), null)
})

s.test('a market order with no price is not a notional', () => {
  assert.equal(prospectiveNotionalOf({ symbol: '700.HK', quantity: 100 }, currencyOf), null)
})

await s.run()

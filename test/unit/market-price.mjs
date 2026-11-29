import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createMarketPriceOf } from '../../lib/market-price.js'

const s = suite('market-price')

s.test('returns null for an empty symbol without touching sources', async () => {
  let touched = 0
  const price = createMarketPriceOf({ sources: [() => { touched += 1; return { price: 1 } }] })
  assert.equal(await price('   '), null)
  assert.equal(await price(null), null)
  assert.equal(touched, 0)
})

s.test('first positive source wins and keeps its label', async () => {
  const price = createMarketPriceOf({
    sources: [
      () => null,
      async () => ({ price: 412.4, source: '长桥 OpenAPI' }),
      () => ({ price: 1, source: '公开行情' }),
    ],
  })
  assert.deepEqual(await price('700.hk'), { price: 412.4, source: '长桥 OpenAPI' })
})

s.test('zero, negative, NaN and throwing sources are skipped', async () => {
  const price = createMarketPriceOf({
    sources: [
      () => { throw new Error('boom') },
      () => ({ price: 0 }),
      () => ({ price: -3 }),
      () => ({ price: Number.NaN }),
      () => ({ price: '88.15', source: '公开行情' }),
    ],
  })
  assert.deepEqual(await price('9988.hk'), { price: 88.15, source: '公开行情' })
})

s.test('all sources failing yields null', async () => {
  const price = createMarketPriceOf({ sources: [() => null, async () => ({ price: 0 })] })
  assert.equal(await price('AAPL.US'), null)
})

s.test('source without a label still returns a price', async () => {
  const price = createMarketPriceOf({ sources: [() => ({ price: 7 })] })
  assert.deepEqual(await price('x'), { price: 7, source: null })
})

await s.run()

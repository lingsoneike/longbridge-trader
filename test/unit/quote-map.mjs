// White-box tests for lib/quote-map.js: arrays become symbol-keyed maps.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { quoteMap } from '../../lib/quote-map.js'

const s = suite('quote-map')

s.test('indexes each quote by symbol', () => {
  const map = quoteMap([{ symbol: 'AAPL.US', lastDone: 1 }, { symbol: '700.HK', lastDone: 2 }])
  assert.equal(map['AAPL.US'].lastDone, 1)
  assert.equal(map['700.HK'].lastDone, 2)
})

s.test('empty and missing inputs give an empty object', () => {
  assert.deepEqual(quoteMap([]), {})
  assert.deepEqual(quoteMap(null), {})
  assert.deepEqual(quoteMap(undefined), {})
})

s.test('a later row for the same symbol wins', () => {
  assert.equal(quoteMap([{ symbol: 'A', lastDone: 1 }, { symbol: 'A', lastDone: 2 }]).A.lastDone, 2)
})

await s.run()

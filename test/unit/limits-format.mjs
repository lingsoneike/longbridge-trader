// White-box tests for lib/limits-format.js: daily usage and limit text.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { limitLine, usageLine } from '../../lib/limits-format.js'

const s = suite('limits-format')

s.test('usageLine lists only currencies with orders', () => {
  const text = usageLine({
    HKD: { count: 2, notional: 2000 },
    USD: { count: 0, notional: 0 },
    CNH: { count: 1, notional: 500 },
  })
  assert.match(text, /^HKD 2 笔 \/ 2,000\.00，CNH 1 笔 \/ 500\.00$/)
})

s.test('usageLine says 0 笔 when nothing traded', () => {
  assert.equal(usageLine({ HKD: { count: 0, notional: 0 } }), '0 笔')
  assert.equal(usageLine(null), '0 笔')
})

s.test('limitLine renders a per-currency map, skipping empty entries', () => {
  assert.equal(limitLine({ HKD: 100000, USD: 0, CNH: null }), 'HKD 100,000.00')
  assert.equal(limitLine({}), '未设置')
  assert.equal(limitLine({ USD: 0 }), '未设置')
})

s.test('limitLine renders a single number for every currency', () => {
  assert.equal(limitLine(5000), '5,000.00')
})

await s.run()

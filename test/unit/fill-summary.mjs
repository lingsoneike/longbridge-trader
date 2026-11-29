// White-box tests for lib/fill-summary.js: fill numbers come from the broker
// detail, and an unknown status never crashes the pipeline cap update.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { liveFillSummary } from '../../lib/fill-summary.js'

const s = suite('fill-summary')

s.test('uses executedQuantity/executedPrice and the injected status name', () => {
  const row = liveFillSummary({ status: 7, executedQuantity: 40, executedPrice: 399.5 }, (v) => `s${v}`)
  assert.deepEqual(row, { status: 's7', statusCode: 7, filled: 40, avgPrice: 399.5 })
})

s.test('falls back to filledQuantity/avgPrice and to Submitted', () => {
  const row = liveFillSummary({ filledQuantity: 10, avgPrice: 2.5 })
  assert.equal(row.status, 'Submitted')
  assert.equal(row.statusCode, null)
  assert.equal(row.filled, 10)
  assert.equal(row.avgPrice, 2.5)
})

s.test('missing or non-positive averages become null, not zero', () => {
  assert.equal(liveFillSummary({}).avgPrice, null)
  assert.equal(liveFillSummary({ executedPrice: 0 }).avgPrice, null)
  assert.equal(liveFillSummary({ executedPrice: 'oops' }).avgPrice, null)
  assert.equal(liveFillSummary(null).filled, 0)
})

await s.run()

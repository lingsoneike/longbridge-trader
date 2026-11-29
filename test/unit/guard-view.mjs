import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { guardView } from '../../lib/guard-view.js'

const s = suite('guard-view')

s.test('projects only the fields the table renders', () => {
  const rows = guardView([
    {
      symbol: '700.HK',
      pool: 'long',
      quantity: 100,
      pnlPct: -0.09,
      holdDays: 3,
      triggers: ['STOP_LOSS'],
      avgCost: 500,
      lastPrice: 455,
    },
  ])
  assert.deepEqual(rows, [
    {
      symbol: '700.HK',
      pool: 'long',
      quantity: 100,
      pnlPct: -0.09,
      holdDays: 3,
      triggers: ['STOP_LOSS'],
    },
  ])
})

s.test('an empty or missing list stays empty', () => {
  assert.deepEqual(guardView([]), [])
  assert.deepEqual(guardView(null), [])
})

s.test('rows without triggers keep undefined rather than a fake empty array', () => {
  const rows = guardView([{ symbol: 'AAPL.US', quantity: 5 }])
  assert.equal(rows[0].symbol, 'AAPL.US')
  assert.equal(rows[0].triggers, undefined)
  assert.equal(rows[0].pnlPct, undefined)
})

await s.run()

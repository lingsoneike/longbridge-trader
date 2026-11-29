import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  pendingSummary,
  pipelineDecisionRows,
  pipelinePositionRows,
  pipelineRestingRows,
} from '../../lib/pipeline-detail-parts.js'

const s = suite('pipeline-detail-parts')

s.test('positions price from the quote, fall back to cost, and null the pct at zero cost', () => {
  const rows = pipelinePositionRows(
    [
      { symbol: '700.HK', quantity: 100, avgCost: 400, pool: 'long', pipeline: 'PL1' },
      { symbol: '9988.HK', quantity: 10, avgCost: 0, pool: 'long', pipeline: 'PL1' },
    ],
    { '700.HK': { lastDone: 410 }, '9988.HK': { lastDone: 0 } },
  )
  assert.equal(rows[0].lastPrice, 410)
  assert.equal(rows[0].marketValue, 41000)
  assert.equal(rows[0].unrealizedPnl, 1000)
  assert.equal(rows[0].unrealizedPct, 0.025)
  assert.equal(rows[1].lastPrice, 0)
  assert.equal(rows[1].unrealizedPct, null)
})

s.test('resting rows expose exactly the six card fields', () => {
  const rows = pipelineRestingRows([
    { id: 'P1', symbol: '700.HK', side: 'Buy', quantity: 100, limitPrice: 400, notional: 40000, status: 'New', extra: 1 },
  ])
  assert.deepEqual(rows, [
    { id: 'P1', symbol: '700.HK', side: 'Buy', quantity: 100, limitPrice: 400, notional: 40000 },
  ])
  assert.deepEqual(pipelineRestingRows(null), [])
})

s.test('pending summary skips tickets without a notional', () => {
  const summary = pendingSummary([
    { id: 'T1', fields: { notional: 4000 } },
    { id: 'T2', fields: {} },
    { id: 'T3', fields: { notional: 'x' } },
  ])
  assert.deepEqual(summary, { count: 3, notional: 4000, ids: ['T1', 'T2', 'T3'] })
})

s.test('decision rows default to empty strings instead of undefined', () => {
  assert.deepEqual(pipelineDecisionRows([{ at: '2026-11-29T00:00:00Z' }]), [
    { at: '2026-11-29T00:00:00Z', action: '', note: '' },
  ])
  assert.deepEqual(pipelineDecisionRows(null), [])
})

await s.run()

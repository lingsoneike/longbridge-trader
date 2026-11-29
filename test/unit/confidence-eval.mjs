import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createConfidenceFor } from '../../lib/confidence-eval.js'

const s = suite('confidence-eval')
const calls = {}

function build(overrides = {}) {
  return createConfidenceFor({
    currentModel: () => 'evidence-v1',
    evidencePool: (ids) => ({ items: [{ symbol: '700.HK' }], explicit: Boolean(ids), unknown: ids ? ['E9'] : [] }),
    aggregate: (items, opts) => {
      calls.aggregate = { items, opts }
      return { cap: 0.82, sources: 2 }
    },
    forecastStats: (state, opts) => {
      calls.stats = { state, opts }
      return { delta: -0.03 }
    },
    forecastsState: () => ({ total: 4 }),
    performanceOf: (state, opts) => {
      calls.perf = { state, opts }
      return { trades: [] }
    },
    paperState: () => ({ positions: {} }),
    calibrationFromTrades: () => ({ n: 6 }),
    scopedTradePerf: (perf, pipelineId, role) => {
      calls.scoped = { pipelineId, role }
      return { rows: [] }
    },
    tradeDeltaOf: () => -0.02,
    resolveConfidence: (claimed, opts) => {
      calls.resolve = { claimed, opts }
      return { effective: 0.7, capped: 0.77 }
    },
    settings: { verifyEvidence: false, minConfidence: 0.65 },
    evidenceSnapshotOf: (agg) => ({ cap: agg.cap }),
    ...overrides,
  })
}

s.test('passes the model, scope and verification switch into evidence scoring', () => {
  const info = build()('short', '700.HK', 0.9, ['E1'], 'pl1')
  assert.deepEqual(calls.aggregate.opts, { symbol: '700.HK', model: 'evidence-v1', scope: 'pl1', verificationDisabled: true })
  assert.equal(info.model, 'evidence-v1')
  assert.equal(info.scope, 'PL1')
  assert.equal(info.explicit, true)
  assert.deepEqual(info.unknownEvidence, ['E9'])
})

s.test('allocator forecasts are pooled (role null), other roles are not', () => {
  build()('allocator', '700.HK', 0.8, null, null)
  assert.deepEqual(calls.stats.opts, { role: null, pipelineId: null })
  build()('long', '700.HK', 0.8, null, null)
  assert.deepEqual(calls.stats.opts, { role: 'long', pipelineId: null })
})

s.test('forecast delta and trade delta are added before clamping', () => {
  build()('short', '700.HK', 1.9, null, 'PL2')
  assert.equal(calls.resolve.claimed, 1.9)
  assert.equal(calls.resolve.opts.cap, 0.82)
  assert.equal(calls.resolve.opts.min, 0.65)
  assert.equal(calls.resolve.opts.delta, -0.05)
  assert.deepEqual(calls.scoped, { pipelineId: 'PL2', role: 'short' })
})

s.test('paper state and 90-day window are passed to performance', () => {
  build()('short', '700.HK', 0.8, null)
  assert.deepEqual(calls.perf.state, { positions: {} })
  assert.deepEqual(calls.perf.opts, { days: 90 })
})

s.test('result carries snapshot and claimed copy', () => {
  const info = build()('short', '700.HK', '0.8', null)
  assert.deepEqual(info.snapshot, { cap: 0.82 })
  assert.equal(info.claimed, 0.8)
  assert.equal(info.scope, null)
  assert.equal(info.tradeDelta, -0.02)
})

await s.run()

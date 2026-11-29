import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { evidenceSummary, forecastSummary, settingsView } from '../../lib/panel-summaries.js'

const s = suite('panel-summaries')

s.test('settings expose exactly the five numbers the panel renders', () => {
  const view = settingsView({
    maxPriceDriftPct: 0.05,
    minConfidence: 0.65,
    targetConfidence: 0.9,
    slippageBps: 10,
    maxQuoteAgeMs: 120000,
    stopLossPct: -0.08,
  })
  assert.deepEqual(view, {
    maxPriceDriftPct: 0.05,
    minConfidence: 0.65,
    targetConfidence: 0.9,
    slippageBps: 10,
    maxQuoteAgeMs: 120000,
  })
})

s.test('evidence count follows the items list', () => {
  assert.deepEqual(evidenceSummary({ items: [1, 2, 3] }), { count: 3 })
  assert.deepEqual(evidenceSummary({ items: [] }), { count: 0 })
})

s.test('forecast numbers pass through unchanged, including null hitRate', () => {
  assert.deepEqual(forecastSummary({ settled: 3, hitRate: 0.67, brier: 0.21, open: 2 }), {
    settled: 3,
    hitRate: 0.67,
    brier: 0.21,
    open: 2,
  })
  assert.deepEqual(forecastSummary({ settled: 0, hitRate: null, brier: null, open: 0 }), {
    settled: 0,
    hitRate: null,
    brier: null,
    open: 0,
  })
})

await s.run()

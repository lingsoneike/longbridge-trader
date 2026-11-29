import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createPerformanceHandler } from '../../lib/tools/performance.js'

const s = suite('tools/performance')
const paper = { state: { orders: [] } }
const pipelines = { items: [] }

function make(overrides = {}) {
  return createPerformanceHandler({
    effectiveMode: () => 'paper',
    optionalQuotes: async () => ({ '700.HK': { lastDone: 400 } }),
    performanceOf: (state, opts) => ({ days: opts.days, pools: {} }),
    performanceReport: (perf, extra) => `days=${perf.days} pips=${extra.pipelines.items.length}`,
    paper,
    pipelines,
    ...overrides,
  })
}

s.test('broker-paper refuses instead of reporting the local ledger as broker truth', async () => {
  await assert.rejects(make({ effectiveMode: () => 'broker-paper' })(), /MODE_BROKER_PAPER/)
})

s.test('days defaults to 30 and is clamped into 1..365', async () => {
  assert.equal(await make()({}), 'days=30 pips=0')
  assert.match(await make()({ days: 0 }), /days=30/)
  assert.match(await make()({ days: '9999' }), /days=365/)
  assert.match(await make()({ days: -4 }), /days=1/)
})

s.test('an unavailable quote source still produces a report', async () => {
  const text = await make({ optionalQuotes: async () => null })()
  assert.match(text, /days=30/)
})

s.test('report receives the paper ledger and pipelines unchanged', async () => {
  let seen = null
  await make({
    performanceReport: (perf, extra) => {
      seen = extra
      return 'ok'
    },
  })({ days: 7 })
  assert.equal(seen.positions, paper.state)
  assert.equal(seen.pipelines, pipelines)
  assert.equal(seen.days, 7)
})

s.run()

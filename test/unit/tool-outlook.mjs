import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createOutlookTool } from '../../lib/tools/outlook.js'

const s = suite('tools/outlook')

function make(overrides = {}) {
  const calls = {}
  const tool = createOutlookTool({
    optionalQuotes: async () => ({ '700.HK': { lastDone: 400 } }),
    performanceOf: (state, opts) => {
      calls.perf = opts
      return { days: opts.days, state }
    },
    paper: { state: { marker: true } },
    outlookReport: (input) => {
      calls.report = input
      return `outlook ${input.days}`
    },
    forecastsState: { items: [] },
    evidenceState: { items: [] },
    pools: { weights: { short: 0.4, long: 0.6 } },
    settings: { minConfidence: 0.65 },
    now: () => 1700000000000,
    ...overrides,
  })
  return { tool, calls }
}

s.test('defaults to 30 days and passes the price map through', async () => {
  const { tool, calls } = make()
  assert.equal(await tool({}), 'outlook 30')
  assert.equal(calls.perf.days, 30)
  assert.deepEqual(calls.perf.priceMap, { '700.HK': { lastDone: 400 } })
  assert.equal(calls.report.now, 1700000000000)
})

s.test('days are rounded and clamped to 1..365', async () => {
  for (const [input, expected] of [[0, 1], [-5, 1], [999, 365], [12.6, 13], ['7', 7]]) {
    const { tool, calls } = make()
    await tool({ days: input })
    assert.equal(calls.report.days, expected)
    assert.equal(calls.perf.days, expected)
  }
})

s.test('non-numeric days fall back to 30', async () => {
  const { tool, calls } = make()
  await tool({ days: 'nope' })
  assert.equal(calls.report.days, 30)
})

s.test('empty quotes still produce a report', async () => {
  const { tool, calls } = make({ optionalQuotes: async () => null })
  await tool({})
  assert.deepEqual(calls.perf.priceMap, {})
})

s.run()

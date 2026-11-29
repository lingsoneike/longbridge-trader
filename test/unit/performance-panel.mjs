import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { performancePanelView } from '../../lib/performance-panel.js'

const s = suite('performance-panel')

s.test('broker stats pass through with the broker book and note', () => {
  const view = performancePanelView({
    brokerLike: true,
    brokerPerf: { stats: { fills: 2, closes: 1, realized: 20, commission: 3 }, note: '仅按可配对成交' },
    perf: null,
    brokerUnrealized: 55,
    days: 90,
  })
  assert.equal(view.source, 'broker')
  assert.equal(view.fills, 2)
  assert.equal(view.realized, 20)
  assert.equal(view.unrealized, 55)
  assert.equal(view.note, '仅按可配对成交')
  assert.equal(view.books, null)
  assert.equal(view.days, 90)
})

s.test('a broker without history still yields the full zero shape', () => {
  const view = performancePanelView({ brokerLike: true, brokerPerf: null, perf: null, days: 30 })
  assert.equal(view.source, 'broker')
  assert.equal(view.fills, 0)
  assert.equal(view.winRate, null)
  assert.equal(view.lastFillAt, null)
  assert.equal(view.note, null)
  assert.equal(view.unrealized, 0)
})

s.test('local performance keeps per-currency totals and both books', () => {
  const view = performancePanelView({
    brokerLike: false,
    perf: {
      totals: { fills: 4, realized: 12.5, commission: 1.2, byCurrency: { HKD: 12.5 }, mixedCurrency: false, unrealized: 30 },
      byBook: {
        paper: { fills: 3, closes: 2, realized: 10 },
        shadow: { fills: 1, closes: 1, realized: 2.5 },
      },
    },
    days: 7,
  })
  assert.equal(view.source, 'local')
  assert.deepEqual(view.byCurrency, { HKD: 12.5 })
  assert.deepEqual(view.books, {
    paper: { fills: 3, closes: 2, realized: 10 },
    shadow: { fills: 1, closes: 1, realized: 2.5 },
  })
  assert.equal(view.note, null)
})

s.test('mixed-currency totals are flagged rather than summed', () => {
  const view = performancePanelView({
    brokerLike: false,
    perf: { totals: { fills: 2, realized: 1, commission: 0, byCurrency: { HKD: 1, USD: 2 }, mixedCurrency: true } },
    days: 30,
  })
  assert.equal(view.mixedCurrency, true)
  assert.deepEqual(view.byCurrency, { HKD: 1, USD: 2 })
  assert.deepEqual(view.books, { paper: null, shadow: null })
})

await s.run()

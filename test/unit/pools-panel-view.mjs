import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { poolsPanelView } from '../../lib/pools-panel-view.js'

const s = suite('pools-panel-view')

const localDay = (ms) => new Date(ms).toISOString().slice(0, 10)
const bounds = { min: 0.2, max: 0.8, step: 0.2, perDay: 1 }
const view = { enforced: true, rows: [{ pool: 'long' }], base: [{ pool: 'long', value: 600 }], fxTotal: { total: 600 } }
const now = Date.parse('2026-11-30T04:00:00Z')

s.test('weights, rows and the converted base line pass through', () => {
  const out = poolsPanelView({
    view,
    pools: { weights: { short: 0.4, long: 0.6 }, decisions: [], directives: { long: { focus: ['700.HK'] } } },
    bounds,
    localDay,
    now,
  })
  assert.deepEqual(out.weights, { short: 0.4, long: 0.6 })
  assert.equal(out.enforced, true)
  assert.deepEqual(out.base, [{ pool: 'long', value: 600 }])
  assert.equal(out.baseTotal, 600)
  assert.deepEqual(out.bounds, bounds)
  assert.deepEqual(out.directives, { long: { focus: ['700.HK'] } })
})

s.test('baseTotal is null when there is no FX total', () => {
  const out = poolsPanelView({
    view: { enforced: false, rows: [], base: [], fxTotal: null },
    pools: { weights: { short: 0.4, long: 0.6 } },
    bounds,
    localDay,
    now,
  })
  assert.deepEqual(out.base, [])
  assert.equal(out.baseTotal, null)
  assert.equal(out.enforced, false)
})

s.test('changesToday counts weight changes from today only', () => {
  const out = poolsPanelView({
    view,
    bounds,
    localDay,
    now,
    pools: {
      weights: {},
      decisions: [
        { at: '2026-11-30T01:00:00Z', weightsChanged: true },
        { at: '2026-11-30T02:00:00Z', weightsChanged: false },
        { at: '2026-11-29T02:00:00Z', weightsChanged: true },
      ],
    },
  })
  assert.equal(out.changesToday, 1)
})

s.test('only the last three decisions are shown, newest first, with defaults', () => {
  const out = poolsPanelView({
    view,
    bounds,
    localDay,
    now,
    pools: {
      weights: {},
      decisions: [
        { at: '1', weightsChanged: true },
        { at: '2', weightsChanged: false },
        { at: '3', weightsChanged: true, after: { short: 0.5 }, rationale: 'move' },
        { at: '4', weightsChanged: false },
      ],
    },
  })
  assert.deepEqual(
    out.decisions.map((row) => row.at),
    ['4', '3', '2'],
  )
  assert.deepEqual(out.decisions[1], { at: '3', weightsChanged: true, after: { short: 0.5 }, rationale: 'move' })
  assert.deepEqual(out.decisions[0], { at: '4', weightsChanged: false, after: null, rationale: '' })
})

await s.run()

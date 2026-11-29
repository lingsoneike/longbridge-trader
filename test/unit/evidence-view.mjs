import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { evidenceCountLine, evidenceTableRows, selectEvidence, strongestTier } from '../../lib/evidence-view.js'

const s = suite('evidence-view')

const state = { items: [{ id: 'E1', tier: 'filing' }, { id: 'E2', tier: 'social' }] }
const resolveIds = (source, ids) => {
  const known = ids.filter((id) => source.items.some((item) => item.id === id))
  return { items: source.items.filter((item) => known.includes(item.id)), unknown: ids.filter((id) => !known.includes(id)) }
}

s.test('no explicit ids means "all registered evidence", not a filter', () => {
  assert.deepEqual(selectEvidence(state, [], resolveIds), {
    items: state.items,
    explicit: false,
    unknown: [],
  })
  assert.deepEqual(selectEvidence(state, undefined, resolveIds).items, state.items)
  assert.deepEqual(selectEvidence({}, [], resolveIds), { items: [], explicit: false, unknown: [] })
})

s.test('explicit ids resolve and unknown ids are reported', () => {
  assert.deepEqual(selectEvidence(state, ['E2', 'E9'], resolveIds), {
    items: [{ id: 'E2', tier: 'social' }],
    explicit: true,
    unknown: ['E9'],
  })
})

s.test('the strongest tier wins regardless of citation order', () => {
  const scoreEvidence = (item) => ({ ...item, score: item.tier === 'filing' ? 0.9 : 0.35 })
  const deps = { evidenceState: state, resolveIds, scoreEvidence, model: { v: 1 } }
  assert.equal(strongestTier(['E2', 'E1'], deps), 'filing')
  assert.equal(strongestTier(['E1', 'E2'], deps), 'filing')
})

s.test('nothing cited is tier none; a zero-score item still beats nothing', () => {
  const scoreEvidence = () => ({ tier: 'none', score: 0 })
  const deps = { evidenceState: state, resolveIds, scoreEvidence, model: {} }
  assert.equal(strongestTier([], deps), 'none')
  assert.equal(strongestTier(['E9'], deps), 'none')
})


s.test('evidenceTableRows projects the list columns and clips the title', () => {
  const now = Date.parse('2026-11-29T04:00:00Z')
  const rows = evidenceTableRows(
    [
      { id: 'E1', symbol: '700.HK', direction: 'bullish', pipelineId: 'PL1', title: 'x'.repeat(60), publishedAt: now - 3 * 3_600_000 },
      { id: 'E2', url: 'u', kind: 'filing' },
    ],
    { now, scoreEvidence: () => ({ tierLabel: '监管披露', score: 0.95 }) },
  )
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0].slice(0, 7), ['E1', '监管披露', '0.95', '700.HK', 'bullish', '3.0h', 'PL1'])
  assert.equal(rows[0][7].length, 40)
  assert.deepEqual(rows[1].slice(3, 7), ['全市场', 'neutral', '0.0h', '全账户'])
})

s.test('evidenceCountLine sorts by count and relabels the global bucket', () => {
  assert.equal(evidenceCountLine({ PL1: 2, global: 3 }), '全账户 3／PL1 2')
  assert.equal(evidenceCountLine({}), '')
  assert.equal(evidenceCountLine(null), '')
})

await s.run()


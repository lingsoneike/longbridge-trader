// White-box tests for lib/confidence-lines.js: why this confidence.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { confidenceLines } from '../../lib/confidence-lines.js'

const s = suite('confidence-lines')

s.test('a clamped claim explains the cap', () => {
  const text = confidenceLines({
    agg: { strength: 0.57, independent: 1, conflict: false },
    resolved: { ok: true, clamped: true, cap: 0.57, effective: 0.57 },
    claimed: 0.9,
  }, '700.HK').join('\n')
  assert.match(text, /申报 90%，证据只能支撑 57%/)
  assert.match(text, /证据强度：57%/)
})

s.test('no evidence is called out', () => {
  const text = confidenceLines({
    agg: { strength: 0, independent: 0, conflict: false },
    resolved: { ok: true, clamped: false, cap: 0.65, effective: 0.65 },
  }, '700.HK').join('\n')
  assert.match(text, /没有登记证据，只能给到最低线/)
})

s.test('conflicting sources and calibration are reported', () => {
  const text = confidenceLines({
    agg: { strength: 0.4, independent: 2, conflict: true },
    resolved: { ok: true, clamped: false, cap: 0.8, effective: 0.8 },
    stats: { total: 4, settled: 3, hitRate: 0.66, delta: -0.05, overdue: [1, 2] },
    tradeDelta: 0.03,
  }, '700.HK').join('\n')
  assert.match(text, /方向互相矛盾/)
  assert.match(text, /命中率 66%/)
  assert.match(text, /预判系数 -5 个百分点/)
  assert.match(text, /2 条预判已到期未结算/)
  assert.match(text, /上调 3 个百分点/)
})


s.test('a clamped claim explains the cap and the effective value', () => {
  const lines = confidenceLines(
    {
      claimed: 0.95,
      agg: { strength: 0.6, independent: 2, conflict: false },
      resolved: { ok: true, clamped: true, cap: 0.6, effective: 0.6 },
      stats: null,
    },
    '700.HK',
  )
  if (!lines[0].includes('申报 95%') || !lines[0].includes('已下调生效为 60%')) throw new Error(lines[0])
})

s.test('symbolless output omits the evidence line', () => {
  const lines = confidenceLines(
    { claimed: 0.7, agg: { strength: 0.5, independent: 1 }, resolved: { ok: true, clamped: false, cap: 1, effective: 0.7 } },
    null,
  )
  if (lines.length !== 1) throw new Error(`expected 1 line, got ${lines.length}`)
})

s.test('conflict, zero independent sources and overdue forecasts are all called out', () => {
  const lines = confidenceLines(
    {
      claimed: 0.8,
      agg: { strength: 0.4, independent: 0, conflict: true },
      resolved: { ok: true, clamped: false, cap: 1, effective: 0.8 },
      stats: { total: 5, settled: 3, hitRate: 0.5, delta: -0.03, overdue: [1, 2] },
    },
    'AAPL.US',
  )
  if (!lines[1].includes('已扣分') || !lines[1].includes('只能给到最低线')) throw new Error(lines[1])
  if (!lines[2].includes('2 条预判已到期未结算') || !lines[2].includes('-3 个百分点')) throw new Error(lines[2])
})

s.test('an unsettled stats block renders a dash and a trade delta line', () => {
  const lines = confidenceLines(
    {
      claimed: 0.7,
      tradeDelta: -0.02,
      agg: { strength: 0.5, independent: 1 },
      resolved: { ok: true, clamped: false, cap: 1, effective: 0.7 },
      stats: { total: 2, settled: 0, hitRate: null, delta: 0, overdue: [] },
    },
    '700.HK',
  )
  if (!lines[2].includes('命中率 —')) throw new Error(lines[2])
  if (!lines[3].includes('下调 2 个百分点')) throw new Error(lines[3])
})

s.test('unresolved confidence with no symbol and no history stays silent', () => {
  const lines = confidenceLines(
    { claimed: 0.9, agg: { strength: 0, independent: 0 }, resolved: { ok: false }, stats: null, tradeDelta: 0 },
    '',
  )
  if (lines.length !== 0) throw new Error(`expected no lines, got ${JSON.stringify(lines)}`)
})

await s.run()

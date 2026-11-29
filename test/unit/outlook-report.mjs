// White-box tests for the lb_outlook audit report. Everything numeric is
// injected, so these checks pin the table shape and warning rules.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createOutlookReport } from '../../lib/outlook-report.js'

const report = createOutlookReport({
  money: (v) => v.toFixed(2),
  table: (rows) => rows.map((r) => r.join(' | ')).join('\n'),
  forecastStats: (state, { role }) => ({
    settled: role === 'short' ? 4 : 0,
    hitRate: role === 'short' ? 0.5 : null,
    brier: role === 'short' ? 0.21 : null,
    open: role === 'short' ? 2 : 0,
    overdue: role === 'long' ? [{}] : [],
    delta: role === 'short' ? -0.1 : 0.05,
  }),
  confidenceAudit: () => ({ note: '高置信度样本 1 条，判错 1 条。', overconfident: 1 }),
  aggregate: (items, { symbol }) => ({ strength: symbol === '700.HK' ? 0.82 : 0.5, independent: 3, cap: symbol === '700.HK' ? 0.82 : 0.5 }),
})

const s = suite('outlook-report')

s.test('the audit view renders pools, calibration and the overconfidence warning', () => {
  const text = report({
    perf: {
      pools: {
        short: { fills: 3, wins: 2, losses: 1, winRate: 0.666, realized: 12.5, commission: 1.5, openPositions: 1, unrealized: -2 },
        long: { fills: 0, wins: 0, losses: 0, winRate: null, realized: 0, commission: 0, openPositions: 0, unrealized: 0 },
      },
      totals: { fills: 3, realized: 12.5, commission: 1.5, unrealized: -2 },
    },
    forecastsState: { items: [] },
    evidenceState: { items: [{ id: 'E1' }, { id: 'E2' }] },
    pools: { directives: { short: { focus: ['700.HK'] }, long: { focus: ['9988.HK'] } } },
    settings: { minConfidence: 0.65, targetConfidence: 0.9 },
    days: 30,
    now: Date.parse('2026-11-29T04:00:00Z'),
  })
  assert.match(text, /^业绩（最近 30 天，模拟盘）：/)
  assert.match(text, /短线池 \| 3 \| 2\/1 \| 67% \| 12\.50 \| 1\.50 \| 1 \| -2\.00/)
  assert.match(text, /合计：成交 3 笔，已实现 12\.50/)
  assert.match(text, /预判校准：/)
  assert.match(text, /短线池 \| 4 \| 50% \| 0\.21 \| 2 \| 0 \| -10pp/)
  assert.match(text, /长线池 \| 0 \| — \| — \| 0 \| 1 \| \+5pp/)
  assert.match(text, /警告：有 1 条「置信度 ≥80% 但判错」/)
  assert.match(text, /证据库：2 条登记证据。/)
  assert.match(text, /短线池 700\.HK：证据强度 82%，独立来源 3 个，最多支撑 82%/)
  assert.match(text, /长线池 9988\.HK：证据强度 50%/)
  assert.match(text, /下限 65%，目标 90%；/)
})

s.test('no focus lists means no evidence lines, and no warning when nothing was overconfident', () => {
  const text = createOutlookReport({
    money: (v) => v.toFixed(2),
    table: (rows) => rows.map((r) => r.join(' | ')).join('\n'),
    forecastStats: () => ({ settled: 0, hitRate: null, brier: null, open: 0, overdue: [], delta: 0 }),
    confidenceAudit: () => ({ note: '还没有可审计的样本。', overconfident: 0 }),
    aggregate: () => ({ strength: 0, independent: 0, cap: 0 }),
  })({
    perf: {
      pools: { short: { fills: 0, wins: 0, losses: 0, winRate: null, realized: 0, commission: 0, openPositions: 0, unrealized: 0 } },
      totals: { fills: 0, realized: 0, commission: 0, unrealized: 0 },
    },
    forecastsState: { items: [] },
    evidenceState: { items: [] },
    pools: { directives: {} },
    settings: { minConfidence: 0.6, targetConfidence: 0.9 },
    days: 7,
    now: 0,
  })
  assert.match(text, /证据库：0 条登记证据。/)
  assert.doesNotMatch(text, /证据强度/)
  assert.doesNotMatch(text, /警告：/)
})

s.test('a null hit rate renders as a dash, not NaN%', () => {
  const text = report({
    perf: {
      pools: { long: { fills: 1, wins: 0, losses: 1, winRate: 0, realized: -5, commission: 0.5, openPositions: 0, unrealized: 0 } },
      totals: { fills: 1, realized: -5, commission: 0.5, unrealized: 0 },
    },
    forecastsState: { items: [] },
    evidenceState: { items: [] },
    pools: { directives: {} },
    settings: { minConfidence: 0.65, targetConfidence: 0.9 },
    days: 30,
    now: 0,
  })
  assert.match(text, /长线池 \| 1 \| 0\/1 \| 0% \| -5\.00/)
  assert.doesNotMatch(text, /NaN/)
})

await s.run()

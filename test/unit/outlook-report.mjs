// The report replays the ledger rather than using the proposal coefficient.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createOutlookReport } from '../../lib/outlook-report.js'

const report = createOutlookReport({
  money: (v) => v.toFixed(2),
  table: (rows) => rows.map((r) => r.join(' | ')).join('\n'),
  aggregate: (items, { symbol }) => ({ strength: symbol === '700.HK' ? 0.82 : 0.5, independent: 3, cap: symbol === '700.HK' ? 0.82 : 0.5 }),
})

const s = suite('outlook-report')

s.test('the audit view renders pools, calibration and the overconfidence warning', () => {
  const now = Date.parse('2026-11-29T04:00:00Z')
  const call = { role:'short', symbol:'TEST.HK', direction:'up', basePrice:100, baseSource:'market',
    confidence:0.9, effectiveConfidence:0.7, createdAt:now-86400000, basisAt:now-86400000, horizonDays:1,
    dueAt:now, settledAt:now, priceSource:'长桥 CLI' }
  const text = report({
    perf: {
      pools: {
        short: { fills: 3, wins: 2, losses: 1, winRate: 0.666, realized: 12.5, commission: 1.5, openPositions: 1, unrealized: -2 },
        long: { fills: 0, wins: 0, losses: 0, winRate: null, realized: 0, commission: 0, openPositions: 0, unrealized: 0 },
      },
      totals: { fills: 3, realized: 12.5, commission: 1.5, unrealized: -2 },
    },
    forecastsState: { items: [
      { ...call, id:'F000001', actualPrice:110, returnPct:0.1, outcome:'win' },
      { ...call, id:'F000002', actualPrice:90, returnPct:-0.1, outcome:'loss' },
      { ...call, role:'long', id:'F000003', actualPrice:null, returnPct:null, outcome:null, settledAt:null },
    ] },
    evidenceState: { items: [{ id: 'E1' }, { id: 'E2' }] },
    pools: { directives: { short: { focus: ['700.HK'] }, long: { focus: ['9988.HK'] } } },
    settings: { minConfidence: 0.65, targetConfidence: 0.9 },
    days: 30,
    now,
  })
  assert.match(text, /^业绩（最近 30 天，模拟盘）：/)
  assert.match(text, /短线池 \| 3 \| 2\/1 \| 67% \| 12\.50 \| 1\.50 \| 1 \| -2\.00/)
  assert.match(text, /合计：成交 3 笔，已实现 12\.50/)
  assert.match(text, /预判校准：/)
  assert.match(text, /短线池 \| 1\/2 \| 50.0% \| 90.0%→70.0% \| 0\.4100→0\.2900 \| 1\/2→—/)
  assert.match(text, /长线池 \| 0 \| 0 \| 0 \| 1 \| 1/)
  assert.match(text, /高把握判断出错/)
  assert.doesNotMatch(text, /压到|TEST.HK|F000/)
  assert.match(text, /证据库：2 条登记证据。/)
  assert.match(text, /短线池 700\.HK：证据强度 82%，独立来源 3 个，最多支撑 82%/)
  assert.match(text, /长线池 9988\.HK：证据强度 50%/)
  assert.match(text, /下限 65%，目标 90%；/)
})

s.test('no focus lists means no evidence lines, and no warning when nothing was overconfident', () => {
  const text = createOutlookReport({
    money: (v) => v.toFixed(2),
    table: (rows) => rows.map((r) => r.join(' | ')).join('\n'),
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
  assert.match(text, /没有可计分的胜负/)
  assert.doesNotMatch(text, /高把握判断出错|Brier/)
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

s.test('mixed currency amounts never appear as pooled totals', () => {
  const money = { fills:2, realized:321, commission:432, unrealized:543 }
  const text = report({
    perf:{ pools:{short:{...money,wins:1,losses:0,openPositions:0,winRate:1}}, totals:{...money,mixedCurrency:true},
      byCurrency:{ HKD:{fills:1,realized:320,commission:430,unrealized:540}, USD:{fills:1,realized:1,commission:2,unrealized:3} } },
    forecastsState:{items:[]}, evidenceState:{items:[]}, pools:{}, settings:{minConfidence:0.65,targetConfidence:0.9}, days:7, now:0,
  })
  assert.match(text,/HKD：成交 1 笔，已实现 320\.00，费用合计 430\.00/)
  assert.match(text,/USD：成交 1 笔，已实现 1\.00，费用合计 2\.00/)
  assert.doesNotMatch(text,/321|432|543|合计：成交/)
})

await s.run()

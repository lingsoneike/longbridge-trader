// White-box tests for lb_performance's report builder. The handler used to hold
// all of this inline; these pin the wording and column order without booting.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createPerformanceReport } from '../../lib/performance-report.js'

const fmt = {
  signed: (v, cur) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}${cur ? ' ' + cur : ''}`,
  money: (v, cur) => `${v.toFixed(2)}${cur ? ' ' + cur : ''}`,
  pct: (v) => `${(v * 100).toFixed(0)}%`,
  table: (rows) => rows.map((r) => r.join(' | ')).join('\n'),
  poolLabel: { short: '短线池', long: '长线池', unassigned: '未分配', allocator: '调度' },
  pipelineById: (state, id) => (state?.items || []).find((p) => p.id === id) || null,
}

const report = createPerformanceReport({
  poolIds: ['short', 'long'],
  poolLabel: fmt.poolLabel,
  signed: fmt.signed,
  money: fmt.money,
  pct: fmt.pct,
  table: fmt.table,
  calibrationFromTrades: () => ({ roles: { short: { delta: 0.05 } }, minSample: 8 }),
  pipelineById: fmt.pipelineById,
})

const zero = () => ({
  fills: 0,
  buys: 0,
  sells: 0,
  realized: 0,
  unrealized: 0,
  commission: 0,
  openPositions: 0,
  wins: 0,
  losses: 0,
  winRate: null,
  volume: 0,
  realizedToday: 0,
})

const perf = {
  totals: { fills: 2, realized: 10, unrealized: 3, commission: 2, currencies: ['HKD', 'USD'] },
  pools: {
    short: { ...zero(), fills: 2, buys: 1, sells: 1, realized: 10, unrealized: 3, commission: 2, wins: 1, winRate: 1, volume: 1000, openPositions: 1, realizedToday: 5 },
    long: zero(),
    unassigned: zero(),
  },
  byCurrency: {
    HKD: { realized: 10, commission: 2, unrealized: 3 },
    USD: { realized: 0, commission: 0, unrealized: 0 },
  },
  byRole: { short: { fills: 2, wins: 1, losses: 0, winRate: 1, realized: 10 } },
  byTier: { filing: { closes: 1, winRate: 1, realized: 10 } },
  byPipeline: { PL1: { fills: 2, wins: 1, losses: 0, winRate: 1, realized: 10 } },
  byBook: {
    paper: { fills: 1, closes: 1, winRate: 1, realized: 5 },
    shadow: { fills: 1, closes: 1, winRate: 1, realized: 5 },
  },
  byDay: [{ date: '2026-11-29', fills: 2, realized: 10, short: 10, long: 0 }],
}

const s = suite('performance-report')

s.test('the report covers pools, currencies, attribution and totals', () => {
  const text = report(perf, {
    positions: {
      positions: {
        A: { pool: 'short', currency: 'HKD' },
        B: { pool: 'short', currency: 'USD' },
      },
      shorts: {},
    },
    pipelines: { items: [{ id: 'PL1', name: '测试线' }] },
    days: 30,
  })
  assert.match(text, /^最近 30 天（模拟盘账本，2 笔成交）/)
  assert.match(text, /短线池：2 笔（买 1／卖 1），已实现 \+10\.00\n/)
  assert.match(text, /（这条池混了多个币种/)
  assert.match(text, /今日已实现 \+5\.00/)
  assert.match(text, /分币种（不做汇率折算）：/)
  assert.match(text, /按角色（谁提的案）：/)
  assert.match(text, /样本不足 1\/8/)
  assert.match(text, /按证据等级（哪种来源的判断赚钱）：/)
  assert.match(text, /filing \| 1 \| 100% \| 10\.00/)
  assert.match(text, /PL1 测试线/)
  assert.match(text, /影子单（实盘模式低置信度）/)
  assert.match(text, /2026-11-29 \| 2 \| 10\.00 \| 10\.00 \| 0/)
  assert.match(text, /合计：已实现 10\.00，浮盈 3\.00，费用合计 2\.00/)
})

s.test('an empty ledger explains itself instead of printing an empty table', () => {
  const empty = report(
    {
      totals: { fills: 0, realized: 0, unrealized: 0, commission: 0, currencies: ['HKD'] },
      pools: { short: zero(), long: zero(), unassigned: zero() },
      byCurrency: { HKD: { realized: 0, commission: 0, unrealized: 0 } },
      byRole: {},
      byTier: {},
      byPipeline: {},
      byBook: {},
      byDay: [],
    },
    { days: 7 },
  )
  assert.match(empty, /还没有成交记录/)
  assert.match(empty, /合计：已实现 0\.00/)
})

s.test('a single-currency pool keeps its unit and drops the mixed-currency note', () => {
  const single = report(perf, { positions: { positions: { A: { pool: 'short', currency: 'HKD' } } }, days: 30 })
  assert.match(single, /已实现 \+10\.00 HKD/)
  assert.doesNotMatch(single, /混了多个币种/)
})

await s.run()

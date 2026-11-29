import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createRebalanceTool } from '../../lib/tools/rebalance.js'

const s = suite('tools/rebalance')
const settings = { minDriftPct: 0.05, marketHolidays: [] }

function make(overrides = {}) {
  const audits = []
  const placed = []
  const tool = createRebalanceTool({
    settings,
    NL: '\n',
    effectiveMode: () => 'paper',
    modeOf: () => 'paper',
    optionalQuotes: async () => ({ '700.HK': { lastDone: 400 } }),
    confirmPhraseMatches: (args, phrase) => String(args.confirm || '') === phrase,
    rebalancePlan: () => ({ rows: [], note: '' }),
    paper: {
      state: {},
      positions: () => [],
    },
    rebalanceRows: (rows) => rows.map((row) => [row.pool === 'short' ? '短线池' : '长线池', row.action, row.amount]),
    rebalanceTitle: (weights, drift) => `再平衡（偏离阈值 ${drift}）`,
    table: (rows) => rows.map((row) => row.join(' | ')).join('\n'),
    POOL_LABEL: { short: '短线池', long: '长线池' },
    POOL_IDS: ['short', 'long'],
    money: (v) => Number(v || 0).toFixed(2),
    sessionFor: () => ({ open: true, reason: '' }),
    audit: (file, entry) => audits.push(entry),
    auditFile: '/tmp/audit.jsonl',
    placePaper: async (order, quote, pool, meta) => {
      placed.push({ order, pool, meta })
      return { ok: true, order: { id: `P${placed.length}` } }
    },
    qty: (n) => String(n),
    poolWeights: { short: 0.4, long: 0.6 },
    ...overrides,
  })
  return { tool, audits, placed }
}

s.test('broker-paper cannot see the local rebalance plan', async () => {
  const { tool } = make({ effectiveMode: () => 'broker-paper' })
  await assert.rejects(() => tool({}), /MODE_BROKER_PAPER/)
})

s.test('only plan or apply are accepted', async () => {
  const { tool } = make()
  await assert.rejects(() => tool({ action: 'trim' }), /action 只能是 plan 或 apply/)
})

s.test('apply without the exact confirm is refused', async () => {
  const { tool } = make()
  await assert.rejects(() => tool({ action: 'apply', confirm: 'rebalance' }), /必须把 confirm 设成 REBALANCE/)
})

s.test('an empty paper book explains there is nothing to rebalance', async () => {
  const { tool } = make()
  assert.match(await tool({}), /还没有持仓，谈不上再平衡/)
})

s.test('plan prints the table and points at apply', async () => {
  const { tool, placed } = make({
    rebalancePlan: () => ({ rows: [{ pool: 'short', action: 'TRIM', amount: 1000, currency: 'HKD' }], note: '偏短线' }),
  })
  const text = await tool({})
  assert.match(text, /再平衡（偏离阈值 0\.05）/)
  assert.match(text, /短线池 \| TRIM \| 1000/)
  assert.match(text, /偏短线/)
  assert.match(text, /要按表减仓：lb_rebalance action=apply confirm=REBALANCE/)
  assert.equal(placed.length, 0)
})

s.test('apply on live refuses and an all-ADD plan says nothing to trim', async () => {
  const live = make({
    modeOf: () => 'live',
    rebalancePlan: () => ({ rows: [{ pool: 'short', action: 'TRIM', amount: 1000, currency: 'HKD' }], note: '' }),
  })
  await assert.rejects(() => live.tool({ action: 'apply', confirm: 'REBALANCE' }), /REBALANCE_LIVE/)

  const addOnly = make({
    rebalancePlan: () => ({ rows: [{ pool: 'long', action: 'ADD', amount: 500, currency: 'HKD' }], note: '' }),
  })
  assert.match(await addOnly.tool({ action: 'apply', confirm: 'REBALANCE' }), /没有超配到需要减仓的池/)
})

s.test('trim sells the pool holdings, skips closed sessions, and stops at the pool amount', async () => {
  const { tool, placed, audits } = make({
    rebalancePlan: () => ({ rows: [{ pool: 'short', action: 'TRIM', amount: 700, currency: 'HKD' }], note: '' }),
    paper: {
      state: {},
      positions: () => [
        { symbol: '700.HK', pool: 'short', currency: 'HKD', quantity: 100, avgCost: 400 },
        { symbol: '9988.HK', pool: 'short', currency: 'HKD', quantity: 100, avgCost: 80 },
        { symbol: 'AAPL.US', pool: 'short', currency: 'USD', quantity: 5, avgCost: 200 },
      ],
    },
    sessionFor: (symbol) => (symbol === '9988.HK' ? { open: false, reason: '周末休市' } : { open: true, reason: '' }),
  })
  const text = await tool({ action: 'apply', confirm: 'REBALANCE' })
  assert.equal(placed.length, 1)
  assert.equal(placed[0].order.symbol, '700.HK')
  assert.equal(placed[0].order.quantity, 1)
  assert.equal(placed[0].meta.reason, 'rebalance:trim')
  assert.match(text, /未减仓：9988\.HK 周末休市。/)
  assert.equal(audits.filter((a) => a.event === 'rebalance.applied').length, 1)
  assert.equal(audits.filter((a) => a.event === 'rebalance.skipped').length, 1)
})

s.run()

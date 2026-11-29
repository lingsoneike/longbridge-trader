import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createPoolsTool } from '../../lib/tools/pools.js'

const POOL_LABEL = { short: '短线池', long: '长线池' }
const money = (v, c) => `${Number(v || 0).toFixed(2)} ${c}`
const ts = (at) => String(at)
const table = (rows) => rows.map((row) => row.join(' | ')).join('\n')

function makeTool(overrides = {}) {
  const base = {
    effectiveMode: () => 'paper',
    optionalQuotes: async () => ({}),
    poolView: () => ({ rows: [], usage: { unassigned: { symbols: [] } } }),
    pendingCommitments: () => ({}),
    pools: { weights: { short: 0.4, long: 0.6 }, directives: { short: {}, long: {} }, decisions: [] },
    pipelines: { items: [] },
    pipelinesOf: () => [],
    pipelineRow: () => ({ exposure: { marketValue: 0, restingNotional: 0 }, daily: { count: 0 } }),
    describeDirection: () => '',
    capsText: () => '',
    POOL_IDS: ['short', 'long'],
    POOL_LABEL,
    MAX_STEP: 0.2,
    MIN_WEIGHT: 0.05,
    MAX_WEIGHT: 0.95,
    money,
    ts,
    table,
    loadedPools: { file: '/tmp/pools.json', recovered: null },
    ...overrides,
  }
  return createPoolsTool(base)
}

const s = suite('tools/pools')

s.test('empty ledger explains how to put money in and still shows directives', async () => {
  const text = await makeTool()()
  assert.match(text, /^资金池（模拟盘，额度生效）/)
  assert.match(text, /短线 40% ／ 长线 60%/)
  assert.match(text, /账本为空/)
  assert.match(text, /短线池指令：未设置/)
  assert.match(text, /决策文件：\/tmp\/pools\.json/)
})

s.test('rows, resting, unassigned and accepted-not-executed are all shown', async () => {
  const text = await makeTool({
    poolView: () => ({
      rows: [
        { pool: 'short', currency: 'HKD', equity: 40000, weight: 0.4, budget: 40000, used: 10000, available: 28000, utilization: 0.25, resting: 2000 },
      ],
      usage: { unassigned: { symbols: ['700.HK', '9988.HK'] } },
    }),
    pendingCommitments: () => ({ short: { HKD: 2000 } }),
  })()
  assert.match(text, /短线池 \| HKD \| 40000\.00 HKD \| 40%/)
  assert.match(text, /其中挂单占用：短线池 2000\.00 HKD/)
  assert.match(text, /另有 2 个未归属持仓/)
  assert.match(text, /已过审待执行：短线池 占 2000\.00 HKD/)
})

s.test('pipelines render rows plus per-pipeline caps', async () => {
  const text = await makeTool({
    pipelinesOf: () => [{ id: 'PL000001', name: '港股半导体', pool: 'short', direction: {}, currency: 'HKD', symbols: ['700.HK'], caps: { maxDailyOrders: 4 } }],
    pipelineRow: () => ({ exposure: { marketValue: 1234, restingNotional: 0 }, daily: { count: 1 } }),
    describeDirection: () => '看多',
    capsText: (caps) => JSON.stringify(caps),
  })()
  assert.match(text, /管线（池下面的子额度，lb_propose 必须指定）/)
  assert.match(text, /PL000001 \| 港股半导体 \| 短线池 \| 看多 \| HKD \| 1 个/)
  assert.match(text, /1\/4 \| 启用/)
  assert.match(text, /PL000001 单笔\/总额\/每日\/每日名义\/持仓 \{"maxDailyOrders":4\}/)
})

s.test('without pipelines it points at lb_pipeline create', async () => {
  const text = await makeTool()()
  assert.match(text, /还没有管线：用 lb_pipeline action=create 建一条/)
})

s.test('a recovered pools file is called out', async () => {
  const text = await makeTool({ loadedPools: { file: '/tmp/pools.json', recovered: '/tmp/pools.json.broken' } })()
  assert.match(text, /原文件无法解析，已改名保留为 \/tmp\/pools\.json\.broken/)
})

s.run()

import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createPipelineTool } from '../../lib/tools/pipeline.js'

const NL = '\n'
const table = (rows) => rows.map((row) => row.join(' | ')).join(NL)

function harness({ items = [], crew = null, decisions = [], poolSums = null } = {}) {
  const pipelineState = { items }
  const tool = createPipelineTool({
    pipelines: pipelineState,
    humanOnly: () => {
      throw new Error('[HUMAN_ONLY] 管线配置只能在面板里改。')
    },
    pipelinesOf: (state) => state.items,
    pipelineRow: (item) => ({
      exposure: { marketValue: 1234, restingNotional: 500, restingCount: 2 },
      daily: { count: 1 },
    }),
    pipelineCrew: () => crew,
    poolLabel: { short: '短线池', long: '长线池' },
    describeDirection: (direction) => `theme:${direction?.theme || 'none'}`,
    capitalText: (value) => `${value} HKD`,
    money: (value, currency) => `${Number(value || 0).toFixed(2)} ${currency || 'HKD'}`,
    capsText: (caps) => `${caps?.maxNotional || 0}/${caps?.maxOrderNotional || 0}`,
    capsByPool: () => poolSums || { short: { HKD: 50000 } },
    recentDecisions: () => decisions,
    ts: (value) => `T${value}`,
    table,
    NL,
  })
  return { tool }
}

const s = suite('tool-pipeline')

s.test('every write action is human-only', async () => {
  const h = harness()
  for (const action of ['create', 'update', 'enable', 'disable', 'remove']) {
    await assert.rejects(() => h.tool({ action }), /HUMAN_ONLY/)
  }
})

s.test('an unknown action is treated as a panel write and refused', async () => {
  const h = harness()
  await assert.rejects(() => h.tool({ action: 'nope' }), /HUMAN_ONLY/)
})

s.test('an empty list explains how to create the first pipeline', async () => {
  const h = harness({ items: [] })
  const text = await h.tool({ action: 'list' })
  assert.match(text, /还没有管线。先建一条/)
  assert.match(text, /DIRECT_UNSET/)
  assert.match(text, /kind=bond \+ riskLevel=low/)
})

s.test('list renders pipeline rows, caps and pool sums', async () => {
  const h = harness({
    items: [
      {
        id: 'PL000001',
        name: '港股半导体',
        pool: 'short',
        direction: { theme: '半导体' },
        capital: 200000,
        currency: 'HKD',
        symbols: ['700.HK', '9988.HK'],
        markets: ['HK'],
        caps: { maxNotional: 200000, maxOrderNotional: 50000, maxDailyOrders: 4 },
        enabled: true,
      },
      {
        id: 'PL000002',
        name: '债券',
        pool: 'long',
        direction: { theme: '短久期' },
        currency: 'HKD',
        symbols: [],
        caps: { maxNotional: 100000, maxOrderNotional: 25000, maxDailyOrders: 4 },
        enabled: false,
      },
    ],
    crew: { id: 'CR000001', enabled: false },
  })
  const text = await h.tool({ action: 'list' })
  assert.match(text, /PL000001 \| 港股半导体 \| 短线池 \| theme:半导体 \| 200000 HKD（资金）/)
  assert.match(text, /CR000001（关闭）/)
  assert.match(text, /PL000002 .*已停用/)
  assert.match(text, /市场 HK｜白名单 700\.HK, 9988\.HK/)
  assert.match(text, /白名单 （空）/)
  assert.match(text, /短线池 管线总额度 50000\.00 HKD/)
  assert.match(text, /超出部分会先被池校验拦住/)
})

s.test('decisions is empty when the ledger has no rows', async () => {
  const h = harness({ decisions: [] })
  assert.equal(await h.tool({ action: 'decisions' }), '还没有管线变更记录。')
})

s.test('decisions renders after-state and note rows', async () => {
  const h = harness({
    decisions: [
      { at: 100, action: 'update', pipelineId: 'PL000001', after: { name: '港股', caps: { maxNotional: 1, maxOrderNotional: 2 } } },
      { at: 200, action: 'disable', pipelineId: 'PL000002', note: '暂停' },
    ],
  })
  const text = await h.tool({ action: 'decisions', pipeline: 'pl000001' })
  assert.match(text, /T100 \| update \| PL000001 \| 港股 1\/2/)
  assert.match(text, /T200 \| disable \| PL000002 \| 暂停/)
})

await s.run()

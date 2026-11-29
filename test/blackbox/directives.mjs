// The allocator's directives are entry rules, and an exit is not an entry.
//
// A pool at maxNewPositions must still be able to close what it holds, and a
// symbol dropped from focus must still be sellable. Otherwise the "hard
// constraint" turns into a trap: the cap that was meant to stop new risk is
// what keeps the old risk open. This suite boots the plugin over a profile
// seeded the way a restart would find it, then proposes through the real tool
// definitions.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, home, cleanup } from './_env.mjs'
import { createPipeline, defaultPipelines, savePipelines } from '../../lib/pipelines.js'
import { defaultPools, savePools } from '../../lib/pools.js'

const profileDir = join(home(), '.dsh', 'longbridge-trader')
mkdirSync(profileDir, { recursive: true })

// One long pipeline that is allowed to trade 700.HK, so the refusal that does
// (or does not) happen is about directives, not about pipelines.
const pipelines = defaultPipelines()
const made = createPipeline(pipelines, {
  pool: 'long',
  capital: 200000,
  currency: 'HKD',
  theme: '港股测试',
  symbols: ['700.HK'],
  name: 'directive-test',
})
assert.equal(made.ok, true, made.code)
savePipelines(join(profileDir, 'pipelines.json'), pipelines)
const pipelineId = pipelines.items[0].id

// The pool is full (cap 0) and the held symbol is not in focus — both rules
// would refuse a *new* entry. The position is already ours, so selling it must
// remain possible.
const pools = defaultPools()
pools.directives.long.maxNewPositions = 0
pools.directives.long.focus = ['9988.HK']
pools.directives.long.note = '只做新仓，平仓不受限'
savePools(join(profileDir, 'pools.json'), pools)

// A paper book that already holds 100 shares of 700.HK in the long pool.
writeFileSync(
  join(profileDir, 'paper.json'),
  JSON.stringify(
    {
      version: 3,
      createdAt: new Date().toISOString(),
      seq: 0,
      cash: { HKD: 1_000_000, USD: 100_000, CNH: 500_000 },
      realized: { short: 0, long: 0, unassigned: 0 },
      positions: {
        '700.HK': {
          symbol: '700.HK',
          currency: 'HKD',
          quantity: 100,
          avgCost: 400,
          pool: 'long',
          book: 'paper',
          pipeline: pipelineId,
          openedAt: new Date(Date.now() - 86_400_000).toISOString(),
        },
      },
      shorts: {},
      orders: [],
      adjustments: [],
    },
    null,
    2,
  ),
  'utf8',
)

const app = await boot({ mode: 'paper', verifyEvidence: false })
const s = suite('blackbox-directives')

async function invoke(name, args = {}) {
  const definition = app.tools.get(name)
  assert.ok(definition, `tool ${name} is missing`)
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`tool ${name} did not settle in 5s`)), 5_000)
  })
  try {
    return await Promise.race([Promise.resolve().then(() => definition.execute(args, {})), timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function outcome(name, args = {}) {
  try {
    return { kind: 'text', value: await invoke(name, args) }
  } catch (error) {
    return { kind: 'error', error }
  }
}

// The proposal path scores confidence against registered evidence; one dated
// announcement is enough to keep this suite about directives.
await invoke('lb_evidence', {
  action: 'add',
  symbol: '700.HK',
  url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1120/2026112000001.pdf',
  title: '测试公告：季度业绩',
  summary: '用于黑盒指令契约测试。',
  direction: 'bullish',
  publishedAt: new Date().toISOString(),
})

const proposal = (side, symbol, quantity, price) => ({
  role: 'long',
  pipeline: pipelineId,
  symbol,
  side,
  quantity,
  orderType: 'LO',
  price,
  thesis: '黑盒契约检查：验证平仓不被建仓指令挡住。',
  confidence: 0.8,
})

s.test('lb_positions honours fields and refuses a column it does not have', async () => {
  const text = await invoke('lb_positions', { fields: ['symbol', 'quantity'] })
  assert.match(String(text), /代码\s+数量/)
  assert.doesNotMatch(String(text), /代码\s+名称\s+方向/)
  const bad = await outcome('lb_positions', { fields: ['nope'] })
  assert.equal(bad.kind, 'error')
  assert.match(bad.error.message, /\[UNKNOWN_FIELD\]/)
})

s.test('lb_brief stays short by default and grows when detail=full', async () => {
  const brief = String(await invoke('lb_brief', {}))
  const full = String(await invoke('lb_brief', { detail: 'full' }))
  assert.ok(Buffer.byteLength(brief) < Buffer.byteLength(full), 'full detail must return more text')
  assert.match(full, /代码\s+名称|代码\s+数量/)
})

s.test('a full pool still cannot add a new position', async () => {
  const result = await outcome('lb_propose', proposal('buy', '700.HK', 100, 400))
  assert.equal(result.kind, 'error')
  assert.match(result.error.message, /\[MAX_POSITIONS\]|\[FOCUS_MISMATCH\]/)
})

let sellTicket = null

s.test('selling the held position succeeds despite cap 0 and a focus list without it', async () => {
  const result = await outcome('lb_propose', proposal('sell', '700.HK', 100, 400))
  assert.equal(result.kind, 'text', result.kind === 'error' ? result.error.message : '')
  assert.match(result.value, /提案 T\d+ 已创建/)
  sellTicket = /提案 (T\d+)/.exec(result.value)?.[1] || null
  assert.ok(sellTicket, 'the ticket id must be readable from the answer')
})

s.test('the closing ticket can still be reviewed and executed', async () => {
  const reviewed = await invoke('lb_review', { ticketId: sellTicket })
  assert.match(String(reviewed), /审核通过|已通过|approved/i)
  const executed = await outcome('lb_execute_ticket', { ticketId: sellTicket, remark: 'directive-close' })
  assert.equal(executed.kind, 'text', executed.kind === 'error' ? executed.error.message : '')
  assert.match(String(executed.value), /模拟|挂单|成交/)
})

s.test('lb_orders honours fields on the paper book', async () => {
  const text = String(await invoke('lb_orders', { fields: ['symbol', 'status'] }))
  assert.match(text, /代码\s+状态|没有订单/)
})

s.test('a second identical proposal is refused while the first is still open', async () => {
  const result = await outcome('lb_propose', proposal('sell', '700.HK', 100, 400))
  assert.equal(result.kind, 'error')
  assert.match(result.error.message, /\[DUPLICATE_PROPOSAL\]|\[DUPLICATE_ORDER\]/)
})

await s.run()
await app.close()
cleanup()

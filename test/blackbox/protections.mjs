// Protections are a proposal gate: they must stop a new entry and must never
// block an exit. This suite seeds three losing closes for one symbol, enables
// stoplossGuard in config, and drives the real tool definitions.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, home, cleanup } from './_env.mjs'
import { createPipeline, defaultPipelines, savePipelines } from '../../lib/pipelines.js'
import { defaultPools, savePools } from '../../lib/pools.js'

const profileDir = join(home(), '.dsh', 'longbridge-trader')
mkdirSync(profileDir, { recursive: true })

const pipelines = defaultPipelines()
const made = createPipeline(pipelines, {
  pool: 'long',
  capital: 200000,
  currency: 'HKD',
  theme: '港股保护测试',
  symbols: ['700.HK', '9988.HK'],
  name: 'protection-test',
})
assert.equal(made.ok, true, made.code)
savePipelines(join(profileDir, 'pipelines.json'), pipelines)
const pipelineId = pipelines.items[0].id

const pools = defaultPools()
pools.directives.long.maxNewPositions = 5
pools.directives.long.focus = ['700.HK', '9988.HK']
savePools(join(profileDir, 'pools.json'), pools)

const now = Date.now()
const losingClose = (id, minutesAgo) => ({
  id,
  symbol: '9988.HK',
  side: 'Sell',
  currency: 'HKD',
  quantity: 100,
  price: 90,
  avgFillPrice: 90,
  filledQuantity: 100,
  filledNotional: 9000,
  status: 'Filled',
  realizedPnl: -100,
  commission: 5,
  feesTotal: 5,
  pool: 'long',
  pipeline: pipelineId,
  createdAt: new Date(now - minutesAgo * 60_000).toISOString(),
  filledAt: new Date(now - minutesAgo * 60_000).toISOString(),
})

writeFileSync(
  join(profileDir, 'paper.json'),
  JSON.stringify(
    {
      version: 3,
      createdAt: new Date().toISOString(),
      seq: 0,
      cash: { HKD: 1_000_000, USD: 100_000, CNH: 500_000 },
      realized: { short: 0, long: -300, unassigned: 0 },
      positions: {
        '700.HK': {
          symbol: '700.HK',
          currency: 'HKD',
          quantity: 100,
          avgCost: 400,
          pool: 'long',
          book: 'paper',
          pipeline: pipelineId,
          openedAt: new Date(now - 86_400_000).toISOString(),
        },
      },
      shorts: {},
      orders: [losingClose('P000001', 30), losingClose('P000002', 60), losingClose('P000003', 90)],
      adjustments: [],
    },
    null,
    2,
  ),
  'utf8',
)

const app = await boot({
  mode: 'paper',
  verifyEvidence: false,
  watchdog: {
    protections: {
      stoplossGuard: { enabled: true, lookbackHours: 24, tradeLimit: 3, stopMinutes: 120 },
    },
  },
})
const s = suite('blackbox-protections')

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

await invoke('lb_evidence', {
  action: 'add',
  symbol: '9988.HK',
  url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1120/2026112000002.pdf',
  title: '测试公告：保护闸契约',
  summary: '用于黑盒保护策略测试。',
  direction: 'bullish',
  publishedAt: new Date().toISOString(),
})

// The closing case needs its own symbol's evidence; confidence is per symbol.
await invoke('lb_evidence', {
  action: 'add',
  symbol: '700.HK',
  url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1120/2026112000003.pdf',
  title: '测试公告：平仓放行契约',
  summary: '用于黑盒保护策略测试。',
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
  thesis: '黑盒契约检查：保护锁只挡新开仓。',
  confidence: 0.8,
})

s.test('a new entry is refused while stoplossGuard is active', async () => {
  const result = await outcome('lb_propose', proposal('buy', '9988.HK', 100, 90))
  assert.equal(result.kind, 'error')
  assert.match(result.error.message, /\[PROTECTION_ACTIVE\].*STOPLOSS_GUARD/)
})

s.test('a closing sell is not blocked by the protection lock', async () => {
  const result = await outcome('lb_propose', proposal('sell', '700.HK', 100, 400))
  assert.equal(result.kind, 'text', result.kind === 'error' ? result.error.message : '')
  assert.match(result.value, /提案 T\d+ 已创建/)
})

s.test('lb_status reports the enabled rule and the lock', async () => {
  const text = String(await invoke('lb_status', {}))
  assert.match(text, /保护策略：止损保护/)
  assert.match(text, /STOPLOSS_GUARD/)
})

await s.run()
await app.close()
cleanup()

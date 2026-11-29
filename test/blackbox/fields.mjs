// Black-box checks for the column projections extracted into lib/rows.js and
// for the human-only gate (lib/ui-errors.js): these are the shapes a Host sees,
// not the pure functions themselves.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, home, cleanup } from './_env.mjs'

const profileDir = join(home(), '.dsh', 'longbridge-trader')
mkdirSync(profileDir, { recursive: true })

// Pin the clock: this suite asserts a "today" window, and a run that
// crosses midnight between seeding and querying would otherwise turn
// every seeded order into yesterday's.
const now = Date.parse('2026-11-30T02:00:00Z')
const orders = Array.from({ length: 25 }, (_, index) => ({
  id: `P${String(index + 1).padStart(6, '0')}`,
  symbol: '700.HK',
  currency: 'HKD',
  side: 'Buy',
  quantity: 100,
  filledQuantity: 100,
  limitPrice: 400,
  avgFillPrice: 400,
  commission: 1,
  status: 'Filled',
  book: 'paper',
  createdAt: new Date(now - index * 1000).toISOString(),
  filledAt: new Date(now - index * 1000).toISOString(),
  pool: null,
  pipeline: null,
}))

writeFileSync(
  join(profileDir, 'paper.json'),
  JSON.stringify(
    {
      version: 3,
      createdAt: new Date().toISOString(),
      seq: 25,
      cash: { HKD: 1_000_000, USD: 100_000, CNH: 500_000 },
      realized: { short: 0, long: 0, unassigned: 0 },
      positions: { '700.HK': { symbol: '700.HK', currency: 'HKD', quantity: 100, avgCost: 400, pool: null } },
      shorts: {},
      orders,
      adjustments: [],
    },
    null,
    2,
  ),
  'utf8',
)

const app = await boot({ mode: 'paper', verifyEvidence: false, testNow: now })
const s = suite('blackbox-fields')

async function invoke(name, args = {}) {
  const definition = app.tools.get(name)
  assert.ok(definition, `tool ${name} is missing`)
  return definition.execute(args, {})
}

async function errorOf(name, args = {}) {
  try {
    await invoke(name, args)
    return null
  } catch (error) {
    return error
  }
}

s.test('lb_orders lists 20 of 25 paper orders and says so', async () => {
  const text = await invoke('lb_orders', {})
  assert.match(text, /（已截断：返回 20\/25 条/)
  assert.equal((text.match(/^P\d{6}/gm) || []).length, 20)
})

s.test('lb_orders fields keeps only the requested columns', async () => {
  const text = await invoke('lb_orders', { fields: ['symbol', 'quantity'] })
  assert.match(text, /代码 *数量/)
  assert.doesNotMatch(text, /状态/)
})

s.test('unknown order and position fields are refused by name', async () => {
  const orderError = await errorOf('lb_orders', { fields: ['nope'] })
  assert.ok(orderError)
  assert.match(orderError.message, /\[UNKNOWN_FIELD\] 订单没有字段「nope」；可用：id、symbol/)
  const positionError = await errorOf('lb_positions', { fields: ['nope'] })
  assert.ok(positionError)
  assert.match(positionError.message, /\[UNKNOWN_FIELD\] 持仓没有字段「nope」/)
})

s.test('lb_pipeline create is human-only over the tool path', async () => {
  const error = await errorOf('lb_pipeline', { action: 'create', pool: 'short', capital: 1000, theme: 'x' })
  assert.ok(error)
  assert.match(error.message, /HUMAN_ONLY/)
})

await s.run()
await app.stop()
await app.close()
cleanup()

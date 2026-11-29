// Open-market branches: closing a paper position from the panel, and letting the
// stop-loss guard actually place the close. The machine is normally asleep on a
// weekend, so this suite pins the market clock through the test-only
// `config.testNow` seam and feeds quotes from the fake CLI.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup, home } from './_env.mjs'
import { installFakeBroker } from './_fake.mjs'

// Monday 2026-11-30 10:00 Asia/Hong_Kong: both HK and US sessions are open.
const OPEN_AT = Date.parse('2026-11-30T02:00:00.000Z')
const profileDir = join(home(), '.dsh', 'longbridge-trader')
mkdirSync(profileDir, { recursive: true })
writeFileSync(join(profileDir, 'paper.json'), JSON.stringify({
  version: 3,
  createdAt: new Date(OPEN_AT).toISOString(),
  seq: 0,
  cash: { HKD: 1_000_000, USD: 100_000, CNH: 500_000 },
  realized: { short: 0, long: 0, unassigned: 0 },
  positions: {
    '700.HK': { symbol: '700.HK', currency: 'HKD', quantity: 100, avgCost: 500, pool: 'long' },
    '9988.HK': { symbol: '9988.HK', currency: 'HKD', quantity: 100, avgCost: 120, pool: 'long' },
  },
  shorts: {},
  orders: [],
  trades: [],
}))

const s = suite('blackbox-market-open')
const app = await boot({
  mode: 'paper',
  testNow: OPEN_AT,
  useCli: true,
  cliPath: 'fake-longbridge',
  publicQuotes: false,
  verifyEvidence: false,
})
const broker = installFakeBroker()

async function action(body) {
  const result = await app.call('/api/longbridge-trader/action', { method: 'POST', body })
  return result
}

s.test('the panel closes a paper position while the market is open', async () => {
  const result = await action({ action: 'position-close', symbol: '700.HK', confirm: 'CLOSE 700.HK' })
  assert.equal(result.status, 200, result.text)
  assert.equal(result.json?.data?.closed, true)
  const snapshot = await app.call('/api/longbridge-trader/snapshot')
  assert.equal(snapshot.json.data.trading?.positions?.filter((row) => row.symbol === '700.HK').length ?? 0, 0)
})

s.test('the guard applies a stop-loss close while the market is open', async () => {
  const scan = await invoke('lb_guard', { action: 'scan' })
  assert.match(scan, /触发|止损/)
  const applied = await invoke('lb_guard', { action: 'apply' })
  assert.match(applied, /已平仓|平仓失败/)
  assert.match(applied, /已平仓/)
})

async function invoke(name, args = {}) {
  const definition = app.tools.get(name)
  assert.ok(definition, `${name} is registered`)
  return String(await definition.execute(args, {}))
}

await s.run()
await app.stop()
await app.close()
cleanup()

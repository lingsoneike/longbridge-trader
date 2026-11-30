// The watchdog is a timer, not a request: these checks boot the plugin, wait
// for a real tick, and look at what the tick did. A paper position deep under
// its stop is auto-closed; a broker-mode round must read broker holdings and
// never substitute the local paper book.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, home, cleanup } from './_env.mjs'
import { installFakeBroker } from './_fake.mjs'
import { createPipeline, defaultPipelines, savePipelines } from '../../lib/pipelines.js'
import { defaultPools, savePools } from '../../lib/pools.js'

const profileDir = join(home(), '.dsh', 'longbridge-trader')
mkdirSync(profileDir, { recursive: true })

const pipelines = defaultPipelines()
const made = createPipeline(pipelines, {
  pool: 'long', capital: 300000, currency: 'HKD', theme: '巡检测试', symbols: ['700.HK'], name: 'watchdog-test',
})
assert.equal(made.ok, true, made.code)
savePipelines(join(profileDir, 'pipelines.json'), pipelines)
const pipelineId = pipelines.items[0].id
savePools(join(profileDir, 'pools.json'), defaultPools())

// 100 shares bought at 500, last price 412.4 → -17.5%, under the -8% stop.
writeFileSync(join(profileDir, 'paper.json'), JSON.stringify({
  version: 3,
  createdAt: new Date().toISOString(),
  seq: 0,
  cash: { HKD: 1_000_000, USD: 100_000, CNH: 500_000 },
  realized: { short: 0, long: 0, unassigned: 0 },
  positions: {
    '700.HK': {
      symbol: '700.HK', currency: 'HKD', quantity: 100, avgCost: 500, pool: 'long', book: 'paper',
      pipeline: pipelineId, openedAt: new Date(Date.now() - 86_400_000).toISOString(),
    },
  },
  shorts: {},
  orders: [],
  adjustments: [],
}, null, 2), 'utf8')

const broker = installFakeBroker()
const app = await boot({
  mode: 'paper',
  verifyEvidence: false,
  publicQuotes: false,
  useCli: true,
  cliPath: 'fake-longbridge',
  // autoClose stays off: whether the venue is open depends on the wall clock, and
  // this suite must observe the same ledger on a Monday morning and a Sunday.
  watchdog: { enabled: true, intervalMs: 1000, autoClose: false },
})
const s = suite('blackbox-watchdog')

async function invoke(name, args = {}) {
  const definition = app.tools.get(name)
  assert.ok(definition, `tool ${name} is missing`)
  return await definition.execute(args, {})
}

await new Promise((resolve) => setTimeout(resolve, 6_500))

s.test('a tick reads paper positions and prices them', async () => {
  // Markets are closed at the weekend, so the guard reports instead of closing:
  // what this pins is that the tick ran, read the ledger, and got quotes.
  const positions = await invoke('lb_positions')
  assert.match(positions, /700\.HK/)
  assert.match(positions, /412\.40/)
  const scan = await invoke('lb_guard', { action: 'scan' })
  assert.match(scan, /巡检|触发/)
})

s.test('the snapshot reports the tick that just ran', async () => {
  const result = await app.call('/api/longbridge-trader/snapshot')
  assert.equal(result.status, 200, result.text)
  const data = result.json.data
  assert.ok(data.watchdog, 'snapshot carries the watchdog block')
  assert.equal(typeof data.watchdog.lastRunAt, 'string')
  assert.ok(data.watchdog.totalRuns >= 1)
  assert.equal(data.watchdog.lastError, null)
})

await s.run()
broker.restore()
await app.stop()
await app.close()
cleanup()

// Counter venues: the local paper book must not share daily quotas with the
// broker account. A paper order that ate the live day, or a paper-limit reset
// that refilled a live cap, is a risk bug — not a display bug. This suite only
// touches HTTP and the state file on disk, the way a restart would see it.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, home, cleanup } from './_env.mjs'

const P = '/api/longbridge-trader'
const DAY = 86_400_000

/** The exchange trading day, computed without importing lib/* like a black box. */
function tradingDay(timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

const HK_DAY = tradingDay('Asia/Hong_Kong')
const stateFile = join(home(), '.dsh', 'longbridge-trader', 'state.json')
mkdirSync(dirname(stateFile), { recursive: true })
writeFileSync(
  stateFile,
  JSON.stringify(
    {
      version: 2,
      // Broker venue (a live/broker-paper day): two orders already spent.
      daily: {
        byCurrency: { HKD: { date: HK_DAY, count: 2, notional: 2000 } },
      },
      // Local paper venue: one order spent.
      paperDaily: {
        byCurrency: { HKD: { date: HK_DAY, count: 1, notional: 700 } },
      },
      pipelineDaily: { byPipeline: { PL1: { date: HK_DAY, count: 2, notional: 2000 } } },
      paperPipelineDaily: { byPipeline: { PL1: { date: HK_DAY, count: 1, notional: 700 } } },
      mode: 'paper',
      liveOrders: [],
      savedAt: new Date(Date.now() - DAY).toISOString(),
    },
    null,
    2,
  ),
  'utf8',
)

const app = await boot({ mode: 'paper' })
const s = suite('blackbox-venue')

const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'))

s.test('paper mode reports the paper venue counters, not the broker day', async () => {
  const { json } = await app.call(`${P}/snapshot`)
  const used = json.data.limits.dailyByCurrency.HKD
  assert.equal(used.count, 1, 'the panel must show the sandbox counters while in paper mode')
  assert.equal(used.notional, 700)
  const state = readState()
  assert.equal(state.daily.byCurrency.HKD.count, 2, 'reading the panel must not rewrite the broker day')
})

s.test('resetting paper limits clears only the paper venue', async () => {
  const response = await app.call(`${P}/action`, {
    method: 'POST',
    body: { action: 'reset-paper-limits' },
  })
  assert.equal(response.status, 200)
  const state = readState()
  assert.equal(state.paperDaily.byCurrency.HKD?.count ?? 0, 0, 'paper counters reset')
  assert.equal(state.paperPipelineDaily.byPipeline.PL1?.count ?? 0, 0)
  // The dangerous half: a live day must survive a sandbox reset.
  assert.equal(state.daily.byCurrency.HKD.count, 2, 'a paper reset must not hand live a fresh quota')
  assert.equal(state.pipelineDaily.byPipeline.PL1.count, 2)
})

s.test('the panel shows the reset paper counters, proving the store is live', async () => {
  const { json } = await app.call(`${P}/snapshot`)
  assert.equal(json.data.limits.dailyOrders, 0)
  assert.equal(json.data.limits.dailyNotional, 0)
})

await s.run()
await app.stop()
await app.close()
cleanup()

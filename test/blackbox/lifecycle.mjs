// T4.5/T4.6: cancel returns the partial-fill shape and releases the unfilled
// daily quota; orphan journal rows are reported, never auto-cancelled.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, home, cleanup } from './_env.mjs'

const profileDir = join(home(), '.dsh', 'longbridge-trader')
mkdirSync(profileDir, { recursive: true })

// One partially filled resting order: 100 planned, 40 done, 60 left to release.
writeFileSync(
  join(profileDir, 'paper.json'),
  JSON.stringify(
    {
      version: 3,
      createdAt: new Date().toISOString(),
      seq: 1,
      cash: { HKD: 1_000_000, USD: 100_000, CNH: 500_000 },
      realized: { short: 0, long: 0, unassigned: 0 },
      positions: {},
      shorts: {},
      orders: [
        {
          id: 'P000001',
          symbol: '700.HK',
          side: 'Buy',
          orderType: 'LO',
          status: 'New',
          quantity: 100,
          filledQuantity: 40,
          price: 400,
          notional: 1000,
          currency: 'HKD',
          pool: 'long',
          createdAt: new Date().toISOString(),
          expiresAt: 0,
        },
        {
          id: 'P000002',
          symbol: '700.HK',
          side: 'Buy',
          orderType: 'LO',
          status: 'New',
          quantity: 100,
          filledQuantity: 0,
          price: 400,
          notional: 1000,
          currency: 'HKD',
          pool: 'long',
          createdAt: new Date().toISOString(),
          expiresAt: 0,
        },
      ],
      adjustments: [],
    },
    null,
    2,
  ),
  'utf8',
)

// Two journal rows whose tickets cannot exist after this restart.
const journalRow = (orderId, ticketId) => ({
  orderId,
  ticketId,
  venue: 'live',
  state: 'submitted',
  at: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
})
writeFileSync(
  join(profileDir, 'state.json'),
  JSON.stringify(
    {
      version: 3,
      liveOrders: [journalRow('900000000001', 'T900001'), journalRow('900000000002', 'T900002')],
      savedAt: new Date().toISOString(),
    },
    null,
    2,
  ),
  'utf8',
)

const app = await boot({ mode: 'paper', verifyEvidence: false })
const s = suite('blackbox-lifecycle')

async function invoke(name, args = {}) {
  const definition = app.tools.get(name)
  assert.ok(definition, `tool ${name} is missing`)
  return definition.execute(args, {})
}

s.test('a partial cancel reports canceled/filled/remaining', async () => {
  const text = String(await invoke('lb_cancel_order', { orderId: 'P000001' }))
  assert.match(text, /结果：\{"canceled":true,"filled":40,"remaining":60\}/)
})

s.test('the panel cancels a resting paper order through /action', async () => {
  const result = await app.call('/api/longbridge-trader/action', {
    method: 'POST',
    body: { action: 'order-cancel', orderId: 'P000002' },
  })
  assert.equal(result.status, 200)
  assert.equal(result.json.data.cancelled, true)
  assert.equal(result.json.data.orderId, 'P000002')
})

s.test('orphan journal rows are listed but not cancelled', async () => {
  const text = String(await invoke('lb_status', {}))
  assert.match(text, /孤儿单：2 条/)
  assert.match(text, /T900001/)
  assert.match(text, /只报告，不自动撤/)
})

await s.run()
await app.close()
cleanup()

import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { pollOrderDetail } from '../../lib/order-tracking.js'

const s = suite('order-tracking')
const pending = (status) => [1, 2, 3, 4, 7].includes(Number(status))

s.test('no order id means no calls and null', async () => {
  let calls = 0
  const out = await pollOrderDetail('', { fetchDetail: () => { calls += 1 }, isPending: pending })
  assert.equal(out, null)
  assert.equal(calls, 0)
})

s.test('a settled first poll stops immediately and never sleeps', async () => {
  const sleeps = []
  const out = await pollOrderDetail('O1', {
    fetchDetail: async () => ({ status: 5 }),
    isPending: pending,
    sleep: async (ms) => { sleeps.push(ms) },
  })
  assert.equal(out.status, 5)
  assert.equal(sleeps.length, 0)
})

s.test('pending statuses retry with the configured delay', async () => {
  const sleeps = []
  let calls = 0
  const out = await pollOrderDetail('O1', {
    attempts: 3,
    delayMs: 5,
    fetchDetail: async () => { calls += 1; return { status: 7 } },
    isPending: pending,
    sleep: async (ms) => { sleeps.push(ms) },
  })
  assert.equal(calls, 3)
  assert.deepEqual(sleeps, [5, 5])
  assert.equal(out.status, 7)
})

s.test('a string status is not treated as conclusive', async () => {
  const out = await pollOrderDetail('O1', {
    attempts: 1,
    fetchDetail: async () => ({ status: 'Filled' }),
    isPending: pending,
    sleep: async () => {},
  })
  assert.equal(out.status, 'Filled')
})

s.test('throwing polls are swallowed and retried', async () => {
  let calls = 0
  const out = await pollOrderDetail('O1', {
    attempts: 3,
    fetchDetail: async () => { calls += 1; if (calls < 3) throw new Error('timeout'); return { status: 5 } },
    isPending: pending,
    sleep: async () => {},
  })
  assert.equal(calls, 3)
  assert.equal(out.status, 5)
})

await s.run()

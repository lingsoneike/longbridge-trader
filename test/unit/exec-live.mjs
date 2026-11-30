import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createExecLive } from '../../lib/exec-live.js'

const s = suite('exec-live')

function make(overrides = {}) {
  const calls = { bump: [], unbump: [], pipelineBump: [], pipelineUnbump: [], audits: [], released: [], unconfirmed: [], unburned: [], remembered: [], live: [] }
  const result = {
    orderId: 'O-1',
    clientRequestId: 'crid-1',
    status: 'Filled',
    statusCode: 5,
    filled: 100,
    avgPrice: 412.4,
  }
  const base = {
    bumpDaily: (n, c) => calls.bump.push([n, c]),
    bumpPipelineDaily: (p, n, c) => calls.pipelineBump.push([p, n, c]),
    unbumpDaily: (n, c) => calls.unbump.push([n, c]),
    unbumpPipelineDaily: (p, n, c) => calls.pipelineUnbump.push([p, n, c]),
    placeLive: async () => result,
    isUnknownSubmitOutcome: (error) => error?.unknown === true,
    markTicketUnconfirmed: (id) => {
      calls.unconfirmed.push(id)
      return { ok: true }
    },
    releaseTicket: (id) => {
      calls.released.push(id)
      return { ok: true }
    },
    persistState: () => true,
    burnJournal: { unburn: (id) => calls.unburned.push(id) },
    audit: (file, entry) => calls.audits.push(entry),
    auditFile: 'audit.jsonl',
    rememberOrder: (order) => calls.remembered.push(order),
    rememberLiveOrder: (row) => calls.live.push(row),
    isPendingOrderStatus: (code) => Number(code) < 4,
    describeOrder: (order) => `${order.side} ${order.quantity} ${order.symbol}`,
    price: (v) => Number(v).toFixed(2),
  }
  return { calls, base, result, overrides }
}

const order = () => ({ symbol: '700.HK', side: 'Buy', quantity: 100, notional: 41240, currency: 'HKD', price: 412.4, book: 'live', venue: 'live' })

s.test('the submit path is told which mode it was approved for', async () => {
  const { base, result } = make()
  let seen = null
  base.placeLive = async (creds, order, remark, meta) => {
    seen = meta.expectedMode
    return result
  }
  const run = createExecLive(base)
  await run({
    creds: {},
    order: order(),
    remark: 'r',
    meta: { pipeline: null, venue: 'live' },
    ticketId: 'T1',
    pending: {},
    mode: 'live',
    brokerVenue: false,
    shadowBroker: false,
  })
  assert.equal(seen, 'live')
})

s.test('reserves the daily slot before submitting and reports the live order', async () => {
  const { calls, base } = make()
  const run = createExecLive(base)
  const meta = { pipeline: 'PL1', venue: 'live' }
  const text = await run({ creds: {}, order: order(), remark: 'r', meta, ticketId: 'T1', pending: { pipeline: 'PL1' }, mode: 'live', brokerVenue: false, shadowBroker: false })
  assert.equal(meta.preCounted, true)
  assert.deepEqual(calls.bump, [[41240, 'HKD']])
  assert.deepEqual(calls.pipelineBump, [['PL1', 41240, 'HKD']])
  assert.match(text, /\[live\] 已按票据 T1/)
  assert.match(text, /订单号：O-1/)
  assert.deepEqual(calls.live[0], { orderId: 'O-1', symbol: '700.HK', pipeline: 'PL1', clientRequestId: 'crid-1', ticketId: 'T1', venue: 'live' })
})

s.test('broker-paper books no live quota and says which book was used', async () => {
  const { calls, base } = make()
  const run = createExecLive(base)
  const meta = { pipeline: null, venue: 'broker-paper' }
  const text = await run({ creds: {}, order: order(), remark: 'r', meta, ticketId: 'T2', pending: {}, mode: 'broker-paper', brokerVenue: true, shadowBroker: true })
  assert.equal(meta.counters, false)
  assert.deepEqual(calls.bump, [])
  assert.match(text, /\[broker-paper 影子单\]/)
  assert.match(text, /长桥模拟账户/)
})

s.test('a definitive rejection gives the slot and ticket back', async () => {
  const { calls, base } = make()
  base.placeLive = async () => {
    const error = new Error('broker said no')
    error.definitive = true
    throw error
  }
  const run = createExecLive(base)
  const meta = { pipeline: 'PL1', venue: 'live' }
  await assert.rejects(
    () => run({ creds: {}, order: order(), remark: 'r', meta, ticketId: 'T3', pending: { pipeline: 'PL1' }, mode: 'live', brokerVenue: false, shadowBroker: false }),
    /broker said no/,
  )
  assert.deepEqual(calls.unbump, [[41240, 'HKD']])
  assert.deepEqual(calls.pipelineUnbump, [['PL1', 41240, 'HKD']])
  assert.deepEqual(calls.released, ['T3'])
  assert.deepEqual(calls.unburned, ['T3'])
  assert.equal(calls.audits.at(0).event, 'ticket.released')
})

s.test('an unknown timeout keeps the ticket burnt and marks it unconfirmed', async () => {
  const { calls, base } = make()
  base.placeLive = async () => {
    const error = new Error('socket reset')
    error.unknown = true
    throw error
  }
  const run = createExecLive(base)
  const meta = { pipeline: null, venue: 'live' }
  await assert.rejects(
    () => run({ creds: {}, order: order(), remark: 'r', meta, ticketId: 'T4', pending: {}, mode: 'live', brokerVenue: false, shadowBroker: false }),
    /\[BROKER_UNCONFIRMED\] socket reset/,
  )
  assert.deepEqual(calls.released, [])
  assert.deepEqual(calls.unconfirmed, ['T4'])
  assert.equal(calls.audits.at(0).event, 'ticket.unconfirmed')
  assert.deepEqual(calls.unbump, [])
})

s.test('a terminal partial fill adjusts the daily notional down to what filled', async () => {
  const { calls, base, result } = make()
  result.filled = 40
  result.avgPrice = 410
  const run = createExecLive(base)
  const meta = { pipeline: 'PL1', venue: 'live' }
  await run({ creds: {}, order: order(), remark: 'r', meta, ticketId: 'T5', pending: { pipeline: 'PL1' }, mode: 'live', brokerVenue: false, shadowBroker: false })
  assert.deepEqual(calls.unbump, [[41240, 'HKD']])
  assert.deepEqual(calls.bump, [[41240, 'HKD'], [16400, 'HKD']])
  const audit = calls.audits.find((row) => row.event === 'daily.adjusted')
  assert.equal(audit.planned, 41240)
  assert.equal(audit.filled, 16400)
  assert.equal(audit.filledQuantity, 40)
})

s.test('a persist failure does not hide that the broker accepted the order', async () => {
  const { calls, base } = make()
  base.persistState = () => false
  const run = createExecLive(base)
  const text = await run({ creds: {}, order: order(), remark: 'r', meta: { pipeline: null, venue: 'live' }, ticketId: 'T6', pending: {}, mode: 'live', brokerVenue: false, shadowBroker: false })
  assert.ok(calls.audits.some((row) => row.event === 'state.persist_failed'))
  assert.match(text, /写盘失败/)
  assert.match(text, /订单已被券商接受/)
})

await s.run()

import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { pendingCommitments, pendingTicketsForPipeline } from '../../lib/pending-commitments.js'

const s = suite('pending-commitments')

const NOW = 1_764_000_000_000
const currencyOf = (symbol) => (String(symbol).endsWith('.US') ? 'USD' : 'HKD')
const poolIds = ['short', 'long']

function ticket(over = {}) {
  return {
    id: 'T000001',
    status: 'approved',
    role: 'short',
    expiresAt: NOW + 60_000,
    fields: { symbol: '700.HK', notional: 1000 },
    ...over,
  }
}

s.test('approved tickets reserve their pool and currency', () => {
  const out = pendingCommitments([ticket(), ticket({ id: 'T2', fields: { symbol: 'AAPL.US', notional: 200 } })], {
    poolIds,
    currencyOf,
    now: NOW,
  })
  assert.equal(out.short.HKD, 1000)
  assert.equal(out.short.USD, 200)
})

s.test('unapproved and expired tickets do not reserve', () => {
  const out = pendingCommitments(
    [ticket({ id: 'p', status: 'proposed' }), ticket({ id: 'e', expiresAt: NOW - 1 }), ticket({ id: 'u', status: 'used' })],
    { poolIds, currencyOf, now: NOW },
  )
  assert.deepEqual(out, {})
})

s.test('shadow books are excluded because they can never reach the broker', () => {
  const out = pendingCommitments([ticket({ book: 'paper' }), ticket({ id: 'b', book: 'broker-paper' })], {
    poolIds,
    currencyOf,
    now: NOW,
  })
  assert.deepEqual(out, {})
})

s.test('the ticket being executed can be excluded', () => {
  const out = pendingCommitments([ticket(), ticket({ id: 'T2' })], {
    excludeTicketId: 'T000001',
    poolIds,
    currencyOf,
    now: NOW,
  })
  assert.equal(out.short.HKD, 1000)
  assert.deepEqual(Object.keys(out), ['short'])
})

s.test('unknown roles land in unassigned; junk notional is ignored', () => {
  const out = pendingCommitments(
    [
      ticket({ role: 'allocator' }),
      ticket({ id: 'j1', fields: { symbol: '700.HK', notional: 'abc' } }),
      ticket({ id: 'j2', fields: {} }),
    ],
    { poolIds, currencyOf, now: NOW },
  )
  assert.equal(out.unassigned.HKD, 1000)
  assert.equal(Object.keys(out.unassigned).length, 1)
})

s.test('missing tickets or options are safe', () => {
  assert.deepEqual(pendingCommitments(null, { poolIds, currencyOf, now: NOW }), {})
  assert.deepEqual(pendingCommitments([], {}), {})
})

s.test('pendingTicketsForPipeline keeps only approved, unexpired tickets of that pipeline', () => {
  const tickets = [
    ticket({ pipeline: 'PL1' }),
    ticket({ id: 'p2', pipeline: 'PL1', status: 'proposed' }),
    ticket({ id: 'p3', pipeline: 'PL2' }),
    ticket({ id: 'p4', pipeline: 'PL1', expiresAt: NOW - 1 }),
    ticket({ id: 'p5', pipeline: 'PL1', book: 'paper' }),
  ]
  const got = pendingTicketsForPipeline(tickets, 'PL1', { now: NOW })
  assert.deepEqual(got.map((row) => row.id), ['T000001'])
})

s.test('pendingTicketsForPipeline honours the exclusion and tolerates junk', () => {
  assert.deepEqual(
    pendingTicketsForPipeline([ticket({ pipeline: 'PL1' })], 'PL1', { excludeTicketId: 'T000001', now: NOW }),
    [],
  )
  assert.deepEqual(pendingTicketsForPipeline(null, 'PL1', { now: NOW }), [])
})

await s.run()

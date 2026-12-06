import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { crewRow, crewsView, ticketRow, ticketsView } from '../../lib/panel-rows.js'

const s = suite('panelRows')

const ticket = {
  id: 'T000001',
  role: 'long',
  fields: { symbol: '700.HK', side: 'buy', quantity: 100 },
  status: 'approved',
  expiresAt: '2026-11-29T12:00:00.000Z',
  book: null,
  evidence: { effective: 0.82 },
}

s.test('ticketRow keeps the panel fields and drops internals', () => {
  const row = ticketRow(ticket, { mode: 'paper' })
  assert.deepEqual(row, {
    id: 'T000001',
    role: 'long',
    symbol: '700.HK',
    side: 'buy',
    quantity: 100,
    status: 'approved',
    expiresAt: '2026-11-29T12:00:00.000Z',
    book: null,
    proposalMode: 'paper',
    executionMode: 'paper',
    shadow: false,
    confidence: 0.82,
    confirmCode: null,
  })
})

s.test('confirmation is issued only for approved tickets signed in live and routed to live', () => {
  const live = { ...ticket, mode: 'live' }
  const options = { mode: 'live', confirmCodeFor: () => 'SECRET' }
  assert.equal(ticketRow(live, options).confirmCode, 'SECRET')
  assert.equal(ticketRow(live, { mode: 'live' }).confirmCode, null)
  const denied = { ...options, confirmCodeFor: () => assert.fail('must not call confirmCodeFor') }
  for (const row of [ticket, { ...live, mode: 'broker-paper' }, { ...live, status: 'proposed' },
    { ...live, book: 'paper' }, { ...live, book: 'broker-paper' }]) {
    assert.equal(ticketRow(row, denied).confirmCode, null)
  }
  assert.equal(ticketRow({ ...live, book: 'broker-paper' }, denied).executionMode, 'broker-paper')
  assert.deepEqual(ticketsView([ticket, { ...ticket, mode: 'broker-paper' }, live], options).map(row => row.proposalMode), ['live'])
})

s.test('paper book markers and missing confidence survive', () => {
  assert.equal(ticketRow({ ...ticket, mode: 'live', book: 'paper', evidence: null }, { mode: 'live' }).shadow, true)
  assert.equal(ticketRow({ ...ticket, book: 'paper', evidence: null }, { mode: 'paper' }).confidence, null)
  assert.deepEqual(ticketsView(null, { mode: 'paper' }), [])
})

s.test('crewsView resolves pipeline names and flags orphans', () => {
  const pipelines = { items: [{ id: 'PL000001', name: '港股半导体' }] }
  const rows = crewsView(
    [{ id: 'CR000001', name: 'A', pipeline: 'PL000001', roles: ['long'] }, { id: 'CR000002', name: 'B', pipeline: 'PL999999' }],
    { pipelines, pipelineStats: (id) => (id === 'PL000001' ? { fills: 3 } : null) },
  )
  assert.equal(rows[0].pipelineName, '港股半导体')
  assert.equal(rows[0].pipelineMissing, false)
  assert.equal(rows[0].enabled, true)
  assert.deepEqual(rows[0].stats, { fills: 3 })
  assert.equal(rows[1].pipelineMissing, true)
  assert.equal(rows[1].pipelineName, null)
  assert.equal(rows[1].enabled, true)
  assert.deepEqual(rows[1].roles, [])
})

s.test('crewRow copies timestamps and false enabled as-is', () => {
  const row = crewRow({ id: 'CR1', name: 'x', pipeline: 'PL1', enabled: false, createdAt: 'a', updatedAt: 'b' }, { pipeline: { name: 'p' } })
  assert.equal(row.enabled, false)
  assert.equal(row.createdAt, 'a')
  assert.equal(row.updatedAt, 'b')
})

await s.run()

import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createProposalTicket } from '../../lib/proposal-ticket.js'

const s = suite('proposal-ticket')

function make(overrides = {}) {
  const calls = { create: [], remember: [], audit: [] }
  const base = {
    createTicket: (input) => {
      calls.create.push(input)
      return { id: 'T1', evidence: { evidenceIds: input.evidenceIds } }
    },
    rememberOrder: (row) => calls.remember.push(row),
    audit: (file, row) => calls.audit.push(row),
    auditFile: 'audit.jsonl',
    settings: { proposalTtlMs: 600000 },
    role: 'long',
    pipeline: { id: 'PL1' },
    order: { symbol: '700.HK', side: 'Buy', quantity: 100, notional: 41240, currency: 'HKD', fingerprint: 'fp1' },
    thesis: 'thesis',
    snapshot: { lastDone: 412.4 },
    confidence: { claimed: 0.8, effective: 0.75, cap: 0.9, clamped: true },
    evidenceIds: ['E1', 'E2'],
    book: 'paper',
    evidenceSnapshot: { at: 1 },
    mode: 'paper',
    sizing: { ok: true, p: 0.6, b: 2, edge: 1.2, raw: 0.1, recommendedFraction: 0.02, suggestedNotional: 1000, orderNotional: 41240, verdict: 'ok' },
    plan: { source: 'market' },
    crewCheck: { crew: { id: 'CR1' } },
    ...overrides,
  }
  return { calls, base }
}

s.test('signs the mode, book and ttl into the ticket and reserves the fingerprint', () => {
  const { calls, base } = make()
  const got = createProposalTicket(base)
  assert.equal(got.ticket.id, 'T1')
  const input = calls.create[0]
  assert.equal(input.mode, 'paper')
  assert.equal(input.book, 'paper')
  assert.equal(input.ttlMs, 600000)
  assert.deepEqual(input.evidenceIds, ['E1', 'E2'])
  assert.equal(input.confidence.effective, 0.75)
  assert.deepEqual(calls.remember, [{ fingerprint: 'fp1', ticketId: 'T1' }])
})

s.test('audits the sizing numbers and the crew id', () => {
  const { calls, base } = make()
  createProposalTicket(base)
  const row = calls.audit[0]
  assert.equal(row.event, 'ticket.proposed')
  assert.equal(row.confidence, 0.75)
  assert.equal(row.book, 'paper')
  assert.equal(row.crew, 'CR1')
  assert.deepEqual(row.sizing, {
    p: 0.6,
    rewardRisk: 2,
    edge: 1.2,
    kelly: 0.1,
    recommendedFraction: 0.02,
    suggestedNotional: 1000,
    orderNotional: 41240,
    verdict: 'ok',
    source: 'market',
  })
})

s.test('a failed sizing check is recorded as null, not as a fake zero', () => {
  const { calls, base } = make({ sizing: null, plan: null, crewCheck: null, evidenceIds: null })
  createProposalTicket(base)
  assert.equal(calls.audit[0].sizing, null)
  assert.equal(calls.audit[0].crew, null)
  assert.equal(calls.audit[0].book, 'paper')
  assert.deepEqual(calls.create[0].evidenceIds, [])
})

await s.run()

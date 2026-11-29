import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createExecBurn } from '../../lib/exec-burn.js'

const order = { symbol: '700.HK', side: 'Buy', quantity: 100 }
const ok = (over = {}) => ({
  consumeTicket: () => ({ ok: true, ticket: { fields: order } }),
  burnJournal: { burn: () => {} },
  persistState: () => true,
  tierOf: () => 'filing',
  ...over,
})

const s = suite('exec-burn')
s.test('createExecBurn needs its collaborators', () => {
  assert.throws(() => createExecBurn({}), /consumeTicket/)
})

s.test('consume failure refuses with the ticket code and never journals a burn', () => {
  const calls = []
  const { burnTicket } = createExecBurn(
    ok({
      consumeTicket: () => {
        calls.push('consume')
        return { ok: false, code: 'ALREADY_USED', message: '票据用过了。' }
      },
      burnJournal: { burn: () => calls.push('burn') },
    }),
  )
  assert.throws(() => burnTicket('T1'), /\[ALREADY_USED\]/)
  assert.deepEqual(calls, ['consume'])
})

s.test('the burn order is consume → journal → persist → return fields', () => {
  const calls = []
  const { burnTicket } = createExecBurn(
    ok({
      consumeTicket: (id) => {
        calls.push(['consume', id])
        return { ok: true, ticket: { fields: order } }
      },
      burnJournal: { burn: (id) => calls.push(['burn', id]) },
      persistState: () => {
        calls.push('persist')
        return true
      },
    }),
  )
  assert.equal(burnTicket('T9'), order)
  assert.deepEqual(calls, [['consume', 'T9'], ['burn', 'T9'], 'persist'])
})

s.test('a failed persist still burned the journal and refuses with PERSIST_FAILED', () => {
  const calls = []
  const { burnTicket } = createExecBurn(
    ok({
      burnJournal: { burn: () => calls.push('burn') },
      persistState: () => false,
    }),
  )
  assert.throws(() => burnTicket('T1'), /\[PERSIST_FAILED\].*重启后票据复活/)
  assert.deepEqual(calls, ['burn'])
})

s.test('meta records the book and venue per execution path', () => {
  const { executionMeta } = createExecBurn(ok())
  const pending = {
    role: 'long',
    pipeline: 'PL000001',
    ticket: 'T1',
    evidence: { evidenceIds: ['E1'], effective: 0.8, snapshot: [{ id: 'E1' }] },
    thesis: 'x'.repeat(200),
  }
  const paper = executionMeta({ ticketId: 'T1', pending, shadow: false, brokerVenue: false })
  assert.equal(paper.book, 'paper')
  assert.equal(paper.venue, 'live')
  assert.equal(paper.reason.length, 160)
  const shadow = executionMeta({ ticketId: 'T1', pending, shadow: true, brokerVenue: false })
  assert.equal(shadow.book, 'shadow')
  assert.equal(shadow.evidenceTier, 'filing')
  const broker = executionMeta({ ticketId: 'T1', pending, shadow: false, brokerVenue: true })
  assert.equal(broker.book, 'broker-paper')
  assert.equal(broker.venue, 'broker-paper')
})

s.test('meta degrades to nulls and empty lists without evidence', () => {
  const { executionMeta } = createExecBurn(ok({ tierOf: (ids) => (ids ? 'filing' : 'none') }))
  const meta = executionMeta({ ticketId: 'T2', pending: { role: 'short' }, shadow: false, brokerVenue: false })
  assert.equal(meta.pipeline, null)
  assert.deepEqual(meta.evidenceIds, [])
  assert.equal(meta.evidenceTier, 'none')
  assert.equal(meta.reason, null)
  assert.equal(meta.claimedConfidence, null)
  assert.deepEqual(meta.evidenceSnapshot, [])
})

await s.run()

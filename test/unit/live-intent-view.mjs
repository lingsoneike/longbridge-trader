// White-box tests for lib/live-intent-view.js: journal lookups and orphan rows.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { isOurLiveOrder, liveIntentFor, orphanLiveIntents } from '../../lib/live-intent-view.js'

const s = suite('live-intent-view')

const rows = [
  { ticketId: 'T1', orderId: '1001', state: 'accepted', pipeline: 'PL1' },
  { ticketId: 'T2', orderId: '', state: 'submitting' },
  { ticketId: 'T3', orderId: '1003', state: 'rejected' },
  { state: 'accepted' },
]

s.test('isOurLiveOrder: matches by orderId, trims input, ignores empty ids', () => {
  assert.equal(isOurLiveOrder(rows, '1001'), true)
  assert.equal(isOurLiveOrder(rows, ' 1001 '), true)
  assert.equal(isOurLiveOrder(rows, '9999'), false)
  assert.equal(isOurLiveOrder(rows, ''), false)
  assert.equal(isOurLiveOrder(rows, null), false)
  assert.equal(isOurLiveOrder([], '1001'), false)
  assert.equal(isOurLiveOrder(null, '1001'), false)
})

s.test('liveIntentFor: returns the row or null, never a stale ticketId match', () => {
  assert.equal(liveIntentFor(rows, '1001')?.ticketId, 'T1')
  assert.equal(liveIntentFor(rows, 'T1'), null, 'query keys are orderId only')
  assert.equal(liveIntentFor(rows, '1003')?.state, 'rejected')
  assert.equal(liveIntentFor(rows, 'nope'), null)
  assert.equal(liveIntentFor(undefined, '1001'), null)
})

s.test('orphanLiveIntents: only rows with a ticketId whose ticket is gone', () => {
  const orphans = orphanLiveIntents(rows, ['T3'])
  assert.deepEqual(orphans.map((row) => row.ticketId), ['T1', 'T2'])
})

s.test('orphanLiveIntents: accepts a Set, skips rejected rows and rows without tickets', () => {
  assert.deepEqual(orphanLiveIntents(rows, new Set(['T1'])).map((row) => row.ticketId), ['T2'])
  assert.deepEqual(orphanLiveIntents(rows, []).map((row) => row.ticketId), ['T1', 'T2'])
  assert.deepEqual(orphanLiveIntents(null, []), [])
  assert.deepEqual(orphanLiveIntents([{ ticketId: 'T9', state: 'rejected' }], []), [])
})

await s.run()

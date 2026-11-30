// White-box checks for lib/live-journal.js — durable live-order intents.
//
// The journal exists because a broker submit can time out *after* the exchange
// accepted the order: the row has to be on disk before the call, and it must
// keep surviving reads while it has no orderId. These checks pin the enum
// mapping (including "not a status" inputs), intent normalisation defaults,
// merge-by-id semantics, and the prune rules (rejected / 30 days / 500 rows).
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  MAX_LIVE_INTENTS,
  findLiveIntent,
  isPendingOrderStatus,
  newLiveIntent,
  orderStatusName,
  pruneLiveIntents,
  upsertLiveIntent,
} from '../../lib/live-journal.js'

const s = suite('live-journal')

const DAY = 86_400_000
const NOW = Date.UTC(2026, 10, 20, 8, 0, 0)
const iso = (ms) => new Date(ms).toISOString()

s.test('MAX_LIVE_INTENTS is the documented 500-row cap', () => {
  assert.equal(MAX_LIVE_INTENTS, 500)
})

s.test('orderStatusName maps numbers, numeric strings, string enums, and leaves garbage alone', () => {
  const status = { Unknown: 0, Filled: 5, WaitToNew: 6, New: 7, PartialFilled: 11, Rejected: 14, Canceled: 15 }
  assert.equal(orderStatusName(status, 7), 'New')
  assert.equal(orderStatusName(status, '7'), 'New')
  assert.equal(orderStatusName(status, 0), 'Unknown')
  assert.equal(orderStatusName(status, 99), '99')
  assert.equal(orderStatusName(status, 'Filled'), 'Filled')
  assert.equal(orderStatusName({ New: '7' }, 7), 'New')
  // No status at all is empty, not the string "null"/"undefined".
  assert.equal(orderStatusName(status, null), '')
  assert.equal(orderStatusName(status, undefined), '')
  assert.equal(orderStatusName(status, ''), '')
  // A missing enum object degrades to the raw value.
  assert.equal(orderStatusName(null, 7), '7')
  assert.equal(orderStatusName(undefined, 'New'), 'New')
  assert.equal(orderStatusName(undefined, null), '')
})

s.test('pending statuses are exactly the vendor values that mean "keep looking"', () => {
  const pending = [6, 7, 8, 9, 11, 12, 13, 18] // WaitToNew … DelayedNotReported
  for (const value of pending) assert.equal(isPendingOrderStatus(value), true, `status ${value} should be pending`)
  for (const value of pending) assert.equal(isPendingOrderStatus(String(value)), true, `"${value}" should be pending`)
  // Terminal reports must stop the reconcile loop.
  for (const value of [0, 5, 10, 14, 15, 16, 17, 19, 20]) assert.equal(isPendingOrderStatus(value), false, `status ${value}`)
  assert.equal(isPendingOrderStatus(null), false)
  assert.equal(isPendingOrderStatus(undefined), false)
  assert.equal(isPendingOrderStatus(''), false)
  assert.equal(isPendingOrderStatus('not-a-number'), false)
})

s.test('newLiveIntent defaults a blank submit to a safe "submitting" intent', () => {
  const intent = newLiveIntent({}, NOW)
  assert.deepEqual(intent, {
    clientRequestId: '',
    ticketId: null,
    orderId: null,
    symbol: null,
    side: null,
    quantity: 0,
    currency: null,
    notional: 0,
    pipeline: null,
    venue: 'live',
    state: 'submitting',
    at: iso(NOW),
    updatedAt: iso(NOW),
  })
  assert.equal(intent.at, intent.updatedAt)
})

s.test('newLiveIntent normalises symbol, side, ids, numbers and enum values', () => {
  const intent = newLiveIntent(
    {
      clientRequestId: '  c-1  ',
      ticketId: 42,
      orderId: 7,
      symbol: 'aapl.us',
      side: 'Sell',
      quantity: '100',
      currency: 'USD',
      notional: '50.5',
      pipeline: 'PL000001',
      venue: 'broker-paper',
      state: 'accepted',
    },
    NOW,
  )
  assert.equal(intent.clientRequestId, 'c-1')
  assert.equal(intent.ticketId, '42')
  assert.equal(intent.orderId, '7')
  assert.equal(intent.symbol, 'AAPL.US')
  assert.equal(intent.side, 'Sell')
  assert.equal(intent.quantity, 100)
  assert.equal(intent.currency, 'USD')
  assert.equal(intent.notional, 50.5)
  assert.equal(intent.pipeline, 'PL000001')
  assert.equal(intent.venue, 'broker-paper')
  assert.equal(intent.state, 'accepted')
  assert.equal(intent.at, iso(NOW))
})

s.test('newLiveIntent rejects invalid side/state/venue instead of trusting input', () => {
  const invalid = newLiveIntent({ side: 'sell', quantity: 'abc', notional: 'abc', state: 'Filled', venue: 'paper' }, NOW)
  assert.equal(invalid.side, null) // only the exact 'Buy'/'Sell' strings count
  assert.equal(invalid.quantity, 0)
  assert.equal(invalid.notional, 0)
  assert.equal(invalid.state, 'submitting')
  assert.equal(invalid.venue, 'live') // unknown venue falls back to live, not broker-paper
  assert.equal(newLiveIntent({ side: 'Buy' }, NOW).side, 'Buy')
  // All four journal states are accepted, and empty ids stay null.
  for (const state of ['submitting', 'accepted', 'unknown', 'rejected']) {
    assert.equal(newLiveIntent({ state }, NOW).state, state)
  }
  const emptyIds = newLiveIntent({ ticketId: '', orderId: '', symbol: '', pipeline: '' }, NOW)
  assert.equal(emptyIds.ticketId, null)
  assert.equal(emptyIds.orderId, null)
  assert.equal(emptyIds.symbol, null)
  assert.equal(emptyIds.pipeline, null)
})

s.test('upsertLiveIntent inserts, stamps updatedAt, and does not mutate the input list', () => {
  const rows = [newLiveIntent({ clientRequestId: 'c-1' }, NOW)]
  const next = upsertLiveIntent(rows, newLiveIntent({ clientRequestId: 'c-2', ticketId: 'T2' }, NOW), NOW + 1_000)
  assert.equal(next.length, 2)
  assert.equal(rows.length, 1) // the caller's array is copied
  assert.equal(next[1].clientRequestId, 'c-2')
  assert.equal(next[1].updatedAt, iso(NOW + 1_000))
  // A non-array (or missing) rows value starts a fresh list.
  assert.equal(upsertLiveIntent(null, { clientRequestId: 'x' }, NOW).length, 1)
  assert.equal(upsertLiveIntent({}, { clientRequestId: 'x' }, NOW).length, 1)
})

s.test('upsertLiveIntent merges by clientRequestId and by orderId', () => {
  const existing = newLiveIntent({ clientRequestId: 'c-1', ticketId: 'T1', pipeline: 'PL000001', state: 'submitting' }, NOW)
  const byCid = upsertLiveIntent([existing], { clientRequestId: 'c-1', orderId: '123456', state: 'accepted' }, NOW + 5)
  assert.equal(byCid.length, 1)
  assert.equal(byCid[0].orderId, '123456')
  assert.equal(byCid[0].state, 'accepted')
  assert.equal(byCid[0].ticketId, 'T1') // untouched fields survive the merge
  assert.equal(byCid[0].pipeline, 'PL000001')
  assert.equal(byCid[0].at, iso(NOW)) // original creation time is kept
  assert.equal(byCid[0].updatedAt, iso(NOW + 5))

  // Production patches an existing row by orderId without repeating the cid
  // (index.js markLiveIntent): the old cid must survive.
  const byOid = upsertLiveIntent(
    [{ clientRequestId: 'c-9', orderId: 'o-1', at: iso(NOW - DAY) }],
    { orderId: 'o-1', state: 'unknown' },
    NOW,
  )
  assert.equal(byOid.length, 1)
  assert.equal(byOid[0].state, 'unknown')
  assert.equal(byOid[0].clientRequestId, 'c-9')
  assert.equal(byOid[0].at, iso(NOW - DAY)) // stale at survives a by-orderId merge

  // The patch is spread over the row, so a non-empty cid in the patch wins.
  // Callers pairing by orderId must pass the row's own cid (syncLiveIntents does).
  const renamed = upsertLiveIntent(
    [{ clientRequestId: 'c-9', orderId: 'o-1' }],
    { clientRequestId: 'different', orderId: 'o-1' },
    NOW,
  )
  assert.equal(renamed[0].clientRequestId, 'different')
})

s.test('upsertLiveIntent fills a missing creation time from the update', () => {
  // Existing row has no `at`: the incoming intent's at (then the update time) is used.
  const rows = [{ clientRequestId: 'c-1' }]
  const merged = upsertLiveIntent(rows, { clientRequestId: 'c-1', at: iso(NOW - DAY) }, NOW)
  assert.equal(merged[0].at, iso(NOW - DAY))

  const noTimes = upsertLiveIntent([{ clientRequestId: 'c-2' }], { clientRequestId: 'c-2' }, NOW)
  assert.equal(noTimes[0].at, iso(NOW)) // updatedAt is the last resort
})

s.test('upsertLiveIntent ignores an intent with no ids and appends it', () => {
  const rows = [newLiveIntent({ clientRequestId: 'c-1' }, NOW)]
  const next = upsertLiveIntent(rows, { state: 'accepted' }, NOW)
  assert.equal(next.length, 2)
  assert.equal(next[1].state, 'accepted')
  assert.equal(next[1].updatedAt, iso(NOW))
})

s.test('upsertLiveIntent keeps only the newest MAX_LIVE_INTENTS rows', () => {
  const now = NOW
  const rows = Array.from({ length: MAX_LIVE_INTENTS }, (_, i) => newLiveIntent({ clientRequestId: `r${i}` }, now))
  const next = upsertLiveIntent(rows, newLiveIntent({ clientRequestId: 'newest' }, now), now + 1)
  assert.equal(next.length, MAX_LIVE_INTENTS)
  assert.equal(next[0].clientRequestId, 'r1') // r0 fell off the front
  assert.equal(next[next.length - 1].clientRequestId, 'newest')
})

s.test('findLiveIntent matches by any of the three ids and returns null otherwise', () => {
  const rows = [
    newLiveIntent({ clientRequestId: 'c-1', ticketId: 'T1' }, NOW),
    newLiveIntent({ clientRequestId: 'c-2', orderId: 'o-2' }, NOW),
  ]
  assert.equal(findLiveIntent(rows, { clientRequestId: 'c-1' }).clientRequestId, 'c-1')
  assert.equal(findLiveIntent(rows, { orderId: 'o-2' }).clientRequestId, 'c-2')
  assert.equal(findLiveIntent(rows, { ticketId: 'T1' }).clientRequestId, 'c-1')
  assert.equal(findLiveIntent(rows, { clientRequestId: 7 }), null)
  assert.equal(findLiveIntent(rows, {}), null) // no id in the query matches nothing
  assert.equal(findLiveIntent(rows, { clientRequestId: 'missing' }), null)
  assert.equal(findLiveIntent(null, { clientRequestId: 'c-1' }), null)
  assert.equal(findLiveIntent({ 0: rows[0] }, { clientRequestId: 'c-1' }), null) // non-array input
})

s.test('findLiveIntent returns the first row in list order when several match', () => {
  const rows = [
    newLiveIntent({ clientRequestId: 'c-ticket', ticketId: 'T-match' }, NOW),
    newLiveIntent({ clientRequestId: 'c-match', ticketId: 'T-other' }, NOW),
  ]
  const found = findLiveIntent(rows, { clientRequestId: 'c-match', ticketId: 'T-match' })
  assert.equal(found.clientRequestId, 'c-ticket')
})

s.test('pruneLiveIntents rejects non-arrays and non-object rows', () => {
  assert.deepEqual(pruneLiveIntents(null, NOW), [])
  assert.deepEqual(pruneLiveIntents(undefined, NOW), [])
  assert.deepEqual(pruneLiveIntents({ length: 1, 0: {} }, NOW), [])
  const rows = [null, undefined, 'string', 5, newLiveIntent({ clientRequestId: 'keep' }, NOW)]
  assert.deepEqual(pruneLiveIntents(rows, NOW).map((row) => row.clientRequestId), ['keep'])
})

s.test('pruneLiveIntents drops rejected rows but never an unresolved intent', () => {
  const rows = [
    newLiveIntent({ clientRequestId: 'keep-unknown', state: 'unknown' }, NOW),
    newLiveIntent({ clientRequestId: 'rejected', state: 'rejected' }, NOW),
    // Age never erases a live/unknown intent: it is the only local trace of an
    // order that may exist at the broker.
    newLiveIntent({ clientRequestId: 'stale', state: 'unknown' }, NOW - 31 * DAY),
    { clientRequestId: 'boundary', state: 'unknown', updatedAt: iso(NOW - 30 * DAY) },
    { clientRequestId: 'just-past', state: 'unknown', updatedAt: iso(NOW - 30 * DAY - 1) },
  ]
  assert.deepEqual(
    pruneLiveIntents(rows, NOW).map((row) => row.clientRequestId),
    ['keep-unknown', 'stale', 'boundary', 'just-past'],
  )
})

s.test('pruneLiveIntents falls back to at when updatedAt is missing', () => {
  const rows = [
    { clientRequestId: 'fresh', state: 'filled', at: iso(NOW - DAY) },
    { clientRequestId: 'stale', state: 'filled', at: iso(NOW - 40 * DAY) },
  ]
  assert.deepEqual(pruneLiveIntents(rows, NOW).map((row) => row.clientRequestId), ['fresh'])
})

s.test('pruneLiveIntents keeps rows whose timestamp cannot be parsed', () => {
  // A torn/legacy row with no timestamp is kept rather than silently deleted:
  // losing an unknown intent is the failure mode this journal exists to avoid.
  const rows = [
    { clientRequestId: 'no-time' },
    { clientRequestId: 'bad-time', updatedAt: 'not-a-date' },
    { clientRequestId: 'bad-at', at: 'also-not-a-date' },
  ]
  assert.equal(pruneLiveIntents(rows, NOW).length, 3)
  // A broken updatedAt used to shadow a valid stale `at`, so such a row was
  // kept forever; prune now falls back to the next usable timestamp.
  const shadowed = [{ clientRequestId: 'shadow', state: 'filled', updatedAt: 'bad', at: iso(NOW - 400 * DAY) }]
  assert.equal(pruneLiveIntents(shadowed, NOW).length, 0)
})

s.test('the cap evicts settled rows, never unresolved ones', () => {
  const live = Array.from({ length: MAX_LIVE_INTENTS + 1 }, (_, i) => ({
    clientRequestId: `live${i}`,
    state: 'unknown',
    updatedAt: iso(NOW),
  }))
  // Non-terminal intents are all kept even beyond the cap.
  assert.equal(pruneLiveIntents(live, NOW).length, MAX_LIVE_INTENTS + 1)

  const settled = Array.from({ length: MAX_LIVE_INTENTS + 1 }, (_, i) => ({
    clientRequestId: `done${i}`,
    state: 'filled',
    updatedAt: iso(NOW),
  }))
  const pruned = pruneLiveIntents(settled, NOW)
  assert.equal(pruned.length, MAX_LIVE_INTENTS)
  assert.equal(pruned[0].clientRequestId, 'done1')
  assert.equal(pruned[pruned.length - 1].clientRequestId, `done${MAX_LIVE_INTENTS}`)
  assert.equal(settled.length, MAX_LIVE_INTENTS + 1)
})

await s.run()

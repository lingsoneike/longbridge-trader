// White-box checks for lib/reconcile.js — the live-intent reconciler.
//
// The module is pure: it takes persisted intents, broker order rows and an
// injected clock, and returns patches/unresolved/counters. These checks cover
// the exported constants, the status mapper, the remark join key, the
// orderId join, the marker join, the "no change, no patch" rule that keeps the
// 15s poll from rewriting state.json, the too-early / not-reported split, the
// stale drop path, the normalised broker-orders.js row shape, dirty inputs, and
// the panel one-liner.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  RECONCILE_GRACE_MS,
  RECONCILE_STALE_MS,
  describeReconcile,
  intentStateFor,
  reconcileGateRefusal,
  reconcileLiveIntents,
  intentTimeOf,
  remarkMarker,
} from '../../lib/reconcile.js'
import { newLiveIntent } from '../../lib/live-journal.js'

const s = suite('reconcile')
const NOW = 1795161600000
const MINUTE = 60_000
const DAY = 24 * 60 * 60_000

const EMPTY_RESULT = {
  patches: [],
  unresolved: [],
  matched: 0,
  settled: 0,
  unknown: 0,
  stale: 0,
  examined: 0,
  at: NOW,
}

s.test('the exported grace and retention windows are five minutes and three days', () => {
  assert.equal(RECONCILE_GRACE_MS, 5 * 60_000)
  assert.equal(RECONCILE_GRACE_MS, 300_000)
  assert.equal(RECONCILE_STALE_MS, 3 * 24 * 60 * 60_000)
  assert.equal(RECONCILE_STALE_MS, 259_200_000)
})

s.test('intentStateFor maps filled and terminally settled broker statuses', () => {
  assert.equal(intentStateFor({ status: 'Filled' }), 'filled')
  for (const status of ['Canceled', 'Rejected', 'Expired']) {
    assert.equal(intentStateFor({ status }), 'settled', status)
  }
  // The status enum is injected so the mapper stays pure.
  assert.equal(intentStateFor({ status: 5 }, (value) => (value === 5 ? 'Filled' : 'Unknown')), 'filled')
  assert.equal(intentStateFor({ status: 7 }, (value) => (value === 7 ? 'Canceled' : 'Unknown')), 'settled')
})

s.test('intentStateFor maps partial fills and every open status to accepted', () => {
  for (const status of ['PartialFilled', 'PartiallyFilled']) {
    assert.equal(intentStateFor({ status }), 'partial', status)
  }
  for (const status of [
    'WaitToNew',
    'PendingSubmit',
    'Submitted',
    'New',
    'PendingCancel',
    'WaitToCancel',
    'PendingReplace',
    'WaitToReplace',
    'DelayedNotReported',
  ]) {
    assert.equal(intentStateFor({ status }), 'accepted', status)
  }
})

s.test('intentStateFor says unknown for unmapped, numeric and missing statuses', () => {
  assert.equal(intentStateFor({ status: 'Mystery' }), 'unknown')
  // No custom mapper: numbers are stringified by the default, neither matched.
  assert.equal(intentStateFor({ status: 42 }), 'unknown')
  assert.equal(intentStateFor({}), 'unknown')
  assert.equal(intentStateFor({ status: null }), 'unknown')
  assert.equal(intentStateFor(null), 'unknown')
  assert.equal(intentStateFor(), 'unknown')
  // A hostile mapper that throws would be the caller's bug; a returning one is used.
  assert.equal(intentStateFor({ status: 3 }, () => 'PartialFilled'), 'partial')
})

s.test('remarkMarker derives the durable join key from a ticket id', () => {
  assert.equal(remarkMarker({ ticketId: 'T1' }), 'lbt:T1')
  assert.equal(remarkMarker({ ticketId: '  T1  ' }), 'lbt:T1')
  assert.equal(remarkMarker({ ticketId: 'abc-def_1' }), 'lbt:abc-def_1')
  assert.equal(remarkMarker({}), null)
  assert.equal(remarkMarker({ ticketId: '' }), null)
  assert.equal(remarkMarker({ ticketId: 0 }), null)
  assert.equal(remarkMarker(null), null)
  assert.equal(remarkMarker(undefined), null)
})

s.test('reconcileLiveIntents joins by orderId and records the broker fill', () => {
  const result = reconcileLiveIntents({
    intents: [
      { clientRequestId: 'c4', orderId: 'O4', state: 'accepted', filledQuantity: 0, at: NOW - 1_000 },
    ],
    orders: [{ orderId: 'O4', status: 'PartialFilled', executedQuantity: 50, executedPrice: 10.5 }],
    now: NOW,
  })
  assert.deepEqual(result, {
    patches: [
      {
        clientRequestId: 'c4',
        orderId: 'O4',
        state: 'partial',
        status: 'PartialFilled',
        filledQuantity: 50,
        lastPrice: 10.5,
        reconciledAt: NOW,
      },
    ],
    unresolved: [],
    matched: 1,
    settled: 0,
    unknown: 0,
    stale: 0,
    examined: 1,
    at: NOW,
  })
})

s.test('reconcileLiveIntents joins by the remark marker when the intent has no orderId', () => {
  const result = reconcileLiveIntents({
    intents: [{ clientRequestId: 'c5', ticketId: 'T1', state: 'submitting', at: NOW - 1_000 }],
    orders: [{ orderId: 'O9', status: 'New', remark: 'some words lbt:T1 trailing' }],
    now: NOW,
  })
  // The patch carries the broker id: syncLiveIntents uses it as the join key.
  assert.deepEqual(result.patches, [
    {
      clientRequestId: 'c5',
      orderId: 'O9',
      state: 'accepted',
      status: 'New',
      filledQuantity: null,
      lastPrice: null,
      reconciledAt: NOW,
    },
  ])
  assert.equal(result.matched, 1)
  assert.equal(result.settled, 0)
  assert.equal(result.unresolved.length, 0)
})

s.test('reconcileLiveIntents prefers the orderId join over the marker join', () => {
  const result = reconcileLiveIntents({
    intents: [{ clientRequestId: 'c8', orderId: 'O8', ticketId: 'T8', state: 'submitting', at: NOW - 1_000 }],
    orders: [
      { orderId: 'O8', status: 'New' },
      { orderId: 'O80', status: 'Filled', remark: 'lbt:T8' },
    ],
    now: NOW,
  })
  assert.equal(result.matched, 1)
  assert.deepEqual(result.patches, [
    {
      clientRequestId: 'c8',
      orderId: 'O8',
      state: 'accepted',
      status: 'New',
      filledQuantity: null,
      lastPrice: null,
      reconciledAt: NOW,
    },
  ])
})

s.test('reconcileLiveIntents emits no patch when nothing the book depends on changed', () => {
  // This exact case happens on every 15s poll of a settled order: re-patching it
  // would rewrite state.json forever.
  const result = reconcileLiveIntents({
    intents: [
      { clientRequestId: 'c6', orderId: 'O6', state: 'filled', filledQuantity: 50, at: NOW - 1_000 },
    ],
    orders: [{ orderId: 'O6', status: 'Filled', executedQuantity: 50, executedPrice: 12.25 }],
    now: NOW,
  })
  assert.deepEqual(result, {
    patches: [],
    unresolved: [],
    matched: 1,
    settled: 1,
    unknown: 0,
    stale: 0,
    examined: 1,
    at: NOW,
  })
})

s.test('reconcileLiveIntents still patches a fill whose quantity changed', () => {
  const result = reconcileLiveIntents({
    intents: [
      { clientRequestId: 'c6b', orderId: 'O6b', state: 'accepted', filledQuantity: 0, at: NOW - 1_000 },
    ],
    orders: [{ orderId: 'O6b', status: 'Filled', executedQuantity: 50 }],
    now: NOW,
  })
  assert.deepEqual(result.patches, [
    {
      clientRequestId: 'c6b',
      orderId: 'O6b',
      state: 'filled',
      status: 'Filled',
      filledQuantity: 50,
      lastPrice: null,
      reconciledAt: NOW,
    },
  ])
  assert.equal(result.settled, 1)
})

s.test('reconcileLiveIntents reports a freshly submitted, unreported intent as too early', () => {
  const result = reconcileLiveIntents({
    intents: [
      {
        clientRequestId: 'c7',
        ticketId: 'T7',
        symbol: 'AAPL.US',
        state: 'submitting',
        at: NOW - MINUTE,
      },
    ],
    orders: [],
    now: NOW,
  })
  assert.deepEqual(result, {
    patches: [],
    unresolved: [
      {
        clientRequestId: 'c7',
        orderId: null,
        ticketId: 'T7',
        symbol: 'AAPL.US',
        ageMs: MINUTE,
        reason: 'TOO_EARLY',
      },
    ],
    matched: 0,
    settled: 0,
    unknown: 1,
    stale: 0,
    examined: 1,
    at: NOW,
  })
  assert.match(describeReconcile(result), /尚未核实回报.*不要重复提交/)
  assert.match(reconcileGateRefusal({ checked: true, unknown: result.unknown }), /RECONCILE_PENDING/)
})

s.test('unknown status never binds an id or overwrites earlier valid evidence', () => {
  for (const status of [undefined, '', 'Unknown', 999]) {
    for (const orderId of [null, 'O7']) {
      const intent = { clientRequestId: 'c7', orderId, ticketId: 'T7', state: orderId ? 'partial' : 'unknown', at: NOW }
      const result = reconcileLiveIntents({ intents: [intent], orders: [{ orderId: 'O7', remark: 'lbt:T7', status }], now: NOW })
      assert.equal(result.unknown, 1)
      assert.equal(result.matched, 0)
      assert.equal(result.unresolved[0].reason, 'UNKNOWN_STATUS')
      assert.deepEqual(result.patches, [])
    }
  }
})

s.test('reconcileLiveIntents reports an overdue, absent order as a real unknown', () => {
  const result = reconcileLiveIntents({
    intents: [{ clientRequestId: 'c8b', orderId: 'O8b', state: 'submitting', at: NOW - 10 * MINUTE }],
    orders: [{ orderId: 'OTHER', status: 'New' }],
    now: NOW,
  })
  assert.deepEqual(result, {
    patches: [],
    unresolved: [
      {
        clientRequestId: 'c8b',
        orderId: 'O8b',
        ticketId: null,
        symbol: null,
        ageMs: 10 * MINUTE,
        reason: 'NOT_REPORTED',
      },
    ],
    matched: 0,
    settled: 0,
    unknown: 1,
    stale: 0,
    examined: 1,
    at: NOW,
  })
})

s.test('reconcileLiveIntents treats the exact grace edge as reportable', () => {
  // age === graceMs is not "< grace", and age === staleMs is not "> stale".
  const result = reconcileLiveIntents({
    intents: [{ clientRequestId: 'c8c', state: 'submitting', at: NOW - RECONCILE_GRACE_MS }],
    orders: [],
    now: NOW,
  })
  assert.deepEqual(result.unresolved, [
    {
      clientRequestId: 'c8c',
      orderId: null,
      ticketId: null,
      symbol: null,
      ageMs: RECONCILE_GRACE_MS,
      reason: 'NOT_REPORTED',
    },
  ])
  assert.equal(result.unknown, 1)
  assert.equal(result.stale, 0)
})

s.test('reconcileLiveIntents counts a settled broker status and nulls absent fill and price', () => {
  const result = reconcileLiveIntents({
    intents: [
      { clientRequestId: 'c12', orderId: 'O12', state: 'accepted', filledQuantity: null, at: NOW - 1_000 },
    ],
    orders: [{ orderId: 'O12', status: 'Canceled' }],
    now: NOW,
  })
  assert.deepEqual(result, {
    patches: [
      {
        clientRequestId: 'c12',
        orderId: 'O12',
        state: 'settled',
        status: 'Canceled',
        filledQuantity: null,
        lastPrice: null,
        reconciledAt: NOW,
      },
    ],
    unresolved: [],
    matched: 1,
    settled: 1,
    unknown: 0,
    stale: 0,
    examined: 1,
    at: NOW,
  })
})

s.test('a stale intent is matched before age is allowed to drop it', () => {
  const result = reconcileLiveIntents({
    intents: [
      { clientRequestId: 'c13a', orderId: 'O13a', state: 'accepted', at: NOW - 4 * DAY },
      { clientRequestId: 'c13b', orderId: 'O13b', state: 'filled', at: NOW - 4 * DAY },
    ],
    // The broker did report O13a; age must not delete a report that exists.
    orders: [{ orderId: 'O13a', status: 'Filled' }],
    now: NOW,
  })
  assert.equal(result.matched, 1)
  assert.equal(result.unknown, 0)
  assert.equal(result.stale, 1)
  assert.deepEqual(
    result.patches.map((row) => [row.clientRequestId, row.state, row.drop || false]),
    [
      ['c13a', 'filled', false],
      ['c13b', 'filled', true],
    ],
  )
})

s.test('an intent with no submission time is reported, never dropped as stale', () => {
  // No timestamp must not mean "infinitely old": dropping the row destroys the
  // only trace of a submission we may still need to cancel.
  const result = reconcileLiveIntents({
    intents: [{ clientRequestId: 'c14a' }, { clientRequestId: 'c14b', orderId: 'O14b', at: 0 }],
    orders: [],
    now: NOW,
  })
  assert.deepEqual(result.patches, [])
  assert.equal(result.stale, 0)
  assert.equal(result.unknown, 2)
  assert.deepEqual(
    result.unresolved.map((row) => [row.clientRequestId, row.ageMs, row.reason]),
    [
      ['c14a', null, 'NOT_REPORTED'],
      ['c14b', null, 'NOT_REPORTED'],
    ],
  )
})

s.test('reconcileLiveIntents falls back to createdAt and submittedAt for the age', () => {
  const result = reconcileLiveIntents({
    intents: [
      { clientRequestId: 'c15a', createdAt: NOW - 10 * MINUTE },
      { clientRequestId: 'c15b', submittedAt: NOW - 10 * MINUTE },
    ],
    orders: [],
    now: NOW,
  })
  assert.deepEqual(result.unresolved, [
    {
      clientRequestId: 'c15a',
      orderId: null,
      ticketId: null,
      symbol: null,
      ageMs: 10 * MINUTE,
      reason: 'NOT_REPORTED',
    },
    {
      clientRequestId: 'c15b',
      orderId: null,
      ticketId: null,
      symbol: null,
      ageMs: 10 * MINUTE,
      reason: 'NOT_REPORTED',
    },
  ])
  assert.equal(result.unknown, 2)
})

s.test('reconcileLiveIntents accepts the normalised broker-orders row shape', () => {
  const result = reconcileLiveIntents({
    intents: [{ clientRequestId: 'c16', ticketId: 'T2', state: 'submitting', at: NOW - 2_000 }],
    // This is what lib/broker-orders.js hands over: id/executed/price/remark.
    orders: [{ id: 'N1', status: 'Filled', executed: 50, price: 10.5, remark: 'lbt:T2' }],
    now: NOW,
  })
  assert.deepEqual(result, {
    patches: [
      {
        clientRequestId: 'c16',
        orderId: 'N1',
        state: 'filled',
        status: 'Filled',
        filledQuantity: 50,
        lastPrice: 10.5,
        reconciledAt: NOW,
      },
    ],
    unresolved: [],
    matched: 1,
    settled: 1,
    unknown: 0,
    stale: 0,
    examined: 1,
    at: NOW,
  })
})

s.test('reconcileLiveIntents tolerates non-array and dirty list entries', () => {
  assert.deepEqual(reconcileLiveIntents({ intents: null, orders: null, now: NOW }), EMPTY_RESULT)
  assert.deepEqual(reconcileLiveIntents({ intents: undefined, orders: undefined, now: NOW }), EMPTY_RESULT)
  assert.deepEqual(reconcileLiveIntents({ intents: [], orders: [], now: NOW }), EMPTY_RESULT)
  assert.deepEqual(reconcileLiveIntents({ intents: 'nope', orders: 42, now: NOW }), EMPTY_RESULT)

  // Only object rows are examined; null / strings / numbers are skipped.
  const mixed = reconcileLiveIntents({
    intents: [null, 'x', 7, { clientRequestId: 'd1', at: NOW }],
    orders: [null, 'y', {}, { orderId: '' }],
    now: NOW,
  })
  assert.deepEqual(mixed, {
    patches: [],
    unresolved: [
      {
        clientRequestId: 'd1',
        orderId: null,
        ticketId: null,
        symbol: null,
        ageMs: 0,
        reason: 'TOO_EARLY',
      },
    ],
    matched: 0,
    settled: 0,
    unknown: 1,
    stale: 0,
    examined: 1,
    at: NOW,
  })
})

s.test('reconcileLiveIntents forwards a custom status mapper into states and status names', () => {
  const statusName = (value) => ({ 0: 'New', 5: 'Filled' })[value] ?? 'Unknown'
  const result = reconcileLiveIntents({
    intents: [
      { clientRequestId: 'c18a', orderId: 'O18a', state: 'submitting', at: NOW - 1_000 },
      { clientRequestId: 'c18b', orderId: 'O18b', state: 'submitting', at: NOW - 1_000 },
    ],
    orders: [
      { orderId: 'O18a', status: 5, executedQuantity: 100, executedPrice: 9 },
      { orderId: 'O18b', status: 0 },
    ],
    now: NOW,
    statusName,
  })
  assert.deepEqual(result.patches, [
    {
      clientRequestId: 'c18a',
      orderId: 'O18a',
      state: 'filled',
      status: 'Filled',
      filledQuantity: 100,
      lastPrice: 9,
      reconciledAt: NOW,
    },
    {
      clientRequestId: 'c18b',
      orderId: 'O18b',
      state: 'accepted',
      status: 'New',
      filledQuantity: null,
      lastPrice: null,
      reconciledAt: NOW,
    },
  ])
  assert.equal(result.matched, 2)
  assert.equal(result.settled, 1)
})

s.test('describeReconcile stays explicit when there is nothing to reconcile', () => {
  for (const result of [undefined, null, { examined: 0 }, { examined: 0, unknown: 3 }]) {
    assert.equal(describeReconcile(result), '没有待对账的券商委托。')
  }
})

s.test('describeReconcile leads with the unknown count and points at the broker statement', () => {
  const line = describeReconcile({ examined: 2, unknown: 1, settled: 1, stale: 0 })
  assert.equal(line, '1 笔提交结果未知（未能核实唯一有效的券商回报），不要重复提交，先查券商流水。')
  assert.match(line, /结果未知/)
  assert.match(line, /券商流水/)
})

s.test('describeReconcile lists settled and stale counts once everything reconciled', () => {
  assert.equal(
    describeReconcile({ examined: 3, unknown: 0, settled: 3, stale: 0 }),
    '3 笔已对账，3 笔已终结；没有不确定项。',
  )
  assert.equal(
    describeReconcile({ examined: 5, unknown: 0, settled: 2, stale: 1 }),
    '5 笔已对账，2 笔已终结，1 笔超期清理；没有不确定项。',
  )
  assert.equal(describeReconcile({ examined: 2, unknown: 0, settled: 0, stale: 0 }), '2 笔已对账；没有不确定项。')
})

s.test('intentTimeOf reads ISO, numeric strings and epoch milliseconds, and rejects junk', () => {
  assert.equal(intentTimeOf({ at: '2026-11-29T10:00:00.000Z' }), Date.parse('2026-11-29T10:00:00.000Z'))
  assert.equal(intentTimeOf({ at: '1795161600000' }), 1795161600000)
  assert.equal(intentTimeOf({ at: 1795161600000 }), 1795161600000)
  assert.equal(intentTimeOf({ createdAt: '2026-11-29T10:00:00.000Z' }), Date.parse('2026-11-29T10:00:00.000Z'))
  assert.equal(intentTimeOf({ at: 'not-a-date' }), null)
  assert.equal(intentTimeOf({}), null)
  assert.equal(intentTimeOf(null), null)
})

s.test('a live-journal intent (ISO at, no orderId) matches by remark instead of being aged out', () => {
  // Regression: Number(ISO) is NaN, which used to mean "age Infinity" and the
  // row was dropped as stale before the marker join ever ran.
  const intent = newLiveIntent(
    { clientRequestId: 'c-iso', ticketId: 'T-iso', symbol: '700.HK', side: 'Buy', quantity: 100 },
    NOW,
  )
  assert.equal(typeof intent.at, 'string')
  const result = reconcileLiveIntents({
    intents: [intent],
    orders: [{ orderId: 'O-iso', remark: 'lbt:T-iso', status: 'New', executedQuantity: 0, symbol: '700.HK', side: 'Buy', quantity: 100 }],
    now: NOW + MINUTE,
  })
  assert.equal(result.stale, 0)
  assert.equal(result.matched, 1)
  assert.deepEqual(result.patches, [
    {
      clientRequestId: 'c-iso',
      orderId: 'O-iso',
      state: 'accepted',
      status: 'New',
      filledQuantity: 0,
      lastPrice: null,
      reconciledAt: NOW + MINUTE,
    },
  ])
})

s.test('an intent with an unparsable timestamp is kept and reported unknown, never dropped', () => {
  const result = reconcileLiveIntents({
    intents: [{ clientRequestId: 'c-bad', ticketId: 'T-bad', at: 'whenever' }],
    orders: [],
    now: NOW,
  })
  assert.equal(result.stale, 0)
  assert.equal(result.patches.length, 0)
  assert.equal(result.unknown, 1)
  assert.deepEqual(result.unresolved, [
    {
      clientRequestId: 'c-bad',
      orderId: null,
      ticketId: 'T-bad',
      symbol: null,
      ageMs: null,
      reason: 'NOT_REPORTED',
    },
  ])
})

s.test('a numeric-string timestamp one second old still matches its broker order', () => {
  const intent = {
    clientRequestId: 'c-num',
    ticketId: null,
    orderId: 'O-num',
    at: String(NOW - 1000),
    state: 'submitting',
  }
  const result = reconcileLiveIntents({
    intents: [intent],
    orders: [{ orderId: 'O-num', status: 'Filled', executedQuantity: 100, executedPrice: 410 }],
    now: NOW,
  })
  assert.equal(result.stale, 0)
  assert.equal(result.matched, 1)
  assert.equal(result.settled, 1)
  assert.equal(result.patches[0].state, 'filled')
  assert.equal(result.patches[0].filledQuantity, 100)
  assert.equal(result.patches[0].lastPrice, 410)
})

s.test('gate: unknown intent count at the threshold passes, one over blocks', () => {
  assert.equal(reconcileGateRefusal({ checked: true, unknown: 0, threshold: 0 }), null)
  assert.equal(reconcileGateRefusal({ checked: true, unknown: 2, threshold: 2 }), null)
  const refusal = reconcileGateRefusal({ checked: true, unknown: 3, threshold: 2 })
  assert.match(refusal, /^\[RECONCILE_PENDING\]/)
  assert.match(refusal, /3 笔意图/)
  assert.match(refusal, /平仓与撤单不受影响/)
})

s.test('gate: an unchecked broker mode blocks, and junk thresholds count as zero', () => {
  assert.match(reconcileGateRefusal({ checked: false, unknown: 0 }), /还没有完成一次对账/)
  const refusal = reconcileGateRefusal({ checked: true, unknown: 1, threshold: 'abc' })
  assert.match(refusal, /阈值 0/)
})

await s.run()

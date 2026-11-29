// White-box checks for lib/broker-orders.js — the normaliser the panel renders.
//
// test/modes.mjs already covers the happy path of one order row, the "not ours"
// cancel rule, a filled row, a market order with no price, the unknown-intent
// merge, and the four counters. These checks fill the remaining edges: the
// vendor-enum fallback chain, side/price/time coercion, label fallbacks, pool
// defaults, and the venue filter that decides which unknown intents are shown.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  BROKER_OPEN_STATUS,
  BROKER_STATUS_LABEL,
  brokerOrderRow,
  brokerStatusName,
  mergeBrokerOrders,
  unknownIntentRow,
} from '../../lib/broker-orders.js'

const s = suite('broker-orders')
const NOW = Date.UTC(2026, 10, 20, 8, 0, 0)

s.test('the exported status tables are exactly the documented set', () => {
  assert.deepEqual(
    [...BROKER_OPEN_STATUS],
    [
      'WaitToNew',
      'PendingSubmit',
      'Submitted',
      'New',
      'PartialFilled',
      'PendingCancel',
      'WaitToReplace',
      'PendingReplace',
      'WaitToCancel',
      'DelayedNotReported',
    ],
  )
  assert.deepEqual(BROKER_STATUS_LABEL, {
    WaitToNew: '待提交',
    PendingSubmit: '提交中',
    Submitted: '已报',
    New: '未成交',
    PartialFilled: '部分成交',
    Filled: '已成交',
    PendingCancel: '撤单中',
    WaitToReplace: '待改单',
    PendingReplace: '改单中',
    WaitToCancel: '撤单待报',
    DelayedNotReported: '延迟上报',
    Canceled: '已撤单',
    Rejected: '已拒绝',
    Expired: '已过期',
  })
  // Every open status has a label; open statuses must never be ones that are done.
  for (const status of BROKER_OPEN_STATUS) assert.equal(typeof BROKER_STATUS_LABEL[status], 'string')
  for (const closed of ['Filled', 'Canceled', 'Rejected', 'Expired']) {
    assert.equal(BROKER_OPEN_STATUS.has(closed), false)
  }
})

s.test('brokerStatusName degrades to the raw value for unknown or missing enums', () => {
  const status = { Unknown: 0, Filled: 5, New: 7, PartialFilled: 11 }
  assert.equal(brokerStatusName(status, 7), 'New')
  assert.equal(brokerStatusName(status, '7'), '7') // strict identity match only, no Number coercion
  assert.equal(brokerStatusName(status, 99), '99')
  assert.equal(brokerStatusName(status, 'Weird'), 'Weird')
  assert.equal(brokerStatusName(null, 7), '7')
  assert.equal(brokerStatusName(undefined, 'New'), 'New')
  assert.equal(brokerStatusName(status, null), '')
  assert.equal(brokerStatusName(status, undefined), '')
  assert.equal(brokerStatusName(status, ''), '')
  assert.equal(brokerStatusName(status, -0), 'Unknown') // -0 === 0
})

s.test('brokerStatusName swallows a hostile enum instead of throwing', () => {
  const hostile = {
    New: 7,
    get Boom() {
      throw new Error('enum exploded')
    },
  }
  // Object.entries reads every value, so building the entries throws; the
  // public helper must catch that and degrade like any other unknown enum.
  assert.equal(brokerStatusName(hostile, 7), '7')
  assert.equal(brokerStatusName(hostile, null), '')
})

s.test('brokerOrderRow with no order yields a fully defaulted, non-open row', () => {
  const row = brokerOrderRow(undefined)
  assert.equal(row.id, '')
  assert.equal(row.symbol, '')
  assert.equal(row.side, 'Buy')
  assert.ok(Number.isNaN(row.quantity))
  assert.ok(Number.isNaN(row.executed))
  assert.equal(row.price, null)
  assert.equal(row.status, '')
  assert.equal(row.statusLabel, '未知')
  assert.equal(row.open, false)
  assert.equal(row.at, null)
  assert.equal(row.ours, false)
  assert.equal(row.cancelable, false)
  assert.equal(row.venue, null)
  assert.equal(row.pool, null)
  assert.equal(row.note, '')
})

s.test('brokerOrderRow normalises ids, symbols, sides and quantities', () => {
  const row = brokerOrderRow({
    orderId: '  123456  ',
    symbol: '  aapl.us  ',
    side: 2,
    quantity: '100',
    executedQuantity: 0,
  })
  assert.equal(row.id, '123456')
  assert.equal(row.symbol, 'AAPL.US')
  assert.equal(row.side, 'Sell')
  assert.equal(row.quantity, 100)
  assert.equal(row.executed, 0) // a real zero, not NaN

  // Only side 2 / the exact string 'Sell' mean sell; anything else is an entry.
  for (const side of [1, 'Buy', 'sell', 3, null, undefined]) {
    assert.equal(brokerOrderRow({ side }).side, 'Buy', `side=${String(side)}`)
  }
  assert.equal(brokerOrderRow({ side: 'Sell' }).side, 'Sell')
})

s.test('brokerOrderRow keeps price 0 and parses price strings, but maps absent price to null', () => {
  assert.equal(brokerOrderRow({ price: 0 }).price, 0) // a zero-price order is a real value
  assert.equal(brokerOrderRow({ price: '12.5' }).price, 12.5)
  assert.equal(brokerOrderRow({ price: null }).price, null)
  assert.equal(brokerOrderRow({}).price, null)
})

s.test('brokerOrderRow prefers submittedAt and falls back to updatedAt, never inventing a time', () => {
  assert.equal(brokerOrderRow({ submittedAt: 't1', updatedAt: 't2' }).at, 't1')
  assert.equal(brokerOrderRow({ updatedAt: 't2' }).at, 't2')
  assert.equal(brokerOrderRow({ submittedAt: null, updatedAt: 't2' }).at, 't2')
  assert.equal(brokerOrderRow({}).at, null)
})

s.test('brokerOrderRow maps known labels, falls back to raw status, then 未知', () => {
  const statusName = (value) => value
  assert.equal(brokerOrderRow({ status: 'Filled' }, { statusName }).statusLabel, '已成交')
  assert.equal(brokerOrderRow({ status: 'Expired' }, { statusName }).statusLabel, '已过期')
  assert.equal(brokerOrderRow({ status: 'Mystery' }, { statusName }).statusLabel, 'Mystery')
  // No status at all: brokerStatusName-style custom mapper returning ''.
  assert.equal(brokerOrderRow({}, { statusName: () => '' }).statusLabel, '未知')
})

s.test('open/cancelable matrix: open status, ours flag, and venue pool', () => {
  const statusName = (value) => value
  for (const status of BROKER_OPEN_STATUS) {
    const open = brokerOrderRow({ status }, { statusName, ours: true })
    assert.equal(open.open, true, status)
    assert.equal(open.cancelable, true, status)
    // Visible to the panel but a human placed it: not ours to cancel.
    assert.equal(brokerOrderRow({ status }, { statusName, ours: false }).cancelable, false, status)
  }
  // Closed statuses are never open even when ours.
  for (const status of ['Filled', 'Canceled', 'Rejected', 'Expired']) {
    const row = brokerOrderRow({ status }, { statusName, ours: true })
    assert.equal(row.open, false, status)
    assert.equal(row.cancelable, false, status)
  }
  // pool falls back to null for every falsy value.
  assert.equal(brokerOrderRow({}, { pool: 'PL000001' }).pool, 'PL000001')
  assert.equal(brokerOrderRow({}, { pool: '' }).pool, null)
  assert.equal(brokerOrderRow({}, { pool: null }).pool, null)
  assert.equal(brokerOrderRow({}, { venue: 'broker-paper' }).venue, 'broker-paper')
})

s.test('brokerOrderRow note prefers msg over remark and defaults to empty', () => {
  assert.equal(brokerOrderRow({ msg: 'from-msg', remark: 'from-remark' }).note, 'from-msg')
  assert.equal(brokerOrderRow({ remark: 'from-remark' }).note, 'from-remark')
  assert.equal(brokerOrderRow({ msg: '', remark: 'from-remark' }).note, 'from-remark')
  assert.equal(brokerOrderRow({}).note, '')
})

s.test('unknownIntentRow describes a submit with no broker id', () => {
  const row = unknownIntentRow(
    {
      symbol: 'aapl.us',
      side: 'Sell',
      quantity: '50',
      state: 'submitting',
      clientRequestId: 'abcdef1234567890',
      at: '2026-11-20T00:00:00.000Z',
      pipeline: 'PL000001',
    },
    'broker-paper',
  )
  assert.deepEqual(row, {
    id: '',
    symbol: 'AAPL.US',
    side: 'Sell',
    quantity: 50,
    executed: 0,
    price: null,
    status: 'Unknown',
    statusLabel: '提交中/未知',
    open: false,
    unknown: true,
    at: '2026-11-20T00:00:00.000Z',
    ours: true,
    cancelable: false,
    venue: 'broker-paper',
    pool: 'PL000001',
    note: 'crid abcdef12',
  })
})

s.test('unknownIntentRow defaults the ambiguous cases to Buy / 结果未知 / no note', () => {
  const late = unknownIntentRow({ symbol: 'THING', quantity: 1, state: 'accepted' }, null)
  assert.equal(late.side, 'Buy')
  assert.equal(late.statusLabel, '结果未知')
  assert.equal(late.note, '')
  assert.equal(late.at, null)
  assert.equal(late.pool, null)
  assert.equal(late.symbol, 'THING')

  const blank = unknownIntentRow(undefined, 'live')
  assert.equal(blank.symbol, '')
  assert.equal(blank.side, 'Buy')
  assert.ok(Number.isNaN(blank.quantity))
  assert.equal(blank.statusLabel, '结果未知')
  assert.equal(blank.venue, 'live')

  // Falsy at values collapse to null; cid shorter than 8 chars is not padded.
  assert.equal(unknownIntentRow({ at: 0 }).at, null)
  assert.equal(unknownIntentRow({ at: '' }).at, null)
  assert.equal(unknownIntentRow({ clientRequestId: 'abc' }).note, 'crid abc')
  assert.equal(unknownIntentRow({ clientRequestId: '' }).note, '')
})

s.test('mergeBrokerOrders with no inputs returns zeroed counters and the explicit clock', () => {
  const merged = mergeBrokerOrders({ now: NOW })
  assert.deepEqual(merged, {
    rows: [],
    // `all` exists for reconciliation: a fill that settled while the panel was
    // closed is not in `rows` any more, but the intent still has to find it.
    all: [],
    counts: { total: 0, open: 0, filled: 0, rejected: 0 },
    note: null,
    at: NOW,
  })
  // null rows/intents are tolerated like missing ones.
  const nulls = mergeBrokerOrders({ rows: null, intents: null, now: 1 })
  assert.equal(nulls.counts.total, 0)
  assert.equal(nulls.at, 1)
})

s.test('mergeBrokerOrders counts closed rows but hides them, keeping open and unknown', () => {
  const statusName = (value) => value
  const rows = [
    brokerOrderRow({ orderId: 'A1', status: 'New' }, { statusName, ours: true }),
    brokerOrderRow({ orderId: 'A2', status: 'Filled' }, { statusName, ours: true }),
    brokerOrderRow({ orderId: 'A3', status: 'Rejected' }, { statusName, ours: true }),
    brokerOrderRow({ orderId: 'A4', status: 'Canceled' }, { statusName, ours: true }),
  ]
  const intents = [{ symbol: 'NVDA.US', quantity: 5, state: 'submitting', clientRequestId: 'crid00000000' }]
  const merged = mergeBrokerOrders({ rows, intents, now: NOW })
  assert.deepEqual(merged.rows.map((row) => row.id), ['A1', ''])
  assert.deepEqual(merged.counts, { total: 5, open: 2, filled: 1, rejected: 1 })
  // The merged unknown row is built with the merge's venue argument.
  assert.equal(merged.rows[1].venue, null)
})

s.test('mergeBrokerOrders only shows unacknowledged, still-open intents', () => {
  const intents = [
    { symbol: 'A.US', state: 'submitting', venue: undefined }, // no orderId, not rejected
    { symbol: 'B.US', state: 'accepted', orderId: 'o-1' }, // broker acknowledged: not unknown
    { symbol: 'C.US', state: 'rejected', venue: undefined }, // terminal
    { symbol: 'D.US', state: 'unknown', venue: 'live' }, // live row, default venue keeps it
    { symbol: 'E.US', state: 'unknown', venue: 'broker-paper' }, // paper row, excluded by default venue
  ]
  const merged = mergeBrokerOrders({ intents, now: NOW })
  assert.deepEqual(merged.rows.map((row) => row.symbol), ['A.US', 'D.US'])
  assert.deepEqual(merged.counts, { total: 2, open: 2, filled: 0, rejected: 0 })
})

s.test('mergeBrokerOrders venue filter is symmetric: paper view sees only paper', () => {
  const intents = [
    { symbol: 'P.US', state: 'unknown', venue: 'broker-paper' },
    { symbol: 'L.US', state: 'unknown', venue: 'live' },
    { symbol: 'U.US', state: 'unknown' }, // unknown venue counts as live
  ]
  const paper = mergeBrokerOrders({ intents, venue: 'broker-paper', now: NOW })
  assert.deepEqual(paper.rows.map((row) => row.symbol), ['P.US'])
  assert.equal(paper.rows[0].venue, 'broker-paper')

  const live = mergeBrokerOrders({ intents, venue: 'live', now: NOW })
  assert.deepEqual(live.rows.map((row) => row.symbol), ['L.US', 'U.US'])
  assert.equal(live.rows[0].venue, 'live')
})

s.test('mergeBrokerOrders shows at most the last 10 unacknowledged intents', () => {
  const intents = Array.from({ length: 11 }, (_, i) => ({ symbol: `S${i}.US`, state: 'submitting' }))
  const merged = mergeBrokerOrders({ intents, now: NOW })
  assert.equal(merged.rows.length, 10)
  assert.equal(merged.rows[0].symbol, 'S1.US') // S0 fell off
  assert.equal(merged.rows[9].symbol, 'S10.US')
  assert.equal(merged.counts.total, 10)
})

await s.run()

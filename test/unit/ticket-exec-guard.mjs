import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { ticketBlockMessage, ticketVenues, tokenAudienceMessage } from '../../lib/ticket-exec-guard.js'

const NOW = Date.parse('2026-11-30T02:00:00Z')
const pending = { status: 'approved', createdAt: NOW - 1000, book: null, fields: {} }

const s = suite('ticket-exec-guard')

s.test('missing ticket says NOT_FOUND', () => {
  assert.match(ticketBlockMessage({ ticketId: 'T1', pending: null }), /\[NOT_FOUND\]/)
})

s.test('used ticket reports the broker order when known', () => {
  const msg = ticketBlockMessage({ ticketId: 'T1', pending: { ...pending, status: 'used' }, priorOrderId: '9001' })
  assert.match(msg, /\[ALREADY_USED\]/)
  assert.match(msg, /券商订单号 9001/)
})

s.test('unconfirmed ticket tells the operator to reconcile, not retry', () => {
  const msg = ticketBlockMessage({ ticketId: 'T1', pending: { ...pending, status: 'unconfirmed' } })
  assert.match(msg, /\[BROKER_UNCONFIRMED\]/)
  assert.match(msg, /remark lbt:T1/)
})

s.test('an unapproved ticket names its current state', () => {
  assert.match(ticketBlockMessage({ ticketId: 'T1', pending: { ...pending, status: 'proposed' } }), /当前是 proposed/)
})

s.test('a journal entry only burns tickets that existed when it was written', () => {
  assert.equal(ticketBlockMessage({ ticketId: 'T1', pending, burnedAt: NOW - 5_000 }), null)
  assert.match(ticketBlockMessage({ ticketId: 'T1', pending, burnedAt: NOW - 500 }), /\[TICKET_BURNED\]/)
})

s.test('venues: paper ticket in live mode is a local shadow, broker-paper ticket is a paper shadow', () => {
  assert.deepEqual(ticketVenues({ pending: { book: 'paper' }, mode: 'live' }), {
    shadow: true,
    shadowBroker: false,
    brokerVenue: false,
    liveLike: false,
  })
  assert.deepEqual(ticketVenues({ pending: { book: 'broker-paper' }, mode: 'live' }), {
    shadow: false,
    shadowBroker: true,
    brokerVenue: true,
    liveLike: true,
  })
  assert.equal(ticketVenues({ pending: { book: null }, mode: 'paper' }).liveLike, false)
})

s.test('token audience is enforced in both directions', () => {
  assert.match(
    tokenAudienceMessage({ mode: 'live', shadow: false, shadowBroker: false, brokerVenue: false, kind: 'paper' }),
    /\[PAPER_TOKEN\]/,
  )
  // A live-mode paper shadow may use the paper token: it fills the sim ledger.
  assert.equal(
    tokenAudienceMessage({ mode: 'live', shadow: true, shadowBroker: false, brokerVenue: false, kind: 'paper' }),
    null,
  )
  assert.equal(
    tokenAudienceMessage({ mode: 'live', shadow: true, shadowBroker: false, brokerVenue: false, kind: 'live' }),
    null,
  )
  assert.match(
    tokenAudienceMessage({ mode: 'broker-paper', shadow: false, shadowBroker: false, brokerVenue: true, kind: 'live' }),
    /\[PAPER_TOKEN_REQUIRED\]/,
  )
  assert.equal(
    tokenAudienceMessage({ mode: 'paper', shadow: false, shadowBroker: false, brokerVenue: false, kind: 'live' }),
    null,
  )
})

await s.run()

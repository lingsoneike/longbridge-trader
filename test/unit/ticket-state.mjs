import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  TICKET_STATES,
  canTransition,
  transitionTicket,
  ticketStateToken,
  allowedNextActions,
} from '../../lib/ticket-state.js'

const s = suite('ticket-state')
const NOW = Date.parse('2026-11-29T12:00:00Z')
const ticket = (status = 'proposed') => ({ id: 'T000001', status })

s.test('the table covers every state and keeps terminal states terminal', () => {
  assert.deepEqual(TICKET_STATES, ['proposed', 'approved', 'used', 'unconfirmed', 'expired', 'revoked', 'tampered'])
  for (const terminal of ['expired', 'revoked', 'tampered']) {
    assert.deepEqual(allowedNextActions(terminal), ['lb_propose'])
    assert.equal(canTransition(terminal, 'approved'), false)
  }
})

s.test('proposed may be approved, expired, revoked or tampered — nothing else', () => {
  assert.equal(canTransition('proposed', 'approved'), true)
  assert.equal(canTransition('proposed', 'used'), false)
  assert.equal(canTransition('proposed', 'unconfirmed'), false)
})

s.test('approved may be consumed or flagged unconfirmed, but not re-approved', () => {
  assert.equal(canTransition('approved', 'used'), true)
  assert.equal(canTransition('approved', 'unconfirmed'), true)
  assert.equal(canTransition('approved', 'approved'), false) // same-state is a no-op, not a transition
  assert.equal(transitionTicket(ticket('approved'), 'approved').ok, true)
})

s.test('an unconfirmed submit can only become used or revoked', () => {
  assert.deepEqual(allowedNextActions('unconfirmed'), ['lb_orders', 'lb_status'])
  assert.equal(canTransition('unconfirmed', 'used'), true)
  assert.equal(canTransition('unconfirmed', 'approved'), false)
})

s.test('transitionTicket applies a legal move and stamps the time', () => {
  const t = ticket()
  const result = transitionTicket(t, 'approved', { now: NOW })
  assert.equal(result.ok, true)
  assert.equal(t.status, 'approved')
  assert.equal(transitionTicket(t, 'used', { now: NOW }).ok, true)
  assert.equal(t.usedAt, NOW)
})

s.test('transitionTicket refuses an illegal move with the legal options in the message', () => {
  const t = ticket('expired')
  const result = transitionTicket(t, 'approved', { now: NOW })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'TICKET_STATE')
  assert.match(result.message, /不能从 expired 变成 approved/)
  assert.equal(t.status, 'expired')
})

s.test('transitionTicket reports a missing ticket instead of throwing', () => {
  const result = transitionTicket(null, 'approved')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'NOT_FOUND')
})

s.test('ticketStateToken names the state and the next actions', () => {
  assert.deepEqual(ticketStateToken(ticket('proposed')), {
    state: 'proposed',
    allowedNextActions: ['lb_review', 'lb_cancel_order'],
  })
  assert.deepEqual(ticketStateToken(ticket('used')).allowedNextActions, [])
  assert.deepEqual(ticketStateToken(null), { state: null, allowedNextActions: [] })
})

await s.run()

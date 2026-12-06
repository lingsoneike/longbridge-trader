import assert from 'node:assert/strict'
import { createAgentPaperApprovals } from '../../lib/team/agent-paper-approval.js'

let now = 1000
const scope = { venue: 'broker-paper', paperOnly: true, actor: {}, account: {}, epoch: 1, pipelineId: 'PL1', ticketId: 'T1', digest: 'signed' }
const approvals = createAgentPaperApprovals({ now: () => now })
assert.equal(approvals.consume(scope), false)
assert.equal(approvals.approve({ ...scope, venue: 'live' }, 2000), false)
assert.equal(approvals.approve(scope, 2000), true)
for (const change of [{ actor: {} }, { account: {} }, { epoch: 2 }, { pipelineId: 'PL2' }, { digest: 'changed' }, { ticketId: 'T2' }, { paperOnly: false }]) {
  assert.equal(approvals.consume({ ...scope, ...change }), false)
}
assert.equal(approvals.consume(scope), true)
assert.equal(approvals.consume(scope), false)
assert.equal(approvals.approve(scope, 2000), false)
const next = { ...scope, ticketId: 'T2' }
assert.equal(approvals.approve(next, 2000), true)
now = 2000
assert.equal(approvals.consume(next), false)
assert.equal(approvals.approve(next, 3000), true)
const reservation = approvals.reserve(next)
assert.ok(reservation)
assert.equal(approvals.reserve(next), null)
assert.equal(reservation.current({ ...next, epoch: 2 }), false)
assert.equal(reservation.current(next), true)
approvals.clear()
assert.equal(reservation.commit(next), false)
assert.equal(approvals.consume(next), false)
assert.equal(approvals.approve(next, 3000), true)
const expiredReservation = approvals.reserve(next)
now = 3000
assert.equal(expiredReservation.commit(next), false)
assert.equal(approvals.approve(next, 4000), true)
const oneDispatch = approvals.reserve(next)
assert.equal(oneDispatch.commit(next), true)
assert.equal(oneDispatch.commit(next), false)
console.log('Agent paper approval: scope, expiry, revocation and single use passed')

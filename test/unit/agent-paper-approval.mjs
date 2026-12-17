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
const stale = { ...scope, ticketId: 'T3', bindingCurrent: () => false }
assert.equal(approvals.approve(stale, 4000), true)
assert.equal(approvals.consume(stale), false)
assert.equal(approvals.approve(stale, 4000), true)

// D2 / A1: a previously valid approval must not block the same ticket after its
// delegated pairing is replaced, and the replacement approval is single use.
now = 3000
{
  console.log('Approval scenario: old approval valid then stale -> new pairing approved once')
  const delegated = { id: 'delegated-actor' }
  let oldPairingCurrent = true
  const oldApproval = { ...scope, actor: delegated, ticketId: 'T4', bindingCurrent: () => oldPairingCurrent }
  assert.equal(approvals.approve(oldApproval, 500_000), true, 'A1 setup: old approval must be valid before replacement')
  oldPairingCurrent = false
  assert.equal(approvals.reserve(oldApproval), null, 'A2 setup: old approval must be unusable after replacement')
  let newPairingCurrent = true
  const newApproval = { ...oldApproval, bindingCurrent: () => newPairingCurrent }
  assert.equal(approvals.approve(newApproval, 500_000), true, 'A1: stale old approval must not block the same ticket')
  const newPermit = approvals.reserve(newApproval)
  assert.ok(newPermit, 'A3: new approval must reserve')
  assert.equal(newPermit.commit(newApproval), true, 'A3: new approval must commit once')
  assert.equal(newPermit.commit(newApproval), false, 'A3: repeat commit must fail')
  assert.equal(approvals.reserve(newApproval), null, 'A3: repeat reserve must fail')
  assert.equal(approvals.approve(newApproval, 500_000), false, 'replay: used approval must block re-approval')
}

// D2: an old permit obtained before replacement must stay invalid after the
// replacement approval is recorded and consumed.
now = 4000
{
  console.log('Approval scenario: old permit invalidated by replacement -> new permit usable once')
  const delegated = { id: 'delegated-actor' }
  let oldPairingCurrent = true
  let newPairingCurrent = true
  const base = { ...scope, actor: delegated, ticketId: 'T5' }
  const oldApproval = { ...base, bindingCurrent: () => oldPairingCurrent }
  assert.equal(approvals.approve(oldApproval, 600_000), true)
  const oldPermit = approvals.reserve(oldApproval)
  assert.ok(oldPermit)
  assert.equal(oldPermit.current(oldApproval), true, 'setup: old permit current before replacement')
  oldPairingCurrent = false
  assert.equal(oldPermit.current(oldApproval), false, 'A2: old permit must stop being current after replacement')
  assert.equal(oldPermit.commit(oldApproval), false, 'A2: old permit must not commit after replacement')
  const newApproval = { ...base, bindingCurrent: () => newPairingCurrent }
  assert.equal(approvals.approve(newApproval, 600_000), true, 'A1: replacement pairing must approve the same ticket')
  const newPermit = approvals.reserve(newApproval)
  assert.ok(newPermit, 'A3: replacement permit must reserve once')
  assert.equal(newPermit.commit(newApproval), true, 'A3: replacement permit must commit once')
  assert.equal(approvals.reserve(newApproval), null, 'A3: replacement permit must not reserve twice')
  assert.equal(oldPermit.current(oldApproval), false, 'A2: old permit must stay invalid')
}
console.log('Agent paper approval: scope, expiry, revocation and single use passed')

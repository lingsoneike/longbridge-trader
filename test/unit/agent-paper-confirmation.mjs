import assert from 'node:assert/strict'
import { createAgentPaperBindings } from '../../lib/team/agent-paper-binding.js'
import { createAgentPaperConfirmation } from '../../lib/team/agent-paper-confirmation.js'
const now = () => 1
const bindings = createAgentPaperBindings({ now })
const confirm = createAgentPaperConfirmation({ bindings, now })
const scope = { actor: { id: 'fixture' }, account: {}, venue: 'broker-paper', paperOnly: true, epoch: 1, pipelineId: 'PL000005', ticketId: 'T000001', digest: 'digest', operation: 'submit' }
const terms = { symbol: '939.HK', side: 'buy', quantity: 1000, price: 10 }
const grant = () => assert.ok(bindings.bind(bindings.request(scope.actor, scope.epoch), { ...scope, permissions: ['trade'], expiresAt: 500 }))
assert.equal(confirm.request(scope, terms, 400), null)
grant()
const wrong = confirm.request(scope, terms, 400)
assert.equal(confirm.decide(wrong.id, { ...scope, digest: 'changed' }, true), false)
assert.equal(confirm.reserve(scope), null)
const row = confirm.request(scope, terms, 400)
assert.deepEqual(confirm.list(), [row])
assert.equal(confirm.decide(row.id, scope, true), true)
assert.equal(confirm.reserve({ ...scope, operation: 'replace' }), null)
const permit = confirm.reserve(scope)
assert.ok(permit.current(scope))
assert.equal(confirm.reserve(scope), null)
grant()
assert.equal(permit.commit(scope), false)
confirm.clear()
const revoked = confirm.request(scope, terms, 400)
assert.ok(confirm.decide(revoked.id, scope, true))
const reserved = confirm.reserve(scope)
assert.ok(reserved.current(scope))
bindings.revokePipeline(scope.pipelineId)
assert.equal(reserved.commit(scope), false)
assert.equal(confirm.request(scope, terms, 400), null)
assert.equal(confirm.reserve(scope), null)
console.log('Confirmation requires exact scope and invalidates on rebind')

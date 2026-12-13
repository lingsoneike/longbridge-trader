import assert from 'node:assert/strict'
import { createAgentPaperBindings } from '../../lib/team/agent-paper-binding.js'
let now = 100
const b = createAgentPaperBindings({ now: () => now })
const actor = { id: 'session-one' }
const account = {}
const scope = { pipelineId: 'PL000005', account, epoch: 3, permission: 'inspect', venue: 'broker-paper', paperOnly: true }
const id = b.request(actor, scope.epoch)
assert.equal(b.request(actor, scope.epoch), id)
assert.deepEqual(b.list(4), [])
assert.equal(b.bind(id, { ...scope, epoch: 4, permissions: ['inspect'], expiresAt: 200 }), false)
assert.equal(b.bind(id, { ...scope, permissions: ['invalid'], expiresAt: 200 }), false)
assert.ok(b.bind(id, { ...scope, permissions: ['inspect'], expiresAt: 200 }))
assert.equal(b.bind(id, { ...scope, permissions: ['trade'], expiresAt: 200 }), false)
assert.ok(b.allows(actor, scope))
for (const mutation of [{ venue: 'live' }, { paperOnly: false }, { epoch: 4 }, { account: {} }, { pipelineId: 'PL000006' }, { permission: 'trade' }]) assert.equal(b.allows(actor, { ...scope, ...mutation }), false)
assert.equal(b.allows({ id: actor.id }, scope), false)
const old = b.check(actor, scope)
assert.equal(old(), true)
assert.ok(b.bind(b.request(actor, scope.epoch), { ...scope, permissions: ['inspect'], expiresAt: 200 }))
assert.equal(old(), false)
assert.deepEqual(b.grants(scope), [{ agentId: actor.id, permissions: ['inspect'], expiresAt: 200 }])
b.grants(scope)[0].permissions.push('trade')
assert.equal(b.allows(actor, { ...scope, permission: 'trade' }), false)
for (const mutation of [{ epoch:4 }, { account:{} }, { pipelineId:'PL000006' }]) assert.deepEqual(b.grants({ ...scope,...mutation }), [])
assert.ok(b.allows(actor, scope))
now = 200
assert.deepEqual(b.grants(scope), [])
assert.equal(b.allows(actor, scope), false)
assert.ok(b.bind(b.request(actor, scope.epoch), { ...scope, permissions: ['inspect'], expiresAt: 300 }))
b.revoke(actor)
assert.equal(b.allows(actor, scope), false)
const expiredRequest = b.request(actor, scope.epoch)
now += 120_000
assert.equal(b.bind(expiredRequest, { ...scope, permissions: ['inspect'] }), false)
const permissions = ['inspect', 'knowledge', 'evidence', 'manage', 'propose', 'trade', 'paper-direct']
assert.ok(b.bind(b.request(actor, scope.epoch), { ...scope, permissions }))
now += 365 * 24 * 60 * 60_000
for (const permission of permissions) assert.ok(b.allows(actor, { ...scope, permission }))
assert.equal(b.allows(actor, { ...scope, account: {} }), false)
assert.equal(b.allows(actor, { ...scope, epoch: scope.epoch + 1 }), false)
assert.equal(createAgentPaperBindings({ now: () => now }).allows(actor, scope), false)
const current = b.check(actor, { ...scope, permission: 'paper-direct' })
b.revokePipeline(scope.pipelineId)
assert.equal(current(), false)
for (const permission of permissions) assert.equal(b.allows(actor, { ...scope, permission }), false)
console.log('Agent paper binding checks passed')

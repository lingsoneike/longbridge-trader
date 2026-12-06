import assert from 'node:assert/strict'
import { createAgentPaperRequests } from '../../lib/team/agent-paper-requests.js'

let now = 1000
const inbox = createAgentPaperRequests({ now: () => now })
const actor = { secretDoNotProject: 'fixture' }
const scope = { venue: 'broker-paper', paperOnly: true, actor, pipelineId: 'PL000005', ticketId: 'T000001' }
const input = { operation: 'submit', scope, symbol: '939.HK', side: 'buy', quantity: 1000, price: 9.945, expiresAt: 600_000 }
assert.equal(inbox.add({ ...input, scope: { ...scope, venue: 'live' } }), null)
assert.equal(inbox.add({ ...input, scope: { ...scope, actor: 'forged' } }), null)
const row = inbox.add(input)
assert.deepEqual(inbox.list(), [row])
assert.equal(row.expiresAt, 121_000)
assert.ok(!JSON.stringify(row).includes('fixture'))
assert.equal(inbox.take(row.id).scope.actor, actor)
assert.equal(inbox.take(row.id), null)
const expired = inbox.add(input)
now = 121_000
assert.equal(inbox.take(expired.id), null)
assert.deepEqual(inbox.list(), [])
console.log('Agent paper request: projection, scope, one take and expiry passed')

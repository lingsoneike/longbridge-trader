import assert from 'node:assert/strict'
import { createAgentPaperManagement } from '../../lib/team/agent-paper-management.js'

let now = 100
let active = true
const actor = { id: 'agent-1' }
const drafts = createAgentPaperManagement({ now: () => now, isCurrent: row => active && row.actor === actor })
const input = { actor, pipelineId: 'PL000005', account: 'internal-account', epoch: 1, action: 'pause-pipeline' }
assert.equal(drafts.request({ ...input, action: 'delete-pipeline' }), null)
assert.equal(drafts.request({ ...input, actor: { ...actor } }), null)
const row = drafts.request(input)
assert.deepEqual(Object.keys(row), ['id', 'pipelineId', 'agentId', 'action', 'expiresAt'])
assert.deepEqual(drafts.list('PL000006'), [])
assert.equal(drafts.take({ ...input, id: row.id, epoch: 2 }), null)
assert.equal(drafts.take({ ...input, id: row.id, action: 'close-team' }), null)
assert.equal(drafts.take({ ...input, id: row.id }).actor, actor)
assert.equal(drafts.take({ ...input, id: row.id }), null)
const revoked = drafts.request(input)
active = false
assert.equal(drafts.take({ ...input, id: revoked.id }), null)
active = true
const expired = drafts.request(input)
now = expired.expiresAt
assert.deepEqual(drafts.list(input.pipelineId), [])
console.log('Agent management drafts are scoped, redacted, expiring, and single-use')

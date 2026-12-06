import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createPipelineAgentPolicies } from '../../lib/team/pipeline-agent-policy.js'
import { createAgentPaperBindings } from '../../lib/team/agent-paper-binding.js'
const db = new DatabaseSync(':memory:')
try {
  const policies = createPipelineAgentPolicies(db)
  const pipelineId = 'PL000005'
  assert.equal(policies.get(pipelineId).permissions.includes('knowledge'), false)
  assert.equal(policies.save(pipelineId, { revision: 0, permissions: ['inspect', 'knowledge'], maxMinutes: 5 }), true)
  assert.equal(policies.save(pipelineId, { revision: 0, permissions: [], maxMinutes: 5 }), false)
  assert.throws(() => policies.save(pipelineId, { revision: 1, permissions: ['live'], maxMinutes: 5 }))
  const expected = { revision: 1, permissions: ['inspect', 'knowledge'], maxMinutes: 5 }
  assert.deepEqual(createPipelineAgentPolicies(db).get(pipelineId), expected)
  assert.equal(policies.get('PL000006').revision, 0)
  const runtime = createAgentPaperBindings({ now: () => 1 })
  const oldAgent = { id: 'old-team' }
  const newAgent = { id: 'new-team' }
  const request = runtime.request(oldAgent, 0)
  const scope = { pipelineId, account: {}, epoch: 0, venue: 'broker-paper', paperOnly: true, permission: 'inspect' }
  assert.equal(runtime.bind(request, { ...scope, permissions: ['inspect'], expiresAt: 1000 }), true)
  assert.equal(runtime.allows(oldAgent, scope), true)
  runtime.revokePipeline(pipelineId)
  assert.equal(runtime.allows(oldAgent, scope), false)
  assert.equal(runtime.allows(newAgent, scope), false)
  assert.deepEqual(policies.get(pipelineId), expected)
} finally { db.close() }
console.log('Pipeline policy persists independently of Agent identity and revocation')

import assert from 'node:assert/strict'
import { createAgentPaperBindings } from '../../lib/team/agent-paper-binding.js'
import { createAgentPaperPairingTool } from '../../lib/team/agent-paper-pairing-tool.js'
const bindings = createAgentPaperBindings()
let available = true
const tool = createAgentPaperPairingTool({ bindings, scopeIsAvailable: () => available, epoch: () => 1 })
const actor = { id: 'trusted-agent' }
await assert.rejects(tool.execute({ actor: { id: 'forged' } }, {}), /BAD_ARGS/)
await assert.rejects(tool.execute({}, {}), /AGENT_PAIRING_UNAVAILABLE/)
const response = JSON.parse(await tool.execute({}, { agent: actor }))
assert.equal(response.grantsPermissions, false)
assert.equal(bindings.list(1)[0].agentId, actor.id)
assert.equal(bindings.list(1)[0].id, response.requestId)
assert.ok(!JSON.stringify(response).includes(actor.id))
available = false
await assert.rejects(tool.execute({}, { agent: actor }), /PAPER_PAIRING_UNAVAILABLE/)
console.log('Agent paper pairing tool rejects self-reported actor and never grants permissions')

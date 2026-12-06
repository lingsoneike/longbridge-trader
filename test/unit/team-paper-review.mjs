import assert from 'node:assert/strict'
import { createTeamPaperReview } from '../../lib/team/team-paper-review.js'
const live = new WeakMap()
const gate = createTeamPaperReview(actor => live.get(actor))
const scope = Object.freeze({runId:'run1',pipeline:'PL999999',venue:'broker-paper',paperOnly:true})
const trader = {id:'trader'}, reviewer = {id:'reviewer'}
const proposal = {symbol:'700.HK',side:'buy',quantity:100,priceMills:100000,orderType:'LO'}
live.set(trader,{role:'trader',active:true,scope})
live.set(reviewer,{role:'reviewer',active:true,scope})
const input = {scope,trader,reviewer,proposal,verdict:'approve'}
assert.equal(gate.record({...input,reviewer:trader}),null)
assert.equal(gate.record({...input,reviewer:{...reviewer}}),null)
assert.equal(gate.record({...input,verdict:'deny'}),null)
assert.equal(gate.record({...input,proposal:{...proposal,orderType:'MO'}}),null)
const handle = gate.record(input)
assert(handle)
assert.equal(gate.consume({...handle},scope,proposal),false)
assert.equal(gate.consume(handle,{...scope},proposal),false)
assert.equal(gate.consume(handle,scope,{...proposal,priceMills:100001}),false)
const current = gate.consume(handle,scope,proposal)
assert.equal(current(),true)
assert.equal(gate.consume(handle,scope,proposal),false)
const stale = gate.record(input)
live.delete(reviewer)
assert.equal(current(),false)
assert.equal(gate.consume(stale,scope,proposal),false)
console.log('Team review: distinct host roles, exact proposal, single use, revocation; no execution authority')

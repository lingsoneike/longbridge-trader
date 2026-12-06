import assert from 'node:assert/strict'
import { checkCollaborationKnowledge, evaluateKnowledge } from '../../lib/team/knowledge-decision.js'
const input = { pipeline: 'PL000005', symbol: '2801.HK', now: 300_000 }
const rule = { ...input, id: 'K000001', state: 'published', version: 1, expiresAt: null, effect: 'allow-proposal', conditions: [{ key: 'discountAfterCosts', equals: true, maxAgeMs: 120_000 }] }
const facts = { discountAfterCosts: { value: true, at: 299_000, evidenceIds: ['E000005'] } }
assert.equal(evaluateKnowledge({ ...input, facts }).decision, 'no-trade')
assert.equal(evaluateKnowledge({ ...input, cards: [rule] }).decision, 'insufficient-data')
assert.deepEqual(evaluateKnowledge({ ...input, cards: [rule], facts }), { decision: 'allow-proposal', rules: [{ id: rule.id, version: 1 }], missing: [], evidenceIds: ['E000005'], readOnly: true })
for (const invalid of [{ pipeline: 'PL000006' }, { state: 'draft' }, { expiresAt: input.now }]) {
  assert.equal(evaluateKnowledge({ ...input, cards: [{ ...rule, ...invalid }], facts }).decision, 'no-trade')
}
for (const at of [100, input.now + 1]) assert.equal(evaluateKnowledge({ ...input, cards: [rule], facts: { discountAfterCosts: { value: true, at } } }).decision, 'insufficient-data')
assert.equal(evaluateKnowledge({ ...input, cards: [rule, { ...rule, id: 'K000002', effect: 'deny' }], facts }).decision, 'no-trade')
const scope = [{ id: rule.id, version: 2, state: 'published', rule, facts }]
const checks = checkCollaborationKnowledge(input.pipeline, [input.symbol, '2840.HK'], scope)
assert.deepEqual(checks.map(row => row.decision), ['insufficient-data', 'no-trade'])
assert.deepEqual(checks[0].rules, [{ id: rule.id, version: 2 }])
assert.deepEqual(checks[0].missing, ['discountAfterCosts'])
assert.equal(checkCollaborationKnowledge(input.pipeline, [input.symbol], [{ ...scope[0], state: 'withdrawn' }])[0].decision, 'no-trade')
console.log('Knowledge shadow-only decision checks passed')

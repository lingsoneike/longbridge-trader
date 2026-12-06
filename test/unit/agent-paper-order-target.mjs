import assert from 'node:assert/strict'
import { agentPaperOrderTarget as target, agentPaperReplaceTerms as replace } from '../../lib/team/agent-paper-order-target.js'
const row = { orderId: '1', symbol: '939.HK', side: 'Buy', quantity: '1000', executedQuantity: '0', price: '9.945', status: 'New' }
const owned = { account: 'paper-account', epoch: 1, pipeline: 'PL000005', symbol: row.symbol, side: 'buy' }
const input = { ...owned, owned, orderId: '1', rows: [row], statusName: String }
assert.equal(target(input).price, 9.945)
for (const extra of [{ epoch: 2 }, { pipeline: 'PL000006' }, { account: 'other' }, { owned: null }, { rows: [row, row] }, { rows: [{ ...row, status: 'PendingCancel' }] }, { rows: [{ ...row, side: 'Other' }] }]) assert.equal(target({ ...input, ...extra }), null)
const filled = { ...row, status: 'PartialFilled', executedQuantity: '100' }
assert.notEqual(target({ ...input, rows: [filled] }).digest, target(input).digest)
assert.equal(target({ ...input, rows: [{ ...filled, executedQuantity: '1000' }] }), null)
const resting = target(input)
assert.equal(replace(resting, 9.94).quantity, row.quantity * 1)
assert.equal(replace(resting, 9.941), null)
assert.equal(replace(resting, 9.95), null)
assert.equal(replace(target({ ...input, rows: [filled] }), 9.94), null)
assert.notEqual(replace(resting, 9.94).digest, replace(resting, 9.93).digest)
console.log('Agent broker paper order ownership, fresh target and fill fingerprint passed')

import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { pipelineDeleteRefusal } from '../../lib/pipeline-delete.js'

const s = suite('pipeline-delete')

s.test('an active crew blocks deletion first', () => {
  const refusal = pipelineDeleteRefusal({
    pipelineId: 'PL1',
    crew: { id: 'CR1', enabled: true },
    exposureQuantity: 100,
    restingCount: 1,
    pendingTickets: [{ id: 'T1' }],
  })
  assert.equal(refusal.code, 'CREW_ACTIVE')
  assert.equal(refusal.status, 409)
  assert.match(refusal.message, /CR1/)
})

s.test('a closed crew does not block, but exposure does', () => {
  const refusal = pipelineDeleteRefusal({
    pipelineId: 'PL1',
    crew: { id: 'CR1', enabled: false },
    exposureQuantity: 40,
    restingCount: 2,
  })
  assert.equal(refusal.code, 'PIPELINE_IN_USE')
  assert.match(refusal.message, /40 股/)
  assert.match(refusal.message, /2 张挂单/)
})

s.test('resting orders alone block deletion', () => {
  const refusal = pipelineDeleteRefusal({ pipelineId: 'PL1', exposureQuantity: 0, restingCount: 3 })
  assert.equal(refusal.code, 'PIPELINE_IN_USE')
  assert.match(refusal.message, /0 股/)
})

s.test('pending tickets block with their ids, and a clean pipeline deletes', () => {
  const refusal = pipelineDeleteRefusal({
    pipelineId: 'PL1',
    pendingTickets: [{ id: 'T1' }, { id: 'T2' }],
  })
  assert.equal(refusal.code, 'PIPELINE_IN_USE')
  assert.match(refusal.message, /T1, T2/)

  assert.equal(pipelineDeleteRefusal({ pipelineId: 'PL1', crew: { id: 'CR1', enabled: false } }), null)
})

await s.run()

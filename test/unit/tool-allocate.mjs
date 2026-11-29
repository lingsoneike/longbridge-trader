import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { allocateDescription, allocateParameters, createAllocateTool } from '../../lib/tools/allocate.js'

const s = suite('tools/allocate')

s.test('every call is refused as human-only', async () => {
  const tool = createAllocateTool({
    humanOnly: () => {
      throw new Error('[HUMAN_ONLY] 资金分配只能由人在面板里做。')
    },
  })
  await assert.rejects(() => tool({ shortWeight: 0.5, longWeight: 0.5 }), /HUMAN_ONLY/)
})

s.test('description and parameters keep the thresholds in the text', () => {
  const description = allocateDescription({ minConfidence: 0.65, targetConfidence: 0.9 })
  assert.match(description, /下限 0\.65，目标 0\.9/)
  assert.match(description, /HUMAN_ONLY/)
  const params = allocateParameters({ minConfidence: 0.65 })
  assert.equal(params.rationale.required, true)
  assert.equal(params.confidence.required, true)
  assert.match(params.confidence.description, /低于 0\.65 直接拒/)
  assert.deepEqual(params.shortFocus.items, { type: 'string' })
})

s.run()

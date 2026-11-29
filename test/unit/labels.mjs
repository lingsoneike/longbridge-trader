// White-box tests for lib/labels.js: pool and pipeline display names.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { pipelineLabel, poolLabelFor } from '../../lib/labels.js'

const s = suite('labels')

s.test('pool labels use POOL_LABEL and the currency', () => {
  assert.equal(poolLabelFor('short', 'HKD'), '短线池（HKD）')
  assert.equal(poolLabelFor('long', 'USD'), '长线池（USD）')
  assert.equal(poolLabelFor('other', 'CNH'), '资金池（CNH）')
})

s.test('pipeline labels carry id, name and pool', () => {
  assert.equal(
    pipelineLabel({ id: 'PL000001', name: '港股半导体', pool: 'long' }),
    'PL000001 港股半导体（长线池）',
  )
  assert.equal(
    pipelineLabel({ id: 'PL000002', name: 'x', pool: 'missing' }),
    'PL000002 x（missing）',
  )
})

await s.run()

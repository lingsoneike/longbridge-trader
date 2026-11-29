import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { allocateInput, allocateClaimed } from '../../lib/allocate-input.js'

const s = suite('allocate-input')

s.test('one-sided weights are refused', () => {
  assert.equal(allocateInput({ shortWeight: 0.6 }).refusal.code, 'BAD_WEIGHT')
  assert.equal(allocateInput({ longWeight: 0.4 }).refusal.code, 'BAD_WEIGHT')
})

s.test('no weights means directives only', () => {
  const out = allocateInput({ shortNote: '只做强势股' })
  assert.equal(out.weights, null)
  assert.deepEqual(out.directives, { short: { note: '只做强势股' } })
})

s.test('both weights become numbers', () => {
  const out = allocateInput({ shortWeight: '0.45', longWeight: 0.55 })
  assert.deepEqual(out.weights, { short: 0.45, long: 0.55 })
  assert.deepEqual(out.directives, {})
})

s.test('directive fields keep their types and sides', () => {
  const out = allocateInput({
    shortFocus: ['700.HK'],
    shortMaxPositions: 3,
    longMaxPositions: 0,
    longNote: '久期短一点',
  })
  assert.deepEqual(out.directives.short, { focus: ['700.HK'], maxNewPositions: 3 })
  assert.deepEqual(out.directives.long, { maxNewPositions: 0, note: '久期短一点' })
})

s.test('claim falls back to the floor only when unusable', () => {
  assert.equal(allocateClaimed(0.8, 0.65), 0.8)
  assert.equal(allocateClaimed(0, 0.65), 0.65)
  assert.equal(allocateClaimed('x', 0.65), 0.65)
  assert.equal(allocateClaimed(undefined, 0.65), 0.65)
})

await s.run()

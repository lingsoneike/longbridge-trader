import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { learningView } from '../../lib/learning-view.js'

const s = suite('learning-view')
const model = { label: 'evidence-v1', generation: 3, source: 'fit' }
const usable = [{ win: true }, { win: false }, { win: true }]

s.test('summarises samples and readiness', () => {
  const view = learningView({
    model,
    usableSamples: usable,
    strongSamples: usable.slice(0, 2),
    minSamples: 2,
    minHoldout: 1,
  })
  assert.equal(view.samples, 3)
  assert.equal(view.strong, 2)
  assert.equal(view.weak, 1)
  assert.equal(view.wins, 1)
  assert.equal(view.ready, true)
  assert.equal(view.generation, 3)
})

s.test('a model without generation reads as generation 0 and not ready', () => {
  const view = learningView({ model: { label: 'x', source: 'default' }, minSamples: 5, minHoldout: 2 })
  assert.equal(view.generation, 0)
  assert.equal(view.samples, 0)
  assert.equal(view.ready, false)
  assert.equal(view.last, null)
})

s.test('the last history entry keeps a note or defaults to empty', () => {
  const withNote = learningView({
    model,
    minSamples: 1,
    minHoldout: 1,
    lastHistory: { action: 'apply', at: '2026-11-29T00:00:00Z', generation: 4, note: 'ok' },
  })
  assert.deepEqual(withNote.last, {
    action: 'apply',
    at: '2026-11-29T00:00:00Z',
    generation: 4,
    note: 'ok',
  })
  const noNote = learningView({
    model,
    minSamples: 1,
    minHoldout: 1,
    lastHistory: { action: 'revert', at: 'x', generation: 2 },
  })
  assert.equal(noNote.last.note, '')
})

await s.run()

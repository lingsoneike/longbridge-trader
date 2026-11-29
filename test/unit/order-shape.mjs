// White-box tests for lib/order-shape.js: cancel shape and quota release.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { cancelShape, releaseUnfilledNotional } from '../../lib/order-shape.js'

const s = suite('order-shape')

s.test('cancelShape: full, partial, unfilled and over-filled orders', () => {
  assert.deepEqual(cancelShape({ quantity: 100, filledQuantity: 40 }), { canceled: true, filled: 40, remaining: 60 })
  assert.deepEqual(cancelShape({ quantity: 100, filledQuantity: 0 }), { canceled: true, filled: 0, remaining: 100 })
  assert.deepEqual(cancelShape({ quantity: 100 }), { canceled: true, filled: 0, remaining: 100 })
  assert.deepEqual(cancelShape({ quantity: 100, filledQuantity: 100 }), { canceled: true, filled: 100, remaining: 0 })
  assert.deepEqual(cancelShape({ quantity: 100, filledQuantity: 120 }), { canceled: true, filled: 120, remaining: 0 })
})

s.test('cancelShape: missing order is a zero fill, not a crash', () => {
  assert.deepEqual(cancelShape(null), { canceled: true, filled: 0, remaining: 0 })
  assert.deepEqual(cancelShape(undefined), { canceled: true, filled: 0, remaining: 0 })
})

s.test('releaseUnfilledNotional: a full cancel gives back the whole notional', () => {
  const calls = []
  const released = releaseUnfilledNotional(
    { quantity: 100, notional: 40000, currency: 'HKD', pipeline: 'PL1' },
    0,
    { unbumpDaily: (...args) => calls.push(['daily', ...args]), unbumpPipelineDaily: (...args) => calls.push(['pipeline', ...args]) },
  )
  assert.equal(released, 40000)
  assert.deepEqual(calls, [
    ['daily', 40000, 'HKD'],
    ['pipeline', 'PL1', 40000, 'HKD'],
  ])
})

s.test('releaseUnfilledNotional: a partial fill keeps its share and releases the rest', () => {
  const calls = []
  const released = releaseUnfilledNotional(
    { quantity: 100, notional: 40000, currency: 'HKD' },
    40,
    { unbumpDaily: (...args) => calls.push(args) },
  )
  assert.equal(released, 24000)
  assert.deepEqual(calls, [[24000, 'HKD']])
})

s.test('releaseUnfilledNotional: no fill means the full planned notional is released', () => {
  assert.equal(releaseUnfilledNotional({ quantity: 100, notional: 40000 }, 0), 40000)
  assert.equal(releaseUnfilledNotional({ quantity: 100, notional: 40000 }, null), 40000)
})

s.test('releaseUnfilledNotional: nothing to release when the order is invalid or fully filled', () => {
  const calls = []
  const hooks = { unbumpDaily: (...args) => calls.push(args), unbumpPipelineDaily: (...args) => calls.push(args) }
  assert.equal(releaseUnfilledNotional(null, 0, hooks), 0)
  assert.equal(releaseUnfilledNotional({ quantity: 0, notional: 40000 }, 0, hooks), 0)
  assert.equal(releaseUnfilledNotional({ quantity: 100, notional: 0 }, 0, hooks), 0)
  assert.equal(releaseUnfilledNotional({ quantity: 100, notional: 40000 }, 100, hooks), 0)
  assert.equal(releaseUnfilledNotional({ quantity: 100, notional: 40000 }, 120, hooks), 0)
  assert.deepEqual(calls, [])
})

s.test('releaseUnfilledNotional: hooks are optional so the maths stays pure', () => {
  assert.equal(releaseUnfilledNotional({ quantity: 100, notional: 40000, pipeline: 'PL1' }, 0), 40000)
})

await s.run()

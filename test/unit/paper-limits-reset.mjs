import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { resetPaperCounters } from '../../lib/paper-limits-reset.js'

const s = suite('paper-limits-reset')

function state() {
  return {
    persisted: {
      daily: { byCurrency: { HKD: { count: 2, notional: 2000 } } },
      paperDaily: { byCurrency: { HKD: { count: 1, notional: 700 } } },
      pipelineDaily: { byPipeline: { PL1: { HKD: { count: 1, notional: 700 } } } },
      paperPipelineDaily: { byPipeline: { PL1: { HKD: { count: 1, notional: 700 } } } },
    },
    recentOrders: [{ fingerprint: 'a' }, { fingerprint: 'b' }],
  }
}

s.test('a successful reset clears only the paper counters', () => {
  const { persisted, recentOrders } = state()
  const result = resetPaperCounters({ persisted, recentOrders, persistState: () => true })
  assert.equal(result.ok, true)
  assert.deepEqual(persisted.paperDaily, { byCurrency: {} })
  assert.deepEqual(persisted.paperPipelineDaily, { byPipeline: {} })
  assert.equal(recentOrders.length, 0)
  assert.deepEqual(persisted.daily, { byCurrency: { HKD: { count: 2, notional: 2000 } } })
  assert.deepEqual(persisted.pipelineDaily, { byPipeline: { PL1: { HKD: { count: 1, notional: 700 } } } })
  assert.equal(result.previous.recentOrders.length, 2)
})

s.test('a failed write restores the counters and the dedupe window', () => {
  const { persisted, recentOrders } = state()
  const result = resetPaperCounters({ persisted, recentOrders, persistState: () => false })
  assert.equal(result.ok, false)
  assert.deepEqual(persisted.paperDaily, { byCurrency: { HKD: { count: 1, notional: 700 } } })
  assert.deepEqual(persisted.paperPipelineDaily, { byPipeline: { PL1: { HKD: { count: 1, notional: 700 } } } })
  assert.deepEqual(recentOrders, [{ fingerprint: 'a' }, { fingerprint: 'b' }])
})

s.test('a missing recent-orders list does not break the reset', () => {
  const { persisted } = state()
  const result = resetPaperCounters({ persisted, recentOrders: null, persistState: () => true })
  assert.equal(result.ok, true)
})

await s.run()

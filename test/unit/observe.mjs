import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createObserveTool } from '../../lib/tools/observe.js'

const NOW = 1_800_000_000_000
const base = () => ({
  effectiveMode: () => 'paper',
  startedAt: NOW - 65_000,
  now: () => NOW,
  reconcile: () => ({ checked: true, revision: 3, unknown: 1, lastError: null }),
  unresolvedIntents: () => 2,
  locks: () => [{ venue: 'local', scope: 'global', code: 'STOPLOSS_GUARD', until: NOW + 60_000, reason: '3 笔亏损' }],
  watchdog: () => ({ circuit: null, lastError: null, lastRunAt: NOW - 5_000 }),
  audit: () => ({ sinceBoot: { calls: 12, errors: 1, slow: 0 }, recent: () => [{ seq: 12, at: new Date(NOW - 1_000).toISOString(), tool: 'lb_quote', ok: true, ms: 12 }] }),
  learning: { samples: [{ win: true }], generation: 2, history: [{ generation: 2, metrics: { brier: 0.2 } }] },
  currentModel: () => ({ label: 'fitted-v2', capSpan: 0.42 }),
  fitSamples: (samples) => ({ usable: samples, weak: 0 }),
  settings: { watchdog: { enabled: true } },
  bootId: () => 'boot-1',
})

const s = suite('unit-observe')

s.test('health text names the mode, locks and boot counters', async () => {
  const tool = createObserveTool(base())
  const text = await tool({})
  assert.match(text, /mode=paper/)
  assert.match(text, /STOPLOSS_GUARD|3 笔亏损/)
  assert.match(text, /12 次/)
})

s.test('json health carries schema, bootId and structured locks', async () => {
  const tool = createObserveTool(base())
  const payload = JSON.parse(await tool({ format: 'json' }))
  assert.equal(payload.ok, true)
  assert.equal(payload.view, 'health')
  assert.equal(payload.bootId, 'boot-1')
  assert.equal(payload.schemaVersion, 1)
  assert.equal(payload.data.mode, 'paper')
  assert.equal(payload.data.reconcile.revision, 3)
  assert.deepEqual(payload.data.locks, [{ venue: 'local', scope: 'global', code: 'STOPLOSS_GUARD', until: NOW + 60_000 }])
})

s.test('json events expose a monotonic cursor', async () => {
  const deps = base()
  deps.audit = () => ({
    sinceBoot: { calls: 1, errors: 0, slow: 0 },
    recent: () => [
      { seq: 7, at: new Date(NOW - 2_000).toISOString(), tool: 'lb_status', ok: true, ms: 3 },
      { seq: 8, at: new Date(NOW - 1_000).toISOString(), tool: 'lb_quote', ok: false, code: 'QUOTE_FAILED', ms: 4 },
    ],
  })
  const tool = createObserveTool(deps)
  const payload = JSON.parse(await tool({ view: 'events', format: 'json', since: 7 }))
  assert.equal(payload.data.events.length, 1)
  assert.equal(payload.data.events[0].seq, 8)
  assert.equal(payload.data.nextCursor, 8)
})

s.test('json learning reports the model generation and cap span', async () => {
  const tool = createObserveTool(base())
  const payload = JSON.parse(await tool({ view: 'learning', format: 'json' }))
  assert.equal(payload.data.samples, 1)
  assert.equal(payload.data.generation, 2)
  assert.equal(payload.data.capSpan, 0.42)
})

s.test('an unknown view is refused in both formats', async () => {
  const tool = createObserveTool(base())
  await assert.rejects(() => tool({ view: 'nope' }), /view 只能是/)
  await assert.rejects(() => tool({ view: 'nope', format: 'json' }), /view 只能是/)
})

await s.run()

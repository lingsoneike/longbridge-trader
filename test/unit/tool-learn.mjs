import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createLearnTool } from '../../lib/tools/learn.js'

const s = suite('tools/learn')

function make(overrides = {}) {
  const audits = []
  const calls = []
  const learning = {
    generation: 3,
    samples: [
      { win: true, source: 'filing', symbol: '700.HK' },
      { win: false, source: 'filing', symbol: '700.HK' },
      { source: 'media', symbol: '700.HK' },
    ],
    history: [{ generation: 2, note: 'prev' }, { generation: 3, note: 'now' }],
  }
  const tool = createLearnTool({
    currentModel: () => ({ span: 0.2 }),
    learning,
    learningReport: {
      statusText: (input) => {
        calls.push(['status', input])
        return `samples ${input.samples.length} usable filing ${input.usableBySource('filing')} latest ${input.latest.generation}`
      },
      evaluateText: (result, meta) => `eval ${result.ok} total ${meta.samplesTotal}`,
      applyText: (model, evaluation, applied) => `applied ${model.generation} note ${applied.entry.note}`,
      revertText: (model, reverted) => `reverted ${model.generation} ${reverted.entry.note}`,
      historyText: (history) => `history ${history.length}`,
    },
    fitSamples: (samples) => samples.filter((x) => x.win === true || x.win === false),
    recordForecastSamples: () => calls.push(['record']),
    evaluateLearning: () => ({ ok: true, message: '' }),
    applyModel: (model, evaluation, opts) => {
      model.generation += 1
      return { ok: true, entry: { note: opts.note || 'auto', metrics: { brier: 0.1 } } }
    },
    persistLearning: () => true,
    revertModel: (model) => {
      model.generation -= 1
      return { ok: true, entry: { note: 'rollback' } }
    },
    audit: (file, entry) => audits.push(entry),
    auditFile: '/tmp/audit.jsonl',
    learningFile: '/tmp/learning.json',
    ...overrides,
  })
  return { tool, learning, audits, calls }
}

s.test('status prints samples, usable-by-source and the newest history entry', async () => {
  const { tool } = make()
  assert.equal(await tool({}), 'samples 3 usable filing 2 latest 3')
})

s.test('evaluate judges existing samples without importing new ones', async () => {
  const { tool, calls } = make()
  assert.equal(await tool({ action: 'evaluate' }), 'eval true total 3')
  assert.deepEqual(calls, [], 'evaluate must not append settled forecasts')
})

s.test('apply audits the new generation and truncates the note', async () => {
  const { tool, audits, learning } = make()
  const longNote = 'x'.repeat(300)
  assert.match(await tool({ action: 'apply', note: longNote }), /applied 4 note x{300}/)
  assert.equal(learning.generation, 4)
  assert.equal(audits.length, 1)
  assert.equal(audits[0].event, 'learning.applied')
  assert.equal(audits[0].generation, 4)
  assert.equal(audits[0].note.length, 200)
})

s.test('apply refuses when the walk-forward check failed', async () => {
  const { tool, audits } = make({ evaluateLearning: () => ({ ok: false, reason: 'holdout worse' }) })
  await assert.rejects(() => tool({ action: 'apply' }), /\[LEARNING_HOLD\] holdout worse/)
  assert.equal(audits.length, 0)
})

s.test('a failed apply write rolls the model back', async () => {
  const { tool, learning } = make({ persistLearning: () => false })
  const before = JSON.parse(JSON.stringify(learning))
  await assert.rejects(() => tool({ action: 'apply' }), /SAVE_FAILED/)
  assert.deepEqual(learning, before)
})

s.test('revert audits and a failed write rolls back', async () => {
  const ok = make()
  assert.match(await ok.tool({ action: 'revert' }), /reverted 2 rollback/)
  assert.equal(ok.audits[0].event, 'learning.reverted')

  const bad = make({ persistLearning: () => false })
  const before = JSON.parse(JSON.stringify(bad.learning))
  await assert.rejects(() => bad.tool({ action: 'revert' }), /SAVE_FAILED/)
  assert.deepEqual(bad.learning, before)
})

s.test('unknown action is refused and history prints entries', async () => {
  const { tool } = make()
  await assert.rejects(() => tool({ action: 'promote' }), /action 只能是 status/)
  assert.equal(await tool({ action: 'history' }), 'history 2')
})

s.run()

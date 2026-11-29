import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createExecPregate } from '../../lib/exec-pregate.js'

const pipeline = { id: 'PL000001', name: '港股半导体', pool: 'long', enabled: true }
const ok = (over = {}) => ({
  pipelines: [pipeline],
  pipelineById: (list, id) => (Array.isArray(list) && list.find((row) => row.id === id)) || null,
  pipelineLabel: () => 'PL000001 港股半导体（长线池）',
  pipelineCheck: () => ({ ok: true }),
  effectiveMode: () => 'paper',
  ...over,
})
const pending = { pipeline: pipeline.id, fields: { symbol: '700.HK', side: 'Buy', quantity: 100 } }

const s = suite('exec-pregate')
s.test('createExecPregate needs its collaborators', () => {
  assert.throws(() => createExecPregate({}), /pipelineById/)
})

s.test('a ticket without a pipeline passes the pipeline gates', () => {
  const pre = createExecPregate(ok())
  assert.equal(pre({ pending: { ...pending, pipeline: null }, ticketId: 'T1', quote: {}, liveLike: false, riskReducing: false, mode: 'paper' }), true)
})

s.test('a deleted pipeline refuses with PIPELINE_UNKNOWN', () => {
  const pre = createExecPregate(ok({ pipelineById: () => null }))
  assert.throws(() => pre({ pending, ticketId: 'T1', quote: {}, liveLike: false, riskReducing: false, mode: 'paper' }), /\[PIPELINE_UNKNOWN\] 票据绑定的管线 PL000001/)
})

s.test('a disabled pipeline refuses with its label', () => {
  const pre = createExecPregate(ok({ pipelineById: () => ({ ...pipeline, enabled: false }) }))
  assert.throws(() => pre({ pending, ticketId: 'T1', quote: {}, liveLike: false, riskReducing: false, mode: 'paper' }), /\[PIPELINE_DISABLED\] 管线 PL000001 港股半导体/)
})

s.test('a pipeline check failure carries the check code and the live/paper mode', () => {
  const modes = []
  const pre = createExecPregate(
    ok({
      pipelineCheck: (pipe, fields, quote, ticketId, mode, reduceRisk) => {
        modes.push({ mode, reduceRisk })
        return { ok: false, code: 'PIPELINE_SYMBOL', message: '标的不在白名单。' }
      },
    }),
  )
  assert.throws(() => pre({ pending, ticketId: 'T7', quote: {}, liveLike: true, riskReducing: true, mode: 'live' }), /\[PIPELINE_SYMBOL\]/)
  assert.deepEqual(modes, [{ mode: 'live', reduceRisk: true }])
})

s.test('a mode switch during the slow checks refuses with both modes named', () => {
  const pre = createExecPregate(ok({ effectiveMode: () => 'paper' }))
  assert.throws(
    () => pre({ pending, ticketId: 'T1', quote: {}, liveLike: false, riskReducing: false, mode: 'live' }),
    /\[MODE_CHANGED\] 执行过程中交易模式从 live 变成了 paper/,
  )
})

await s.run()

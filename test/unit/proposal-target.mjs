import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { resolveProposalTarget } from '../../lib/proposal-target.js'

const s = suite('proposal-target')

const pipelines = [
  { id: 'PL1', name: '港股', pool: 'long', enabled: true, crewRequired: true, direction: { label: '港股' } },
  { id: 'PL2', name: '短线', pool: 'short', enabled: false, crewRequired: false, direction: { label: '港股' } },
]
const pipelineById = (list, id) => list.find((row) => row.id === id) || null
const pipelineLabel = (row) => `${row.id} ${row.name}`
const POOL_LABEL = { long: '长线池', short: '短线池' }
const crews = { items: [{ id: 'CR1', pipeline: 'PL1', token: 'good', enabled: true }] }
const crewScope = (state, { token, pipeline, crewRequired }) => {
  const crew = state.items.find((row) => row.token === token)
  if (!crew) return crewRequired ? { ok: false, code: 'CREW_REQUIRED', message: '这条管线有团队，必须带凭证。' } : { ok: true, crew: null }
  if (pipeline && crew.pipeline !== pipeline) return { ok: false, code: 'CREW_SCOPE', message: '凭证只对一条管线有效。' }
  return { ok: true, crew, pipeline: crew.pipeline }
}
const base = (overrides = {}) => ({ role: 'long', pipelines, crews, crewScope, pipelineById, pipelineLabel, POOL_LABEL, ...overrides })

s.test('an explicit pipeline id wins and returns the crew scope result', () => {
  const got = resolveProposalTarget(base({ pipelineId: 'pl1', crewToken: 'good' }))
  assert.equal(got.pipeline.id, 'PL1')
  assert.equal(got.crewCheck.crew.id, 'CR1')
})

s.test('a crew token resolves the pipeline when no id was given', () => {
  const got = resolveProposalTarget(base({ crewToken: 'good' }))
  assert.equal(got.pipelineId, 'PL1')
})

s.test('missing / unknown / disabled pipelines are refused with their codes', () => {
  assert.throws(() => resolveProposalTarget(base({})), /\[PIPELINE_REQUIRED\]/)
  assert.throws(() => resolveProposalTarget(base({ pipelineId: 'PL9', crewToken: 'good' })), /\[PIPELINE_UNKNOWN\] 没有管线 PL9/)
  assert.throws(() => resolveProposalTarget(base({ role: 'short', pipelineId: 'PL2' })), /\[PIPELINE_DISABLED\]/)
})

s.test('the pool must match the role and a team pipeline needs its token', () => {
  assert.throws(() => resolveProposalTarget(base({ role: 'short', pipelineId: 'PL1', crewToken: 'good' })), /\[PIPELINE_POOL_MISMATCH\]/)
  assert.throws(() => resolveProposalTarget(base({ pipelineId: 'PL1' })), /\[CREW_REQUIRED\]/)
  assert.throws(() => resolveProposalTarget(base({ pipelineId: 'PL1', crewToken: 'bad' })), /\[CREW_REQUIRED\]/)
})

await s.run()

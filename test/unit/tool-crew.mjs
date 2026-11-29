import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createCrewTool } from '../../lib/tools/crew.js'

const NL = '\n'
const table = (rows) => rows.map((row) => row.join(' | ')).join(NL)

function harness({ pipelines = [], crews = [], pipelineCrew = null, openResult = null, persistFlag = true } = {}) {
  const calls = { audits: [], saved: [], required: [], briefs: [] }
  const tool = createCrewTool({
    pipelines: { items: pipelines },
    crews: { items: crews },
    humanOnly: () => {
      throw new Error('[HUMAN_ONLY] 请人在面板里操作。')
    },
    crewByExactToken: (token) => crews.find((item) => item.token === token) || null,
    pipelineById: (state, id) => state.items.find((item) => item.id === id) || null,
    pipelineCrew: () => pipelineCrew,
    openCrew: () => {
      if (openResult) return openResult
      return { ok: true, created: true, reopened: false, crew: { id: 'CR000002', token: 'new-token', pipeline: 'PL000002', roles: ['short'], enabled: true } }
    },
    setCrewRequired: (pipeline, value) => {
      calls.required.push([pipeline.id, value])
      return persistFlag
    },
    saveOrThrow: (label, value) => calls.saved.push([label, value]),
    persistCrews: () => ({ items: crews }),
    crewBrief: (crew, pipeline, opts) => {
      calls.briefs.push([crew.id, pipeline.id, opts.poolLabel])
      return `BRIEF ${crew.id} ${pipeline.id}`
    },
    poolLabel: { short: '短线池', long: '长线池' },
    audit: (file, entry) => calls.audits.push([file, entry]),
    auditFile: '/tmp/audit.jsonl',
    ts: (value) => `T${value}`,
    table,
    NL,
  })
  return { tool, calls }
}

const s = suite('tool-crew')

s.test('rotate, close and remove are human-only', async () => {
  const h = harness()
  for (const action of ['rotate', 'close', 'remove']) {
    await assert.rejects(() => h.tool({ action, crew: 'x' }), /HUMAN_ONLY/)
  }
})

s.test('an empty team list explains how to open one', async () => {
  const h = harness()
  const text = await h.tool({ action: 'list' })
  assert.match(text, /还没有团队。/)
  assert.match(text, /lb_crew action=open pipeline=PL000001/)
})

s.test('list shows orphaned pipelines and closed teams', async () => {
  const h = harness({
    pipelines: [{ id: 'PL000002', name: '债券', pool: 'long' }],
    crews: [
      { id: 'CR000001', pipeline: 'PL000001', roles: ['short', 'risk'], enabled: true, updatedAt: 5 },
      { id: 'CR000002', pipeline: 'PL000002', roles: ['long'], enabled: false, updatedAt: 6 },
    ],
  })
  const text = await h.tool({ action: 'status' })
  assert.match(text, /CR000001 \| PL000001（管线已删除） \| short\/risk \| 启用 \| T5/)
  assert.match(text, /CR000002 \| PL000002 债券 \| long \| 已关闭 \| T6/)
  assert.match(text, /下单必须带 crew 凭证/)
})

s.test('open refuses unknown pipelines and existing teams with another token', async () => {
  const h = harness()
  await assert.rejects(() => h.tool({ action: 'open', pipeline: 'PL9' }), /\[PIPELINE_UNKNOWN\] 没有管线 PL9/)
  const h2 = harness({
    pipelines: [{ id: 'PL000002', name: '港股', pool: 'short' }],
    pipelineCrew: { id: 'CR000001', token: 'secret', enabled: true },
  })
  await assert.rejects(() => h2.tool({ action: 'open', pipeline: 'PL000002' }), /\[CREW_EXISTS\] 管线 PL000002 已经有团队 CR000001/)
})

s.test('open creates a team, marks the pipeline and audits it', async () => {
  const h = harness({ pipelines: [{ id: 'PL000002', name: '港股', pool: 'short' }] })
  const text = await h.tool({ action: 'open', pipeline: 'pl000002', name: '半导体' })
  assert.match(text, /已给管线 PL000002（港股）开了团队 CR000002/)
  assert.match(text, /BRIEF CR000002 PL000002/)
  assert.deepEqual(h.calls.required, [['PL000002', true]])
  assert.equal(h.calls.saved[0][0], '团队')
  assert.equal(h.calls.audits[0][1].event, 'crew.opened')
})

s.test('a failed pipeline flag write is fatal and reported', async () => {
  const h = harness({ pipelines: [{ id: 'PL000002', name: '港股', pool: 'short' }], persistFlag: false })
  await assert.rejects(() => h.tool({ action: 'open', pipeline: 'PL000002' }), /\[PERSIST_FAILED\] 管线 PL000002/)
})

s.test('prompt requires the exact token, rejects closed teams and returns the brief', async () => {
  const crews = [
    { id: 'CR1', pipeline: 'PL1', token: 'live', enabled: true, roles: ['short'] },
    { id: 'CR2', pipeline: 'PL1', token: 'dead', enabled: false, roles: ['short'] },
  ]
  const h = harness({
    pipelines: [{ id: 'PL1', name: '港股', pool: 'short' }],
    crews,
    pipelineCrew: { id: 'CR1', token: 'live', enabled: true },
  })
  await assert.rejects(() => h.tool({ action: 'prompt' }), /\[CREW_REQUIRED\] 看提示词要出示团队凭证/)
  await assert.rejects(() => h.tool({ action: 'prompt', crew: 'dead' }), /\[CREW_CLOSED\]/)
  const text = await h.tool({ action: 'prompt', crew: 'live' })
  assert.match(text, /团队 CR1（启用）的提示词：/)
  assert.match(text, /BRIEF CR1 PL1/)
})

s.test('an unknown action with a valid token is BAD_ACTION', async () => {
  const h = harness({
    pipelines: [{ id: 'PL1', name: '港股', pool: 'short' }],
    crews: [{ id: 'CR1', pipeline: 'PL1', token: 'ok', enabled: true, roles: ['short'] }],
  })
  await assert.rejects(() => h.tool({ action: 'promote', crew: 'ok' }), /\[BAD_ACTION\]/)
})

await s.run()

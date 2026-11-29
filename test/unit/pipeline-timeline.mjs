import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { pipelineTimeline } from '../../lib/pipeline-timeline.js'

const s = suite('pipelineTimeline')

const decisions = [
  { at: '2026-11-26T02:00:00.000Z', action: 'create', before: null, after: { name: '港股半导体' }, note: '开线' },
  { at: '2026-11-27T02:00:00.000Z', action: 'update', before: { theme: 'a' }, after: { theme: 'b' } },
]
const auditRows = [
  { ts: '2026-11-28T02:00:00.000Z', event: 'crew.opened', crewId: 'CR000001', via: 'panel' },
  { ts: '2026-11-25T02:00:00.000Z', event: 'crew.closed', crewId: 'CR000001', via: 'tool' },
  { ts: '2026-11-28T03:00:00.000Z', event: 'protection.open' },
  { ts: '2026-11-28T04:00:00.000Z', event: 'crew.rotated' },
]

s.test('merges decisions and crew events newest first', () => {
  const rows = pipelineTimeline({ decisions, auditRows })
  assert.equal(rows.length, 5)
  assert.deepEqual(
    rows.map((row) => row.at),
    [
      '2026-11-28T04:00:00.000Z',
      '2026-11-28T02:00:00.000Z',
      '2026-11-27T02:00:00.000Z',
      '2026-11-26T02:00:00.000Z',
      '2026-11-25T02:00:00.000Z',
    ],
  )
})

s.test('labels edit actions and keeps the before/after summary', () => {
  const rows = pipelineTimeline({ decisions })
  const update = rows.find((row) => row.action === 'update')
  assert.equal(update.label, '调整')
  assert.equal(update.kind, 'pipeline')
  assert.equal(Array.isArray(update.changes), true)
  assert.equal(update.by, '人（面板/工具）')
})

s.test('labels crew events and skips unrelated audit rows', () => {
  const rows = pipelineTimeline({ auditRows })
  assert.equal(rows.length, 3)
  assert.equal(rows.find((row) => row.action === 'opened').label, '开团队')
  assert.equal(rows.find((row) => row.action === 'rotated').label, '轮换凭证')
  assert.equal(rows.find((row) => row.action === 'opened').by, '人（面板）')
  assert.equal(rows.find((row) => row.action === 'closed').by, '人（工具）')
  assert.equal(rows.some((row) => row.action === 'protection.open'), false)
})

s.test('honours limit and tolerates missing timestamps', () => {
  const rows = pipelineTimeline({
    decisions: [{ action: 'create' }, ...decisions],
    auditRows: [{ event: 'crew.opened' }],
    limit: 2,
  })
  assert.equal(rows.length, 2)
  assert.equal(rows.every((row) => typeof row.at === 'string' || row.at === null), true)
})

await s.run()

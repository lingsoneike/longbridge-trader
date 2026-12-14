import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as settle, setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { createKnowledgeReferences } from '../../lib/team/knowledge-references.js'
import { createKnowledgeStore } from '../../lib/team/knowledge-store.js'
import { createResearchDrafts } from '../../lib/team/research-drafts.js'
import { createTimedResearch } from '../../lib/team/timed-research.js'
import { recordResearchStop, researchStopped } from '../../lib/team/research-stop.js'

const pipeline = 'PL000001'
const mode = 'paper'
const dto = { symbol: '700.HK', thesis: 'Research only', confidence: 0.3 }
const output = JSON.stringify(dto)

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lbt-timed-research-'))
  const dbPath = join(dir, 'claims.sqlite')
  const knowledge = join(dir, 'knowledge.sqlite')
  const db = new DatabaseSync(knowledge)
  t.after(() => { db.close(); rmSync(dir, { force: true, recursive: true }) })
  createKnowledgeStore(db)
  createKnowledgeReferences(db)
  let now = 1_000
  let elapsed = 0
  const slotMs = 1_100
  const drafts = createResearchDrafts(db, { now: () => now,
    resolve: () => ({ team: 'CR000001', scopeVersion: 'v1', symbols: [dto.symbol] }),
  })
  const timers = []
  const armable = (runWorker, overrides = {}) => createTimedResearch({
    drafts, dbPath, taskId: 'test-slot', slotMs, maxLagMs: 200, pipeline, mode, runWorker,
    now: () => now, monotonicNow: () => elapsed,
    schedule: (after, wake) => { timers.push({ after, wake }) }, ...overrides,
  })
  return {
    drafts, dbPath, armable, timers,
    advance(delta) { now += delta; elapsed += delta },
    revoke() {
      const writer = new DatabaseSync(knowledge)
      try { createKnowledgeReferences(writer).withSourceChange(pipeline, () => true) }
      finally { writer.close() }
    },
    pending() { return drafts.list(pipeline, mode).drafts.map(row => ({ ...row })) },
    grants() { return db.prepare('SELECT COUNT(*) AS count FROM research_draft_runs').get().count },
  }
}

test('only a private durable claim conveys one attempt, with no authority passed to the worker', async t => {
  const f = fixture(t)
  let runs = 0
  const callback = ({ signal, ensureCurrent, ...scope }) => {
    assert.equal(++runs, 1)
    const claim = new DatabaseSync(f.dbPath, { readOnly: true })
    try { assert.equal(claim.prepare('SELECT COUNT(*) AS count FROM one_shot_claim').get().count, 1) }
    finally { claim.close() }
    assert.deepEqual(Object.keys(scope).sort(), ['mode', 'pipeline', 'runId'])
    assert.equal(signal.aborted, false)
    assert.equal(f.grants(), 1)
    assert.deepEqual(f.pending(), [])
    ensureCurrent()
    return output
  }
  const first = f.armable(callback)
  const duplicate = f.armable(callback)
  assert.deepEqual(Object.keys(first).sort(), ['arm', 'outcome', 'state', 'stop'])
  assert.deepEqual(f.timers, [])
  assert.equal(existsSync(f.dbPath), false)
  assert.equal(first.arm(), true)
  assert.equal(first.arm(), false)
  assert.equal(duplicate.arm(), true)
  assert.equal(f.grants(), 0)
  f.advance(100)
  f.timers[0].wake()
  f.timers[0].wake()
  f.timers[1].wake()
  await settle()
  assert.equal(duplicate.state, 'duplicate')
  assert.equal(first.state, 'dispatched')
  assert.equal(first.outcome.status, 'pending')
  assert.deepEqual(f.pending(), [{ runId: first.outcome.runId, ...dto }])
})

test('another armed host checks the exact durable veto after claiming and before authorization', async t=>{
  const f=fixture(t)
  const plan={taskId:'test-slot',slotMs:1100,pipeline,mode}
  let calls=0
  const timer=f.armable(()=>{calls++;return output})
  assert(timer.arm())
  recordResearchStop(f.dbPath,plan,false)
  assert.equal(researchStopped(f.dbPath,plan),true)
  for(const change of [{taskId:'other'},{slotMs:1101},{mode:'broker-paper'},{pipeline:'PL000002'}]) {
    assert.equal(researchStopped(f.dbPath,{...plan,...change}),false)
  }
  f.advance(100)
  f.timers[0].wake()
  await settle()
  assert.equal(timer.outcome.code,'RESEARCH_STOPPED')
  assert.equal(calls,0)
  assert.equal(f.grants(),0)
  assert.throws(()=>recordResearchStop(f.dbPath,{...plan,mode:'broker-paper'},false),/STOP_UNCONFIRMED/)
})

test('scope drift before the slot consumes the claim without launching the worker', async t => {
  const f = fixture(t)
  let runs = 0
  const run = f.armable(() => { runs++; return output })
  assert(run.arm())
  f.revoke()
  f.advance(100)
  f.timers[0].wake()
  await settle()
  assert.equal(run.state, 'failed')
  assert.equal(run.outcome.code, 'RESEARCH_SCOPE_CHANGED')
  assert.equal(runs, 0)
  assert.equal(f.grants(), 0)
  assert.equal(existsSync(f.dbPath), true)
})

test('scope drift during work blocks checkpoints and the final transaction even if the worker ignores it', async t => {
  const f = fixture(t)
  const run = f.armable(({ ensureCurrent }) => {
    f.revoke()
    assert.throws(ensureCurrent, { code: 'RESEARCH_SCOPE_CHANGED' })
    return output
  })
  assert(run.arm())
  f.advance(100)
  f.timers[0].wake()
  await settle()
  assert.equal(run.outcome.code, 'RESEARCH_SCOPE_CHANGED')
  assert.deepEqual(f.pending(), [])
})

test('stopping before or during dispatch prevents any late draft', async t => {
  const f = fixture(t)
  const early = f.armable(() => assert.fail('stopped timer dispatched'))
  assert(early.arm())
  assert(early.stop())
  f.advance(100)
  f.timers[0].wake()
  assert.equal(early.state, 'cancelled')
  assert.equal(existsSync(f.dbPath), false)
  const response = Promise.withResolvers()
  let workerSignal
  const late = f.armable(({ signal }) => { workerSignal = signal; return response.promise })
  assert(late.arm())
  f.timers[1].wake()
  await settle()
  assert(late.stop())
  assert.equal(workerSignal.aborted, true)
  response.resolve(output)
  await settle()
  assert.equal(late.outcome.code, 'RESEARCH_STOPPED')
  assert.deepEqual(f.pending(), [])
})

test('timeouts consume the attempt; late worker completion has no effect', async t => {
  const f = fixture(t)
  const response = Promise.withResolvers()
  let workerSignal
  const run = f.armable(({ signal }) => { workerSignal = signal; return response.promise }, { runBudgetMs: 10 })
  assert(run.arm())
  f.advance(100)
  f.timers[0].wake()
  await delay(30)
  assert.equal(workerSignal.aborted, true)
  response.resolve(output)
  await settle()
  assert.equal(run.outcome.code, 'RESEARCH_DEADLINE')
  assert.deepEqual(f.pending(), [])
  assert.equal(f.grants(), 1)
  assert.equal(run.arm(), false)
})

test('worker output is bounded before parsing and cannot contain trading fields', async t => {
  const f = fixture(t)
  const invalid = ['x'.repeat(4097), JSON.stringify({ ...dto, side: 'Buy', price: 10 })]
  const runs = invalid.map((value, i) => f.armable(() => value, { taskId: `invalid:${i}` }))
  for (const run of runs) assert(run.arm())
  f.advance(100)
  for (const timer of f.timers) timer.wake()
  await settle()
  for (const run of runs) assert.equal(run.outcome.code, 'RESEARCH_DRAFT_INVALID')
  assert.deepEqual(f.pending(), [])
})

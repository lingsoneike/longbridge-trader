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

test('release drift in a queued microtask after the worker returns blocks the final write', async t => {
  const f = fixture(t)
  let current = true, checks = 0
  const run = f.armable((request, decide) => {
    assert.equal(Object.hasOwn(request,'beforeRecord'),false)
    decide('no-trade')
    queueMicrotask(() => { current = false })
    return output
  }, { beforeRecord() {
    checks++
    if (!current) throw Object.assign(new Error(), { code:'RESEARCH_RELEASE_UNAVAILABLE' })
  } })
  assert(run.arm())
  f.advance(100)
  f.timers[0].wake()
  await settle()
  assert.equal(run.outcome.code,'RESEARCH_RELEASE_UNAVAILABLE')
  assert.equal(checks,1)
  assert.equal(f.grants(),1)
  assert.deepEqual(f.pending(),[])
  const feedback = f.drafts.list(pipeline,mode).feedback
  assert.equal(feedback.failed,1)
  assert.equal(feedback.noTrade,0)
})

test('a final guard must finish synchronously before committing', async t => {
  const f = fixture(t)
  assert.throws(() => f.armable(() => output, { beforeRecord: true }), TypeError)
  const run = f.armable(() => output, { async beforeRecord() { throw Error('late') } })
  assert(run.arm())
  f.advance(100)
  f.timers[0].wake()
  await settle()
  assert.equal(run.outcome.code, 'RESEARCH_SCOPE_UNAVAILABLE')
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

async function terminalOutcome(run, timeoutMs = 1_000) {
  const until = Date.now() + timeoutMs
  while (!run.outcome) {
    if (Date.now() > until) assert.fail('timed research did not reach a terminal outcome')
    await delay(2)
  }
  return run.outcome
}

test('five slots share one task: explicit decisions and terminal denials stay distinct', async t => {
  const f = fixture(t)
  let calls = 0
  const wake = () => { f.timers.at(-1).wake() }
  const expectFeedback = expected => assert.deepEqual(f.drafts.list(pipeline, mode).feedback, {
    total: 0, more: false, noTrade: 0, insufficientData: 0, unclassified: 0,
    failed: 0, stopped: 0, timeout: 0, awaiting: 0, unknown: 0, ...expected,
  })

  const first = f.armable((input, decide) => { calls++; decide('no-trade'); return output }, { slotMs: 1_100 })
  assert(first.arm())
  f.advance(100)
  wake()
  assert.equal((await terminalOutcome(first)).status, 'pending')
  assert.equal(calls, 1)
  expectFeedback({ total: 1, noTrade: 1 })

  const failed = f.armable(() => { calls++; throw new Error('expected worker failure') }, { slotMs: 2_200 })
  assert(failed.arm())
  f.advance(1_100)
  wake()
  const failedOutcome = await terminalOutcome(failed)
  assert.equal(failedOutcome.status, 'denied')
  assert.equal(failedOutcome.code, 'RESEARCH_FAILED')
  assert.equal(calls, 2)
  expectFeedback({ total: 2, noTrade: 1, failed: 1 })

  const missed = f.armable(() => { calls++; return output }, { slotMs: 3_300 })
  assert(missed.arm())
  f.advance(1_301)
  wake()
  assert.equal(missed.state, 'stale')
  assert.equal(missed.outcome, null)
  assert.equal(calls, 2)
  expectFeedback({ total: 2, noTrade: 1, failed: 1 })

  const timedOut = f.armable(() => { calls++; return new Promise(() => {}) }, { slotMs: 4_400, runBudgetMs: 15 })
  assert(timedOut.arm())
  f.advance(899)
  wake()
  const timeoutOutcome = await terminalOutcome(timedOut)
  assert.equal(timeoutOutcome.status, 'denied')
  assert.equal(timeoutOutcome.code, 'RESEARCH_DEADLINE')
  assert.equal(calls, 3)
  expectFeedback({ total: 3, noTrade: 1, failed: 1, timeout: 1 })

  const last = f.armable((input, decide) => { calls++; decide('insufficient-data'); return output }, { slotMs: 5_500 })
  assert(last.arm())
  f.advance(1_100)
  wake()
  assert.equal((await terminalOutcome(last)).status, 'pending')
  assert.equal(calls, 4)
  expectFeedback({ total: 4, noTrade: 1, insufficientData: 1, failed: 1, timeout: 1 })

  const claimDb = new DatabaseSync(f.dbPath, { readOnly: true })
  let claims
  try { claims = claimDb.prepare('SELECT task_id, slot_ms FROM one_shot_claim ORDER BY slot_ms').all().map(row => ({ ...row })) }
  finally { claimDb.close() }
  assert.deepEqual(claims, [1_100, 2_200, 4_400, 5_500].map(slot_ms => ({ task_id: 'test-slot', slot_ms })))
  assert.equal(f.grants(), 4)
  assert.deepEqual(f.pending(), [
    { runId: first.outcome.runId, ...dto },
    { runId: last.outcome.runId, ...dto },
  ])
})

test('late claims accept exactly 200 ms and reject 201 ms without a record', async t => {
  const accepted = fixture(t)
  let acceptedCalls = 0
  const acceptedRun = accepted.armable((input, decide) => { acceptedCalls++; decide('no-trade'); return output })
  assert(acceptedRun.arm())
  accepted.advance(300)
  accepted.timers[0].wake()
  assert.equal((await terminalOutcome(acceptedRun)).status, 'pending')
  assert.equal(acceptedCalls, 1)
  const claimDb = new DatabaseSync(accepted.dbPath, { readOnly: true })
  let claims
  try { claims = claimDb.prepare('SELECT task_id, slot_ms, claimed_at_ms FROM one_shot_claim').all().map(row => ({ ...row })) }
  finally { claimDb.close() }
  assert.deepEqual(claims, [{ task_id: 'test-slot', slot_ms: 1_100, claimed_at_ms: 1_300 }])
  assert.equal(accepted.grants(), 1)
  const before = accepted.drafts.list(pipeline, mode).feedback
  assert.deepEqual(before, {
    total: 1, more: false, noTrade: 1, insufficientData: 0, unclassified: 0,
    failed: 0, stopped: 0, timeout: 0, awaiting: 0, unknown: 0,
  })

  let rejectedCalls = 0
  const rejectedRun = accepted.armable(() => { rejectedCalls++; return output }, { slotMs: 2_200 })
  assert(rejectedRun.arm())
  accepted.advance(1_101)
  accepted.timers[1].wake()
  assert.equal(rejectedRun.state, 'stale')
  assert.equal(rejectedRun.outcome, null)
  assert.equal(rejectedCalls, 0)
  assert.equal(accepted.grants(), 1)
  assert.deepEqual(accepted.pending(), [{ runId: acceptedRun.outcome.runId, ...dto }])
  assert.deepEqual(accepted.drafts.list(pipeline, mode).feedback, before)
  const afterDb = new DatabaseSync(accepted.dbPath, { readOnly: true })
  try { assert.deepEqual(afterDb.prepare('SELECT task_id, slot_ms FROM one_shot_claim ORDER BY slot_ms').all().map(row => ({ ...row })), [{ task_id: 'test-slot', slot_ms: 1_100 }]) }
  finally { afterDb.close() }
})

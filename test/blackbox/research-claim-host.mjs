// Temporary Host-level acceptance for atomic first-claim failures and stop
// boundaries. No real service, credential, network or broker account is used.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { TrustedOneShotTimer } from '../../lib/team/trusted-one-shot-timer.js'
import * as s from 'node:test'

const parents = new Set([
  new URL('../../lib/team/timed-research-host.js', import.meta.url).href,
  new URL('../../lib/team/research-credential-worker.js', import.meta.url).href,
])
const hooks = registerHooks({ resolve(name, context, next) {
  if (!parents.has(context.parentURL) || name !== './research-release.js') return next(name, context)
  return { shortCircuit: true, url: new URL('./_release-probe.mjs', import.meta.url).href }
} })
const { boot, cleanup, home } = await import('./_env.mjs').finally(() => hooks.deregister())
const { prefix, key, fake, action, ok, dispose, seed, plan, draftList, activity, waitFor, runtime } = await import('./_timed-research.mjs')
const { probe } = await import('./_release-probe.mjs')

const stopRequest = ({ mode, pipeline, schedule: { slotMs, stopRef } }) =>
  ({ action: 'research-slot-stop', mode, pipeline, slotMs, stopRef, confirm: 'STOP_RESEARCH_SLOT' })

function assertNoLowLevelLeak(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  assert.doesNotMatch(text, /\bsqlite\b|database is locked|\bone_shot_claim\b|\bresearch_stop\b|constraint failed|PRIVATE_|\.sqlite/iu)
}

function tableCount(path, table) {
  if (!existsSync(path)) return 0
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const present = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)
    return present ? db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n : 0
  } finally { db.close() }
}

function tableRow(path, sql, ...values) {
  if (!existsSync(path)) return undefined
  const db = new DatabaseSync(path, { readOnly: true })
  try { return db.prepare(sql).get(...values) } finally { db.close() }
}

const claimCount = path => tableCount(path, 'one_shot_claim')
const knowledgePath = config => `${config.stateFile}.knowledge.sqlite`

function watchQuotes() {
  const quote = fake.contexts.quote
  const originalQuote = quote.quote
  const originalCandles = quote.candlesticks
  const calls = { quote: 0, candlesticks: 0 }
  quote.quote = async (...args) => { calls.quote++; return originalQuote.apply(quote, args) }
  quote.candlesticks = async (...args) => { calls.candlesticks++; return originalCandles.apply(quote, args) }
  return { calls, restore() { quote.quote = originalQuote; quote.candlesticks = originalCandles } }
}

async function waitForActivity(app, mode, pipeline, state, diagnostic = state) {
  const deadline = Date.now() + 8000
  let last
  do {
    const result = await app.tools.get('lb_observe').execute({ view: 'teams', pipeline, format: 'json' }, {})
    try { last = JSON.parse(result).data.rows[0]?.schedule?.state } catch { last = undefined }
    if (last === state) return activity(app, mode, pipeline, state, diagnostic)
    await delay(20)
  } while (Date.now() < deadline)
  assert.fail(`temporary Host did not reach public schedule state ${state} (last: ${String(last)})`)
}

for (const kind of ['ambient', 'dedicated']) s.test(`${kind} claim failure is public unverified, leaks no error, and has no authorization or external effects`, async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed(`claim-failure-${kind}`)
  const timedResearch = plan(pipeline, 'paper', 900)
  const list = draftList(pipeline, 'paper')
  const knowledge = knowledgePath(config)
  let researchCalls = 0
  const reads = []
  const services = new Map([
    [key, { async runResearch() { researchCalls++; return JSON.stringify({ symbol: '2801.HK', thesis: 'must not run', confidence: 0.2 }) } }],
    ['credentials', { async readRecord(address) { reads.push(address); throw new Error('PRIVATE_CREDENTIAL_FAILURE') } }],
  ])
  const quotes = watchQuotes()
  // Hold a real write lock before the Host even arms. The callback cannot claim;
  // both the baseline and transactional timer must fail closed, without ever
  // reaching authorization or a worker.
  const blocker = new DatabaseSync(claims)
  blocker.exec('BEGIN IMMEDIATE')
  let app, restarted
  try {
    app = await boot({ ...config, ...(kind === 'dedicated' ? { researchRuntime: runtime } : {}), timedResearch }, { services })
    await waitFor(app, list, 'armed')
    assert.equal(probe.calls, kind === 'dedicated' ? 1 : 0)
    const quoteBase = { ...quotes.calls }

    await waitForActivity(app, 'paper', pipeline, 'unknown', 'unverified')
    const report = await ok(action(app, list))
    assert.equal(report.schedule.state, 'failed')
    assert.equal(report.schedule.stopRef, undefined)
    assert.deepEqual(report.drafts, [])
    assert.equal(report.feedback, null)
    assertNoLowLevelLeak(report)
    const observe = app.tools.get('lb_observe')
    assertNoLowLevelLeak(await observe.execute({ view: 'teams', format: 'json' }, {}))
    assertNoLowLevelLeak(await observe.execute({ view: 'teams' }, {}))

    assert.deepEqual(quotes.calls, quoteBase)
    assert.equal(researchCalls, 0)
    assert.deepEqual(reads, [])
    assert.equal(probe.calls, kind === 'dedicated' ? 1 : 0)
    assert.equal(probe.launches.length, 0)
    assert.equal(probe.readerCalls + probe.reviewerCalls, 0)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 0)
    assert.equal(tableCount(knowledge, 'research_feedback'), 0)
    assert.equal(claimCount(claims), 0)
  } finally {
    try { blocker.exec('ROLLBACK') } catch { /* already closed */ }
    try { blocker.close() } catch { /* already closed */ }
    if (app) await dispose(app)
  }

  try {
    restarted = await boot({ ...config, ...(kind === 'dedicated' ? { researchRuntime: runtime } : {}), timedResearch }, { services })
    await waitForActivity(restarted, 'paper', pipeline, 'stale')
    const report = await ok(action(restarted, list))
    assert.deepEqual(report.schedule, { slotMs: timedResearch.slotMs, state: 'stale' })
    assert.deepEqual(report.drafts, [])
    assert.equal(report.feedback, null)
    assertNoLowLevelLeak(report)
    assert.equal(researchCalls, 0)
    assert.deepEqual(reads, [])
    assert.equal(probe.launches.length, 0)
    assert.equal(probe.readerCalls + probe.reviewerCalls, 0)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 0)
    assert.equal(tableCount(knowledge, 'research_feedback'), 0)
    assert.equal(claimCount(claims), 0)
  } finally { quotes.restore(); if (restarted) await dispose(restarted) }
})

s.test('an early stop recorded by another Host wins after the waiting Host reaches its slot, without research or replay', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('early-stop-other-host')
  const timedResearch = plan(pipeline, 'paper', 900)
  const list = draftList(pipeline, 'paper')
  const knowledge = knowledgePath(config)
  let researchCalls = 0
  const reads = []
  const services = new Map([
    [key, { async runResearch() { researchCalls++; return JSON.stringify({ symbol: '2801.HK', thesis: 'must not run', confidence: 0.2 }) } }],
    ['credentials', { async readRecord(address) { reads.push(address); throw new Error('PRIVATE_CREDENTIAL_FAILURE') } }],
  ])
  const quotes = watchQuotes()
  let waiting, stopper, restarted
  let claimRowsAfterStop
  try {
    waiting = await boot({ ...config, timedResearch }, { services })
    await waitFor(waiting, list, 'armed')
    stopper = await boot({ ...config, timedResearch }, { services })
    const armed = await waitFor(stopper, list, 'armed')
    const quoteBase = { ...quotes.calls }
    await ok(action(stopper, stopRequest(armed)))
    assert.equal(existsSync(claims), true)
    await dispose(stopper); stopper = null

    await waitForActivity(waiting, 'paper', pipeline, 'stopped', 'stopped')
    const report = await ok(action(waiting, list))
    assert.deepEqual(report.schedule, { slotMs: timedResearch.slotMs, state: 'denied', code: 'RESEARCH_STOPPED' })
    assert.equal(report.schedule.stopRef, undefined)
    assert.deepEqual(report.drafts, [])
    assert.equal(report.feedback, null)
    assertNoLowLevelLeak(report)

    assert.deepEqual(quotes.calls, quoteBase)
    assert.equal(researchCalls, 0)
    assert.deepEqual(reads, [])
    assert.equal(probe.launches.length, 0)
    assert.equal(probe.readerCalls + probe.reviewerCalls, 0)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 0)
    assert.equal(tableCount(knowledge, 'research_feedback'), 0)
    const veto = tableRow(claims, 'SELECT dispatching FROM research_stop')
    assert.equal(veto.dispatching, 0)
    claimRowsAfterStop = claimCount(claims)
    assert.equal(claimRowsAfterStop, 1)
  } finally {
    quotes.restore()
    if (stopper) await dispose(stopper)
    if (waiting) await dispose(waiting)
  }
  try {
    restarted = await boot({ ...config, timedResearch }, { services })
    await waitForActivity(restarted, 'paper', pipeline, 'stopped', 'stopped')
    const report = await ok(action(restarted, list))
    assert.deepEqual(report.schedule, { slotMs: timedResearch.slotMs, state: 'operator-stopped' })
    assert.deepEqual(report.drafts, [])
    assert.equal(report.feedback, null)
    assert.equal(claimCount(claims), claimRowsAfterStop)
    assert.equal(researchCalls, 0)
    assert.deepEqual(reads, [])
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 0)
    assert.equal(tableCount(knowledge, 'research_feedback'), 0)
  } finally { if (restarted) await dispose(restarted) }
})

// A failed veto write must remain unconfirmed, never a persisted stop or a
// claimed/authorized research run. The second stop request is not accepted.
s.test('an unconfirmed stop write stays unconfirmed, exposes no storage detail, and authorizes nothing', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('stop-write-unconfirmed')
  const timedResearch = plan(pipeline, 'paper', 10000)
  const list = draftList(pipeline, 'paper')
  const knowledge = knowledgePath(config)
  let researchCalls = 0
  const reads = []
  const services = new Map([
    [key, { async runResearch() { researchCalls++; return JSON.stringify({ symbol: '2801.HK', thesis: 'must not run', confidence: 0.2 }) } }],
    ['credentials', { async readRecord(address) { reads.push(address); throw new Error('PRIVATE_CREDENTIAL_FAILURE') } }],
  ])
  const quotes = watchQuotes()
  let app, blocker
  try {
    app = await boot({ ...config, timedResearch }, { services })
    const armed = await waitFor(app, list, 'armed')
    const request = stopRequest(armed)
    const quoteBase = { ...quotes.calls }
    blocker = new DatabaseSync(claims)
    blocker.exec('BEGIN IMMEDIATE')
    const response = await action(app, request)
    assert.equal(response.status, 503)
    assertNoLowLevelLeak(response.text)
    assert.equal(claimCount(claims), 0)
    blocker.exec('ROLLBACK')
    blocker.close(); blocker = null

    const report = await ok(action(app, list))
    assert.deepEqual(report.schedule, { slotMs: timedResearch.slotMs, state: 'stop-unconfirmed' })
    assert.deepEqual(report.drafts, [])
    assert.equal(report.feedback, null)
    assertNoLowLevelLeak(report)
    await activity(app, 'paper', pipeline, 'denied', 'stop-unconfirmed')
    assert.equal((await action(app, request)).status, 409)

    assert.deepEqual(quotes.calls, quoteBase)
    assert.equal(researchCalls, 0)
    assert.deepEqual(reads, [])
    assert.equal(claimCount(claims), 0)
    assert.equal(tableCount(claims, 'research_stop'), 0)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 0)
    assert.equal(tableCount(knowledge, 'research_feedback'), 0)
  } finally {
    if (blocker) { try { blocker.exec('ROLLBACK') } catch { /* already closed */ } try { blocker.close() } catch { /* already closed */ } }
    quotes.restore()
    if (app) await dispose(app)
  }
})

// A second Host learns the slot is already claimed from durable state. It must
// neither arm nor authorize another run; restarting after the first result is
// recorded must not replay it.
s.test('another Host that already claimed the slot prevents a duplicate Host from authorizing or replaying', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('other-host-claimed')
  const timedResearch = plan(pipeline, 'paper', 900)
  const list = draftList(pipeline, 'paper')
  const knowledge = knowledgePath(config)
  let researchCalls = 0
  const reads = []
  const late = Promise.withResolvers()
  const services = new Map([
    [key, { runResearch() { researchCalls++; return late.promise } }],
    ['credentials', { async readRecord(address) { reads.push(address); throw new Error('PRIVATE_CREDENTIAL_FAILURE') } }],
  ])
  const quotes = watchQuotes()
  let first, second, restarted
  try {
    first = await boot({ ...config, timedResearch }, { services })
    await waitFor(first, list, 'dispatching')
    assert.equal(claimCount(claims), 1)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 1)
    assert.equal(researchCalls, 1)
    const quoteBase = { ...quotes.calls }

    second = await boot({ ...config, timedResearch }, { services })
    await waitForActivity(second, 'paper', pipeline, 'duplicate', 'duplicate')
    const blocked = await ok(action(second, list))
    assert.equal(blocked.schedule.state, 'duplicate')
    assert.deepEqual(blocked.drafts, [])
    assert.equal(blocked.feedback.total, 1)
    assert.equal(blocked.feedback.unknown, 1)
    assert.equal(blocked.feedback.awaiting, 0)
    assertNoLowLevelLeak(blocked)
    assert.deepEqual(quotes.calls, quoteBase)
    assert.equal(researchCalls, 1)
    assert.deepEqual(reads, [])
    assert.equal(claimCount(claims), 1)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 1)

    late.resolve(JSON.stringify({ symbol: '2801.HK', thesis: 'first host synthetic draft', confidence: 0.2 }))
    await waitFor(first, list, 'draft-recorded')
    const recorded = await ok(action(first, list))
    assert.equal(recorded.drafts.length, 1)
    assert.equal(recorded.feedback.total, 1)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 1)
    assert.equal(tableCount(knowledge, 'research_feedback'), 1)
    await dispose(first); first = null
    await dispose(second); second = null
  } finally {
    late.resolve('')
    if (second) await dispose(second)
    if (first) await dispose(first)
  }
  try {
    restarted = await boot({ ...config, timedResearch }, { services })
    await waitForActivity(restarted, 'paper', pipeline, 'duplicate', 'duplicate')
    const report = await ok(action(restarted, list))
    assert.deepEqual(report.schedule, { slotMs: timedResearch.slotMs, state: 'duplicate' })
    assert.equal(report.drafts.length, 1)
    assert.equal(report.feedback.total, 1)
    assert.equal(researchCalls, 1)
    assert.deepEqual(reads, [])
    assert.equal(claimCount(claims), 1)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 1)
    assert.equal(tableCount(knowledge, 'research_feedback'), 1)
  } finally { quotes.restore(); if (restarted) await dispose(restarted) }
})

// A valid stop while this Host is running aborts the receiver, keeps the claim
// and veto, rejects a late draft, and never reopens the slot on restart.
s.test('operator stop during a running claim rejects the late answer and restart does not replay', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('stop-during-running')
  const timedResearch = plan(pipeline, 'paper', 900)
  const list = draftList(pipeline, 'paper')
  const knowledge = knowledgePath(config)
  let researchCalls = 0
  const reads = []
  const late = Promise.withResolvers()
  let signal
  const services = new Map([
    [key, { runResearch(request) { researchCalls++; signal = request.signal; return late.promise } }],
    ['credentials', { async readRecord(address) { reads.push(address); throw new Error('PRIVATE_CREDENTIAL_FAILURE') } }],
  ])
  const quotes = watchQuotes()
  let app, restarted
  try {
    app = await boot({ ...config, timedResearch }, { services })
    const running = await waitFor(app, list, 'dispatching')
    const quoteBase = { ...quotes.calls }
    assert.equal(claimCount(claims), 1)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 1)
    assert.equal(researchCalls, 1)
    assert.equal(signal.aborted, false)
    await ok(action(app, stopRequest(running)))
    assert.equal(signal.aborted, true)

    late.resolve(JSON.stringify({ symbol: '2801.HK', thesis: 'late answer must not be recorded', confidence: 0.2 }))
    await waitForActivity(app, 'paper', pipeline, 'stopped', 'stopped')
    const report = await ok(action(app, list))
    assert.equal(report.schedule.state, 'operator-stopped')
    assert.deepEqual(report.drafts, [])
    assert.equal(report.feedback.total, 1)
    assert.equal(report.feedback.stopped, 1)
    assert.equal(report.feedback.noTrade, 0)
    assert.equal(report.feedback.insufficientData, 0)
    assert.equal(report.feedback.failed, 0)
    assert.equal(report.feedback.awaiting, 0)
    assert(!JSON.stringify(report).includes('late answer must not be recorded'))
    assertNoLowLevelLeak(report)

    assert.deepEqual(quotes.calls, quoteBase)
    assert.equal(researchCalls, 1)
    assert.deepEqual(reads, [])
    assert.equal(claimCount(claims), 1)
    const veto = tableRow(claims, 'SELECT dispatching FROM research_stop')
    assert.equal(veto.dispatching, 1)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 1)
    assert.equal(tableCount(knowledge, 'research_feedback'), 1)
    const run = tableRow(knowledge, 'SELECT status, grant_hash, thesis FROM research_draft_runs')
    assert.equal(run.status, 'authorized')
    assert.equal(run.grant_hash, '')
    assert.equal(run.thesis, null)
    const feedback = tableRow(knowledge, 'SELECT outcome FROM research_feedback')
    assert.equal(feedback.outcome, 'stopped')
    await dispose(app); app = null
  } finally {
    late.resolve('')
    quotes.restore()
    if (app) await dispose(app)
  }
  try {
    restarted = await boot({ ...config, timedResearch }, { services })
    await waitForActivity(restarted, 'paper', pipeline, 'stopped', 'stopped')
    const report = await ok(action(restarted, list))
    assert.deepEqual(report.schedule, { slotMs: timedResearch.slotMs, state: 'operator-stopped' })
    assert.deepEqual(report.drafts, [])
    assert.equal(report.feedback.stopped, 1)
    assert.equal(researchCalls, 1)
    assert.deepEqual(reads, [])
    assert.equal(claimCount(claims), 1)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 1)
    assert.equal(tableCount(knowledge, 'research_feedback'), 1)
  } finally { if (restarted) await dispose(restarted) }
})

// A waiting Host can still hold a stopRef after another real timer has already
// claimed the same task+slot. Its stop must not be acknowledged as stopping the
// other claimant: the durable claim exists while no corresponding stop can be
// written, and the public state stays stop-unconfirmed.
s.test('a waiting Host with stopRef gets 503 when another timer already claimed the same slot', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('stop-after-other-timer-claim')
  const timedResearch = plan(pipeline, 'paper', 3000)
  const list = draftList(pipeline, 'paper')
  const knowledge = knowledgePath(config)
  let researchCalls = 0
  const reads = []
  const services = new Map([
    [key, { async runResearch() { researchCalls++; return JSON.stringify({ symbol: '2801.HK', thesis: 'must not run', confidence: 0.2 }) } }],
    ['credentials', { async readRecord(address) { reads.push(address); throw new Error('PRIVATE_CREDENTIAL_FAILURE') } }],
  ])
  const quotes = watchQuotes()
  let app, otherTimer
  try {
    app = await boot({ ...config, timedResearch }, { services })
    const armed = await waitFor(app, list, 'armed')
    assert.equal(typeof armed.schedule.stopRef, 'string')
    const request = stopRequest(armed)
    const quoteBase = { ...quotes.calls }

    // The real production timer, given a controlled clock at the shared slot,
    // consumes the same task+slot claim while the Host's own real clock is
    // still before the slot. The Host remains armed and its stopRef stays valid.
    let dispatches = 0
    otherTimer = new TrustedOneShotTimer({
      dbPath: claims, taskId: timedResearch.taskId, slotMs: timedResearch.slotMs, maxLagMs: timedResearch.maxLagMs,
      dispatch: async () => { dispatches++ },
      now: () => timedResearch.slotMs, monotonicNow: () => 0,
      schedule: (delayMs, callback) => { const handle = setTimeout(callback, 0); return () => clearTimeout(handle) },
    })
    assert.equal(otherTimer.arm(), true)
    const deadline = Date.now() + 1000
    while (otherTimer.state !== 'dispatched' && Date.now() < deadline) await delay(5)
    assert.equal(otherTimer.state, 'dispatched')
    assert.equal(dispatches, 1)
    assert.equal(claimCount(claims), 1)
    assert.equal(tableCount(claims, 'research_stop'), 0)
    assert.equal(tableRow(claims, 'SELECT task_id, slot_ms FROM one_shot_claim').task_id, timedResearch.taskId)
    assert.equal(tableRow(claims, 'SELECT task_id, slot_ms FROM one_shot_claim').slot_ms, timedResearch.slotMs)

    const response = await action(app, request)
    assert.equal(response.status, 503)
    assertNoLowLevelLeak(response.text)
    const report = await ok(action(app, list))
    assert.deepEqual(report.schedule, { slotMs: timedResearch.slotMs, state: 'stop-unconfirmed' })
    assert.deepEqual(report.drafts, [])
    assert.equal(report.feedback, null)
    assertNoLowLevelLeak(report)
    await activity(app, 'paper', pipeline, 'denied', 'stop-unconfirmed')
    assert.equal((await action(app, request)).status, 409)

    assert.equal(claimCount(claims), 1)
    assert.equal(tableCount(claims, 'research_stop'), 0)
    assert.equal(tableCount(knowledge, 'research_draft_runs'), 0)
    assert.equal(tableCount(knowledge, 'research_feedback'), 0)
    assert.deepEqual(quotes.calls, quoteBase)
    assert.equal(researchCalls, 0)
    assert.deepEqual(reads, [])
    assert.equal(probe.launches.length, 0)
    assert.equal(probe.readerCalls + probe.reviewerCalls, 0)
  } finally {
    quotes.restore()
    if (app) await dispose(app)
  }
})

s.test('a lost COMMIT reply leaves a global claim, not a team result or a retry opportunity', async () => {
  const { config, pipeline, claims } = await seed('lost-claim-reply')
  const setup = await boot(config)
  let other
  try {
    const created = await ok(action(setup, { action: 'pipeline-create', pipeline: {
      name: 'other-team', theme: 'offline', pool: 'short', currency: 'HKD', capital: 60000,
      symbols: ['2801.HK'], markets: ['HK'],
    } }))
    other = created.pipeline.id
    assert.notEqual(other, pipeline)
    await ok(action(setup, { action: 'crew-open', pipeline: other }))
  } finally { await dispose(setup) }

  const timedResearch = plan(pipeline, 'paper', 900)
  let lost = 0, calls = 0, reads = 0
  const services = new Map([
    [key, { runResearch() { calls++; throw new Error('unexpected research') } }],
    ['credentials', { readRecord() { reads++; throw new Error('unexpected credential') } }],
  ])
  const row = () => tableRow(claims, 'SELECT * FROM one_shot_claim')
  const exec = DatabaseSync.prototype.exec
  const app = await boot({ ...config, timedResearch }, { services })
  let committed
  try {
    await waitFor(app, draftList(pipeline, 'paper'), 'armed')
    DatabaseSync.prototype.exec = function (sql) {
      const result = exec.call(this, sql)
      if (/^COMMIT\b/i.test(sql) && this.location() === claims) {
        lost++
        throw new Error('PRIVATE_COMMIT_REPLY_LOST')
      }
      return result
    }
    const report = await waitFor(app, draftList(pipeline, 'paper'), 'failed')
    assert.equal(lost, 1)
    assertNoLowLevelLeak(report)
    const inspected = await app.tools.get('lb_observe').execute({ view: 'teams', pipeline, format: 'json' }, {})
    assertNoLowLevelLeak(inspected)
    const { data } = JSON.parse(inspected)
    assert.equal(data.rows[0].schedule.state, 'unknown')
    assert.equal(data.diagnosis.code, 'unverified')
    assert.equal(data.diagnosis.orderAuthority, false)
    committed = row()
    assert.equal(committed.task_id, timedResearch.taskId)
    assert.equal(committed.slot_ms, timedResearch.slotMs)
  } finally { DatabaseSync.prototype.exec = exec; await dispose(app) }

  for (const [id, mode] of [[pipeline, 'paper'], [other, 'paper'], [pipeline, 'broker-paper']]) {
    const restarted = await boot({ ...config, timedResearch: { ...timedResearch, pipeline: id, mode } }, { services })
    try {
      if (mode === 'broker-paper') await ok(restarted.call(`${prefix}/mode`, { method: 'POST', body: { mode } }))
      const report = await ok(action(restarted, draftList(id, mode)))
      assert.deepEqual(report.schedule, { slotMs: timedResearch.slotMs, state: 'duplicate' })
      assert.deepEqual(report.drafts, [])
      assert.equal(report.feedback, null)
      assert.equal(claimCount(claims), 1)
      assert.deepEqual(row(), committed)
      assert.deepEqual([calls, reads, tableCount(knowledgePath(config), 'research_draft_runs'),
        tableCount(knowledgePath(config), 'research_feedback')], [0, 0, 0, 0])
    } finally { await dispose(restarted) }
  }
})

s.after(() => {
  try {
    assert.deepEqual(fake.state.submitted, [])
    assert.deepEqual(fake.state.cancelled, [])
  } finally {
    fake.restore()
    cleanup()
    assert.equal(existsSync(home()), false)
  }
})

// Offline research sub-scenario for verify-paper-team-continuity T4.
// It runs inside _continuity-child.mjs's loopback-only, fake-broker process.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { boot, gate, home } from './_env.mjs'
import { prefix, key, fake, dto, action, ok, dispose, seed, plan, draftList, activity, waitFor } from './_timed-research.mjs'

const MODE = 'paper'
const CHILD = fileURLToPath(new URL('./_continuity-child.mjs', import.meta.url))
const WRITE_NAMES = {
  submitOrder: 'submit', confirmOrder: 'submit', executeOrder: 'submit',
  replaceOrder: 'replace', amendOrder: 'replace', cancelOrder: 'cancel',
}

function countBrokerWrites(trade) {
  const counts = { submit: 0, replace: 0, cancel: 0 }
  for (const [name, kind] of Object.entries(WRITE_NAMES)) {
    const original = typeof trade[name] === 'function' ? trade[name].bind(trade) : null
    trade[name] = (...args) => {
      counts[kind]++
      return original ? original(...args) : Promise.resolve(null)
    }
  }
  return counts
}

function expectFeedback(actual, expected) {
  assert.deepEqual(actual, {
    total: 0, more: false, noTrade: 0, insufficientData: 0, unclassified: 0,
    failed: 0, stopped: 0, timeout: 0, awaiting: 0, unknown: 0, ...expected,
  })
}

function reviewRequest(list, runId, review) {
  return { ...list, action: 'research-draft-review', runId, review, confirm: 'REVIEW_RESEARCH_DRAFT' }
}

async function assertForgedReviewRefused(app, list, runId) {
  const before = await ok(action(app, list))
  const forged = await action(app, reviewRequest(list, runId, 'approve'))
  assert.equal(forged.status, 400)
  assert.equal(forged.json?.error?.code, 'RESEARCH_REVIEW_INVALID')
  assert.deepEqual(await ok(action(app, list)), before)
}

async function assertPublicSurface(app, pipeline, scheduleState, diagnosis = scheduleState) {
  const data = await activity(app, MODE, pipeline, scheduleState, diagnosis)
  const snapshot = await ok(app.call(`${prefix}/snapshot`))
  assert.deepEqual(snapshot.teamActivity, data)
  assert.deepEqual(snapshot.tickets, [])
  assert.deepEqual(snapshot.orders.rows, [])
  assert.equal(snapshot.performance.fills, 0)
  const [row] = data.rows
  assert.equal(row.schedule.state, scheduleState)
  assert.equal(Object.hasOwn(row, 'draft'), false)
  assert.equal(Object.hasOwn(row, 'drafts'), false)
  assert.doesNotMatch(JSON.stringify(data), /Synthetic draft|authorization|runId|host-research-test/i)
  return data
}

function coldEnvironment(root) {
  const env = {
    PATH: '', ELECTRON_RUN_AS_NODE: '1',
    HOME: root, USERPROFILE: root, TMP: root, TEMP: root, TMPDIR: root,
  }
  for (const name of ['SystemRoot', 'WINDIR']) {
    if (typeof process.env[name] === 'string' && process.env[name]) env[name] = process.env[name]
  }
  if (typeof process.env.TZ === 'string') env.TZ = process.env.TZ
  return env
}

function assertResearchRequest(request) {
  assert.equal(request.context.orderAuthority, false)
  assert.equal(typeof request.ensureCurrent, 'function')
  request.ensureCurrent()
}

async function coldCrash() {
  const root = home()
  const child = spawnSync(process.execPath, [CHILD, '--timed-research-crash'], {
    cwd: root, env: coldEnvironment(root), encoding: 'utf8', timeout: 20000, windowsHide: true,
  })
  assert.equal(child.error, undefined)
  assert.equal(child.signal, null)
  assert.equal(child.status, 74)
  assert.equal(child.stdout, '')
  assert.equal(child.stderr, '')

  const { config, timedResearch } = JSON.parse(readFileSync(join(root, 'started.json'), 'utf8'))
  const { pipeline, slotMs, taskId, maxLagMs } = timedResearch
  const claimsPath = `${config.stateFile}.research-claims.sqlite`
  const before = readFileSync(claimsPath)
  let coldClaim
  const db = new DatabaseSync(claimsPath, { readOnly: true })
  try {
    coldClaim = db.prepare('SELECT task_id, slot_ms, claimed_at_ms FROM one_shot_claim').all().map(row => ({ ...row }))
  } finally { db.close() }
  assert.equal(coldClaim.length, 1)
  assert.deepEqual({ task_id: coldClaim[0].task_id, slot_ms: coldClaim[0].slot_ms }, { task_id: taskId, slot_ms: slotMs })
  assert.ok(Number.isSafeInteger(coldClaim[0].claimed_at_ms))
  assert.ok(coldClaim[0].claimed_at_ms >= slotMs)
  assert.ok(coldClaim[0].claimed_at_ms <= slotMs + maxLagMs)
  const originalNow = Date.now
  let calls = 0
  let lastFeedback
  const services = new Map([[key, { runResearch() { calls++; return JSON.stringify(dto) } }]])
  try {
    for (const shift of [1000, -60000, 240000]) {
      Date.now = () => slotMs + shift
      const app = await boot({ ...config, timedResearch }, { services })
      try {
        await activity(app, MODE, pipeline, 'duplicate')
        const report = await ok(action(app, draftList(pipeline, MODE)))
        assert.deepEqual(report.schedule, { slotMs, state: 'duplicate' })
        assert.deepEqual(report.drafts, [])
        expectFeedback(report.feedback, { total: 1, unknown: 1 })
        assert.equal(report.feedback.awaiting, 0)
        assert.equal(report.feedback.noTrade + report.feedback.insufficientData + report.feedback.failed, 0)
        lastFeedback = report.feedback
      } finally { await dispose(app) }
      assert.deepEqual(readFileSync(claimsPath), before)
    }
  } finally { Date.now = originalNow }
  assert.equal(calls, 0)
  return { unknown: lastFeedback.unknown, retries: calls }
}

export async function run() {
  const writes = countBrokerWrites(fake.contexts.trade)
  const { config, pipeline, claims } = await seed('research')
  const list = draftList(pipeline, MODE)
  const open = (timedResearch, service) => boot({ ...config, timedResearch }, { services: new Map([[key, service]]) })
  let callsA = 0, callsB = 0, callsC = 0, callsD = 0
  let callbacks = 0
  const serviceA = { async runResearch(request) {
    callsA++; assertResearchRequest(request); callbacks++; return JSON.stringify(dto)
  } }
  const serviceB = { async runResearch(request) {
    callsB++; assertResearchRequest(request); callbacks++; throw new Error('synthetic research failure')
  } }
  const serviceC = { async runResearch(request) {
    callsC++; assertResearchRequest(request); callbacks++; return JSON.stringify(dto)
  } }
  const serviceD = { async runResearch(request) {
    callsD++; assertResearchRequest(request); callbacks++; return JSON.stringify(dto)
  } }

  // A: a successful worker draft, unauthorized review refusal, explicit acknowledge, then warm reload.
  const planA = plan(pipeline, MODE, 500)
  const appA = await open(planA, serviceA)
  let draftA
  try {
    const data = await waitFor(appA, list, 'draft-recorded')
    assert.equal(callsA, 1)
    assert.equal(data.drafts.length, 1)
    expectFeedback(data.feedback, { total: 1, unclassified: 1 })
    draftA = data.drafts[0].runId
    const review = reviewRequest(list, draftA, 'acknowledge')
    gate.browser = false
    try {
      assert.equal((await action(appA, list)).status, 403)
      assert.equal((await action(appA, review)).status, 403)
    } finally { gate.browser = true }
    await assertForgedReviewRefused(appA, list, draftA)
    assert.equal((await ok(action(appA, list))).drafts.length, 1)
    await assertPublicSurface(appA, pipeline, 'draft-recorded')
    assert.deepEqual(await ok(action(appA, review)), { runId: draftA, status: 'acknowledged' })
    const afterAck = await ok(action(appA, list))
    assert.deepEqual(afterAck.drafts, [])
    expectFeedback(afterAck.feedback, { total: 1, unclassified: 1 })
    await assertPublicSurface(appA, pipeline, 'draft-recorded')
    assert.equal((await action(appA, review)).status, 409)
    assert.equal(appA.tools.has('lb_execute_ticket'), false)
  } finally { await dispose(appA) }
  const appAReload = await open(planA, serviceA)
  try {
    await activity(appAReload, MODE, pipeline, 'duplicate')
    const report = await ok(action(appAReload, list))
    assert.deepEqual(report.schedule, { slotMs: planA.slotMs, state: 'duplicate' })
    assert.deepEqual(report.drafts, [])
    expectFeedback(report.feedback, { total: 1, unclassified: 1 })
  } finally { await dispose(appAReload) }
  assert.equal(callsA, 1)

  // B: a terminal worker failure stays distinct and creates no draft.
  const planB = plan(pipeline, MODE, 500)
  const appB = await open(planB, serviceB)
  try {
    const data = await waitFor(appB, list, 'denied')
    assert.equal(callsB, 1)
    assert.equal(data.schedule.code, 'RESEARCH_FAILED')
    assert.deepEqual(data.drafts, [])
    expectFeedback(data.feedback, { total: 2, unclassified: 1, failed: 1 })
  } finally { await dispose(appB) }
  const appBReload = await open(planB, serviceB)
  try {
    await activity(appBReload, MODE, pipeline, 'duplicate')
    const report = await ok(action(appBReload, list))
    assert.deepEqual(report.schedule, { slotMs: planB.slotMs, state: 'duplicate' })
    expectFeedback(report.feedback, { total: 2, unclassified: 1, failed: 1 })
  } finally { await dispose(appBReload) }
  assert.equal(callsB, 1)

  // C: a later slot runs successfully, operator dismisses it, and another reload never retries.
  const planC = plan(pipeline, MODE, 500)
  const appC = await open(planC, serviceC)
  let draftC
  try {
    const data = await waitFor(appC, list, 'draft-recorded')
    assert.equal(callsC, 1)
    assert.equal(data.drafts.length, 1)
    draftC = data.drafts[0].runId
    assert.notEqual(draftA, draftC)
    expectFeedback(data.feedback, { total: 3, unclassified: 2, failed: 1 })
    await assertForgedReviewRefused(appC, list, draftC)
    assert.deepEqual(await ok(action(appC, reviewRequest(list, draftC, 'dismiss'))), { runId: draftC, status: 'dismissed' })
    const afterDismiss = await ok(action(appC, list))
    assert.deepEqual(afterDismiss.drafts, [])
    expectFeedback(afterDismiss.feedback, { total: 3, unclassified: 2, failed: 1 })
    await assertPublicSurface(appC, pipeline, 'draft-recorded')
  } finally { await dispose(appC) }
  const appCReload = await open(planC, serviceC)
  try {
    await activity(appCReload, MODE, pipeline, 'duplicate')
    const report = await ok(action(appCReload, list))
    assert.deepEqual(report.schedule, { slotMs: planC.slotMs, state: 'duplicate' })
    assert.deepEqual(report.drafts, [])
    expectFeedback(report.feedback, { total: 3, unclassified: 2, failed: 1 })
  } finally { await dispose(appCReload) }
  assert.equal(callsC, 1)

  // D: the operator stops an armed slot before any claim; stop survives reload.
  const planD = plan(pipeline, MODE, 2000)
  const appD = await open(planD, serviceD)
  let stoppedStatus
  let lastFeedback
  try {
    const armed = await ok(action(appD, list))
    assert.equal(armed.schedule.state, 'armed')
    assert.equal(typeof armed.schedule.stopRef, 'string')
    const stopped = await ok(action(appD, {
      action: 'research-slot-stop', pipeline, mode: MODE, slotMs: planD.slotMs,
      stopRef: armed.schedule.stopRef, confirm: 'STOP_RESEARCH_SLOT',
    }))
    stoppedStatus = stopped.status
    assert.deepEqual(stopped, { pipeline, mode: MODE, slotMs: planD.slotMs, status: 'operator-stopped' })
    const afterStop = await ok(action(appD, list))
    assert.deepEqual(afterStop.schedule, { slotMs: planD.slotMs, state: 'operator-stopped' })
    expectFeedback(afterStop.feedback, { total: 3, unclassified: 2, failed: 1 })
    assert.equal(callsD, 0)
    const snap = await ok(appD.call(`${prefix}/snapshot`))
    assert.deepEqual(snap.orders.rows, [])
    assert.equal(appD.tools.has('lb_execute_ticket'), false)
  } finally { await dispose(appD) }
  const appDReload = await open(planD, serviceD)
  try {
    await activity(appDReload, MODE, pipeline, 'stopped')
    const report = await ok(action(appDReload, list))
    assert.deepEqual(report.schedule, { slotMs: planD.slotMs, state: 'operator-stopped' })
    assert.deepEqual(report.drafts, [])
    expectFeedback(report.feedback, { total: 3, unclassified: 2, failed: 1 })
    lastFeedback = report.feedback
  } finally { await dispose(appDReload) }
  assert.equal(callsD, 0)

  let claimRows
  let stopRows
  const db = new DatabaseSync(claims, { readOnly: true })
  try {
    claimRows = db.prepare('SELECT task_id, slot_ms, claimed_at_ms FROM one_shot_claim ORDER BY slot_ms').all().map(row => ({ ...row }))
    stopRows = db.prepare('SELECT task_id, slot_ms, mode, pipeline, dispatching FROM research_stop ORDER BY slot_ms').all().map(row => ({ ...row }))
  } finally { db.close() }
  assert.deepEqual(claimRows.map(({ task_id, slot_ms }) => ({ task_id, slot_ms })), [planA, planB, planC].map(p => ({ task_id: p.taskId, slot_ms: p.slotMs })))
  const claimPlans = [planA, planB, planC]
  claimRows.forEach((row, index) => {
    assert.ok(Number.isSafeInteger(row.claimed_at_ms))
    assert.ok(row.claimed_at_ms >= row.slot_ms)
    assert.ok(row.claimed_at_ms <= row.slot_ms + claimPlans[index].maxLagMs)
  })
  assert.deepEqual(stopRows, [{ task_id: planD.taskId, slot_ms: planD.slotMs, mode: MODE, pipeline, dispatching: 0 }])

  const crash = await coldCrash()
  assert.equal(callsA + callsB + callsC + callsD, 3)
  assert.equal(callbacks, 3)
  assert.deepEqual(writes, { submit: 0, replace: 0, cancel: 0 })
  assert.deepEqual(fake.state.orders, [])
  assert.deepEqual(fake.state.submitted, [])
  assert.deepEqual(fake.state.cancelled, [])
  assert.equal(stoppedStatus, 'operator-stopped')

  return {
    claims: claimRows.length,
    calls: callsA + callsB + callsC + callsD,
    unclassified: lastFeedback.unclassified,
    failed: lastFeedback.failed,
    stoppedBeforeClaim: stoppedStatus === 'operator-stopped' && callsD === 0 && !claimRows.some(row => row.slot_ms === planD.slotMs),
    unknown: crash.unknown,
    retries: crash.retries,
  }
}

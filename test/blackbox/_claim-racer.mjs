// Test-only racer for research-claim-race.mjs. It imports the real timer and
// uses the real local SQLite file, with only wall/monotonic clocks and the
// timer's scheduler supplied by the parent. CLAIM_RACE_FAULT is a harness
// self-check hook, never a production option.
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import readline from 'node:readline'
import { TrustedOneShotTimer } from '../../lib/team/trusted-one-shot-timer.js'

const fault = process.env.CLAIM_RACE_FAULT ?? ''
const emit = message => process.stdout.write(`${JSON.stringify({ claimRacer: 1, ...message })}\n`)

function probe(dbPath, taskId, slotMs) {
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const row = db.prepare('SELECT task_id, slot_ms, claimed_at_ms FROM one_shot_claim WHERE task_id = ? AND slot_ms = ?')
      .get(taskId, slotMs)
    return { ok: true, row: row ? { task_id: row.task_id, slot_ms: row.slot_ms, claimed_at_ms: row.claimed_at_ms } : null }
  } catch (error) {
    return { ok: false, code: error?.code ?? 'READ_FAILED' }
  } finally {
    try { db?.close() } catch {}
  }
}

let initialized = false
let releaseHandler = null

function initialize(config) {
  const { dbPath, taskId, slotMs, maxLagMs, startWall, startMono, side } = config
  let wall = startWall
  let mono = startMono
  let calls = 0
  let scheduled = null
  let scheduledDelay = null
  const dispatchInputs = []
  const dispatchObservations = []

  const dispatch = input => {
    calls++
    dispatchInputs.push({ task_id: input?.taskId, slot_ms: input?.slotMs })
    dispatchObservations.push(probe(dbPath, taskId, slotMs))
  }
  const schedule = (delayMs, callback) => {
    scheduled = callback
    scheduledDelay = delayMs
    return () => { if (scheduled === callback) scheduled = null }
  }
  const timer = new TrustedOneShotTimer({
    dbPath, taskId, slotMs, maxLagMs, dispatch,
    now: () => wall, monotonicNow: () => mono, schedule,
  })
  const result = extra => ({
    type: 'result', side, pid: process.pid, state: timer.state, calls,
    dispatchInputs, dispatchObservations, scheduledDelay, ...extra,
  })
  const armed = timer.arm()

  releaseHandler = async release => {
    if (fault === 'hang') return
    if (fault === 'malformed') {
      process.stdout.write('this is not a claim-racer protocol line\n')
      return
    }
    if (typeof scheduled !== 'function') {
      emit(result({ type: 'error', code: 'TIMER_NOT_ARMED' }))
      return
    }
    wall = release.wall
    mono = release.mono
    const started = performance.now()
    scheduled()
    const stateAfterFirstWake = timer.state
    scheduled()
    const stateAfterSecondWake = timer.state
    await Promise.resolve()
    await new Promise(resolve => setImmediate(resolve))
    const callbackMs = Number((performance.now() - started).toFixed(3))
    const duplicateObservation = timer.state === 'duplicate' || stateAfterSecondWake === 'duplicate'
      ? probe(dbPath, taskId, slotMs)
      : null
    emit(result({ stateAfterFirstWake, stateAfterSecondWake, callbackMs, duplicateObservation }))
  }

  if (fault === 'early-exit') process.exit(7)
  emit({ type: 'ready', side, pid: process.pid, armed, scheduledDelay })
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', line => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    emit({ type: 'error', code: 'BAD_PARENT_MESSAGE' })
    return
  }
  if (message?.type === 'init') {
    if (initialized) {
      emit({ type: 'error', code: 'DUPLICATE_INIT' })
      return
    }
    initialized = true
    try {
      initialize(message)
    } catch (error) {
      emit({ type: 'error', code: 'INIT_FAILED', detail: String(error?.message ?? error).slice(0, 200) })
    }
  } else if (message?.type === 'release') {
    if (typeof releaseHandler !== 'function') {
      emit({ type: 'error', code: 'RELEASE_BEFORE_INIT' })
      return
    }
    Promise.resolve(releaseHandler(message)).catch(error => {
      emit({ type: 'error', code: 'RELEASE_FAILED', detail: String(error?.message ?? error).slice(0, 200) })
    })
  } else if (message?.type === 'exit') {
    input.close()
    process.exit(0)
  }
})

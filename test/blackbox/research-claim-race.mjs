// Two independent child processes use the real timer and a real local SQLite
// file. Clocks are controlled inputs; callbackMs and groupMs are real time.
// No network, broker, credentials, model or production schedule is involved.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { DatabaseSync } from 'node:sqlite'

const RACER = fileURLToPath(new URL('./_claim-racer.mjs', import.meta.url))
const GROUPS = 20
const TASK_ID = 'claim-race-task'
const SLOT_MS = 1000
const MAX_LAG_MS = 200
const START_WALL = 900
const START_MONO = 900
const OLD_TASK = 'claim-race-existing-row'
const OLD_SLOT = 500
const OLD_START = 400
const MAX_STDOUT_BYTES = 16_384
const COMMAND_BUDGET_MS = 78_000
const OPERATION_CAP_MS = 10_000

class RaceError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code)
    this.code = code
  }
}
const codeOf = error => error instanceof RaceError ? error.code : 'GROUP_ERROR'
const brief = error => (error instanceof RaceError ? error.message : String(error?.message ?? error))
  .replace(/\s+/gu, ' ').slice(0, 220)

function wake(handle) {
  for (const listener of [...handle.listeners]) listener()
}

function spawnRacer(root, side, fault) {
  // Do not inherit user configuration, NODE_OPTIONS, preloads or credentials.
  const env = {
    ELECTRON_RUN_AS_NODE: '1', HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root,
    APPDATA: root, LOCALAPPDATA: root,
  }
  for (const key of ['SystemRoot', 'WINDIR']) {
    if (typeof process.env[key] === 'string') env[key] = process.env[key]
  }
  if (fault) env.CLAIM_RACE_FAULT = fault
  const child = spawn(process.execPath, ['--no-warnings', RACER], {
    cwd: root, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
  })
  const handle = {
    child, side, pid: child.pid, messages: [], bad: null, stderr: '', stdoutBytes: 0,
    exit: null, close: null, error: null, listeners: new Set(),
  }
  child.stdin.on('error', () => {})
  child.stdout.on('data', chunk => {
    handle.stdoutBytes += chunk.length
    if (handle.stdoutBytes > MAX_STDOUT_BYTES) {
      handle.bad = 'stdout volume exceeded'
      wake(handle)
    }
  })
  readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
    if (handle.bad) return
    let message
    const expected = handle.messages.length === 0 ? 'ready' : handle.messages.length === 1 ? 'result' : null
    try {
      message = JSON.parse(line)
      if (!line.trim() || message?.claimRacer !== 1 || message.type !== expected ||
          message.side !== handle.side || message.pid !== handle.pid || message.scheduledDelay !== 100) {
        throw new Error('bad protocol')
      }
    } catch {
      handle.bad = 'non-protocol stdout or sequence mismatch'
      wake(handle)
      return
    }
    handle.messages.push(message)
    wake(handle)
  })
  child.stderr.on('data', chunk => {
    if (handle.stderr.length < 1000) handle.stderr += chunk.toString().slice(0, 1000 - handle.stderr.length)
  })
  child.on('error', error => { handle.error = error; wake(handle) })
  child.on('exit', (code, signal) => { handle.exit = { code, signal }; wake(handle) })
  child.on('close', (code, signal) => { handle.close = { code, signal }; wake(handle) })
  return handle
}

function waitOn(handle, timeoutMs, description, get) {
  return new Promise((resolve, reject) => {
    let timer
    const finish = (settle, value) => {
      clearTimeout(timer)
      handle.listeners.delete(check)
      settle(value)
    }
    const check = () => {
      if (handle.error) return finish(reject, new RaceError('CHILD_SPAWN_FAILED', handle.error.message))
      if (handle.bad !== null) return finish(reject, new RaceError('BAD_CHILD_OUTPUT', `${handle.side}: ${handle.bad}`))
      let value
      try { value = get() } catch (error) { return finish(reject, error) }
      if (value !== undefined) return finish(resolve, value)
    }
    timer = setTimeout(() => finish(reject, new RaceError('RACE_TIMEOUT', `${handle.side}: ${description} within ${timeoutMs}ms`)), timeoutMs)
    handle.listeners.add(check)
    check()
  })
}

function waitMessage(handle, type, timeoutMs) {
  return waitOn(handle, timeoutMs, type, () => {
    const found = handle.messages.find(message => message.type === type)
    if (found) return found
    if (handle.exit) throw new RaceError('CHILD_EXIT_EARLY', `${handle.side} exit=${handle.exit.code}/${handle.exit.signal}`)
  })
}

function waitClose(handle, timeoutMs) {
  return waitOn(handle, timeoutMs, 'close', () => handle.close ?? undefined)
}

function waitExitOnly(handle, timeoutMs) {
  if (handle.exit) return Promise.resolve(handle.exit)
  if (handle.error) return Promise.reject(new RaceError('CHILD_SPAWN_FAILED', handle.error.message))
  return new Promise(resolve => {
    let timer
    const check = () => {
      if (!handle.exit) return
      clearTimeout(timer)
      handle.listeners.delete(check)
      resolve(handle.exit)
    }
    timer = setTimeout(() => { handle.listeners.delete(check); resolve(null) }, timeoutMs)
    handle.listeners.add(check)
    check()
  })
}

async function killAndWait(handle) {
  if (!handle || handle.exit || handle.error) return
  try { handle.child.kill('SIGKILL') } catch {}
  await waitExitOnly(handle, 2500)
  if (!handle.exit) {
    try { handle.child.kill('SIGKILL') } catch {}
    await waitExitOnly(handle, 500)
  }
}

function send(handle, message) {
  if (handle.exit || handle.error) throw new RaceError('CHILD_EXIT_EARLY', `${handle.side} is not running`)
  handle.child.stdin.write(`${JSON.stringify(message)}\n`)
}

function pick(message) {
  const { claimRacer, ...result } = message
  return result
}

async function stopPair(handles, timeoutMs = 3000) {
  for (const handle of handles) {
    if (!handle.exit && !handle.error) {
      try { handle.child.stdin.write('{"type":"exit"}\n') } catch {}
    }
  }
  const closes = await Promise.all(handles.map(handle => waitClose(handle, timeoutMs)))
  await new Promise(resolve => setImmediate(resolve))
  for (const [index, close] of closes.entries()) {
    const handle = handles[index]
    if (handle.bad !== null) throw new RaceError('BAD_CHILD_OUTPUT', `${handle.side}: ${handle.bad}`)
    if (handle.stderr.trim()) throw new RaceError('CHILD_STDERR', `${handle.side} wrote ${handle.stderr.length} bytes to stderr`)
    if (handle.messages.length !== 2 || handle.messages[0].type !== 'ready' || handle.messages[1].type !== 'result') {
      throw new RaceError('PROTOCOL_SEQUENCE', `${handle.side} messages=${handle.messages.map(message => message.type).join(',')}`)
    }
    if (close.code !== 0 || close.signal) throw new RaceError('CHILD_EXIT_BAD', `${handle.side} close=${close.code}/${close.signal}`)
  }
}

function noResidue(handles, primary) {
  if (handles.some(handle => !handle.exit && !handle.error)) {
    const residue = new RaceError('CHILD_RESIDUE', `${handles.filter(handle => !handle.exit && !handle.error).map(handle => handle.side).join(',')} did not exit`)
    if (primary) primary.cleanupFailed = true
    else primary = residue
  }
  return primary
}

async function runTimedPair({ root, dbPath, taskId, slotMs, maxLagMs, startWall, startMono, timeoutMs = 10_000,
  readyTimeoutMs = timeoutMs, resultTimeoutMs = timeoutMs, exitTimeoutMs = 3000, faults = {}, onSpawn, onReady }) {
  let a = null
  let b = null
  const base = { dbPath, taskId, slotMs, maxLagMs, startWall, startMono }
  let value = null
  let primary = null
  try {
    a = spawnRacer(root, 'A', faults.A)
    b = spawnRacer(root, 'B', faults.B)
    onSpawn?.([a.pid, b.pid].filter(Number.isInteger))
    send(a, { type: 'init', ...base, side: 'A' })
    send(b, { type: 'init', ...base, side: 'B' })
    const ready = await Promise.all([waitMessage(a, 'ready', readyTimeoutMs), waitMessage(b, 'ready', readyTimeoutMs)])
    for (const item of ready) {
      if (item.armed !== true) throw new RaceError('ARM_FAILED', `${item.side}:${String(item.armed)}`)
    }
    if (onReady) await onReady()
    send(a, { type: 'release', wall: slotMs, mono: slotMs })
    send(b, { type: 'release', wall: slotMs, mono: slotMs })
    const results = await Promise.all([
      waitMessage(a, 'result', resultTimeoutMs).then(pick),
      waitMessage(b, 'result', resultTimeoutMs).then(pick),
    ])
    await stopPair([a, b], exitTimeoutMs)
    value = { results }
  } catch (error) { primary = error }
  await Promise.allSettled([killAndWait(a), killAndWait(b)])
  primary = noResidue([a, b].filter(Boolean), primary)
  if (primary) throw primary
  return value
}

async function runOne({ root, dbPath, taskId, slotMs, maxLagMs, startWall, startMono, side = 'S',
  timeoutMs = 10_000, readyTimeoutMs = timeoutMs, resultTimeoutMs = timeoutMs, exitTimeoutMs = 3000, checkReady }) {
  const handle = spawnRacer(root, side, '')
  let value = null
  let primary = null
  try {
    send(handle, { type: 'init', dbPath, taskId, slotMs, maxLagMs, startWall, startMono, side })
    const ready = await waitMessage(handle, 'ready', readyTimeoutMs)
    if (ready.armed !== true) throw new RaceError('ARM_FAILED', `${side}:${String(ready.armed)}`)
    if (checkReady) await checkReady()
    send(handle, { type: 'release', wall: slotMs, mono: slotMs })
    value = pick(await waitMessage(handle, 'result', resultTimeoutMs))
    await stopPair([handle], exitTimeoutMs)
  } catch (error) { primary = error }
  await killAndWait(handle)
  primary = noResidue([handle], primary)
  if (primary) throw primary
  return value
}

function readRows(dbPath) {
  if (!existsSync(dbPath)) return []
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const table = db.prepare("SELECT 1 AS present FROM sqlite_schema WHERE type = 'table' AND name = 'one_shot_claim'").get()
    if (!table) return []
    return db.prepare('SELECT task_id, slot_ms, claimed_at_ms FROM one_shot_claim ORDER BY slot_ms, task_id')
      .all().map(row => ({ task_id: row.task_id, slot_ms: row.slot_ms, claimed_at_ms: row.claimed_at_ms }))
  } finally {
    try { db?.close() } catch {}
  }
}

function judgeRace({ mode, taskId, slotMs, claimedAtMs, before, after, results }) {
  if (!Array.isArray(before) || !Array.isArray(after) || !Array.isArray(results) || results.length !== 2) {
    throw new RaceError('MISSING_SIDE', `before=${before?.length} after=${after?.length} results=${results?.length}`)
  }
  const sides = results.map(result => result.side).sort()
  if (!isDeepStrictEqual(sides, ['A', 'B'])) throw new RaceError('SIDE_MISMATCH', sides.join(','))
  if (results.some(result => !Number.isInteger(result.calls) || result.calls < 0)) {
    throw new RaceError('BAD_CALL_COUNT', results.map(result => result.calls).join(','))
  }
  const totalCalls = results[0].calls + results[1].calls
  if (totalCalls === 0) throw new RaceError('NO_DISPATCH', 'both processes made zero dispatches')
  if (totalCalls > 1 || results.some(result => result.calls > 1)) {
    throw new RaceError('DUPLICATE_DISPATCH', results.map(result => result.calls).join('+'))
  }
  const winner = results.find(result => result.calls === 1)
  const loser = results.find(result => result !== winner)
  if (winner.state !== 'dispatched') throw new RaceError('DISPATCH_STATE_MISMATCH', `${winner.side}:${winner.state}`)
  if (!['failed', 'duplicate'].includes(loser.state)) throw new RaceError('LOSER_STATE', `${loser.side}:${loser.state}`)
  if (mode === 'fresh' && before.length !== 0) throw new RaceError('UNEXPECTED_BEFORE', `before=${before.length}`)
  const isNewKey = row => row.task_id === taskId && row.slot_ms === slotMs
  const newRows = after.filter(isNewKey)
  const oldAfter = after.filter(row => !isNewKey(row))
  if (mode === 'existing' && (oldAfter.length !== before.length || !isDeepStrictEqual(oldAfter, before))) {
    throw new RaceError('OLD_ROW_CHANGED', `before=${before.length} oldAfter=${oldAfter.length}`)
  }
  if (mode === 'fresh' && oldAfter.length !== 0) throw new RaceError('UNEXPECTED_ROW', `oldAfter=${oldAfter.length}`)
  if (after.length !== before.length + 1 || newRows.length !== 1) {
    throw new RaceError('ROW_COUNT', `before=${before.length} after=${after.length} new=${newRows.length}`)
  }
  const newRow = newRows[0]
  if (!isDeepStrictEqual(Object.keys(newRow).sort(), ['claimed_at_ms', 'slot_ms', 'task_id']) ||
      newRow.task_id !== taskId || newRow.slot_ms !== slotMs || newRow.claimed_at_ms !== claimedAtMs) {
    throw new RaceError('NEW_ROW_MISMATCH', JSON.stringify(newRow))
  }
  const reads = Array.isArray(winner.dispatchObservations) ? winner.dispatchObservations : []
  if (reads.length !== 1 || reads[0]?.ok !== true || !isDeepStrictEqual(reads[0].row, newRow)) {
    throw new RaceError('DISPATCH_READ_MISMATCH', `${winner.side} independent reads=${reads.length}`)
  }
  if (!isDeepStrictEqual(winner.dispatchInputs, [{ task_id: taskId, slot_ms: slotMs }])) {
    throw new RaceError('DISPATCH_INPUT_MISMATCH', winner.side)
  }
  if (loser.state === 'duplicate') {
    const proof = loser.duplicateObservation
    if (!proof || proof.ok !== true || !isDeepStrictEqual(proof.row, newRow)) {
      throw new RaceError('UNPROVEN_DUPLICATE', `${loser.side} could not independently read the existing row`)
    }
  }
  return { winner: winner.side, loser: loser.side, loserState: loser.state, newRow }
}

function judgeCoverage(groups, planned) {
  if (!Array.isArray(groups) || groups.length !== planned) throw new RaceError('MISSING_GROUPS', `got ${groups?.length ?? 0}/${planned}`)
  if (groups.some(group => !group.passed)) throw new RaceError('GROUP_FAILED', `failed=${groups.filter(group => !group.passed).length}/${planned}`)
  return true
}

function checkCounterexamples() {
  const row = { task_id: TASK_ID, slot_ms: SLOT_MS, claimed_at_ms: SLOT_MS }
  const oldRow = { task_id: OLD_TASK, slot_ms: OLD_SLOT, claimed_at_ms: OLD_SLOT }
  const winner = {
    side: 'A', state: 'dispatched', calls: 1, dispatchInputs: [{ task_id: TASK_ID, slot_ms: SLOT_MS }],
    dispatchObservations: [{ ok: true, row }],
  }
  const failed = { side: 'B', state: 'failed', calls: 0, dispatchInputs: [], dispatchObservations: [] }
  const duplicate = {
    side: 'B', state: 'duplicate', calls: 0, dispatchInputs: [], dispatchObservations: [],
    duplicateObservation: { ok: true, row },
  }
  const cases = [
    ['double-failure', () => judgeRace({
      mode: 'fresh', taskId: TASK_ID, slotMs: SLOT_MS, claimedAtMs: SLOT_MS, before: [], after: [],
      results: [{ ...failed, side: 'A' }, failed],
    }), 'NO_DISPATCH'],
    ['duplicate-dispatch', () => judgeRace({
      mode: 'fresh', taskId: TASK_ID, slotMs: SLOT_MS, claimedAtMs: SLOT_MS, before: [], after: [row],
      results: [winner, { ...winner, side: 'B' }],
    }), 'DUPLICATE_DISPATCH'],
    ['missing-group', () => judgeCoverage(Array.from({ length: GROUPS - 1 }, () => ({ passed: true })), GROUPS), 'MISSING_GROUPS'],
    ['old-row-rewritten', () => judgeRace({
      mode: 'existing', taskId: TASK_ID, slotMs: SLOT_MS, claimedAtMs: SLOT_MS,
      before: [oldRow], after: [{ ...oldRow, claimed_at_ms: OLD_SLOT + 1 }, row], results: [winner, failed],
    }), 'OLD_ROW_CHANGED'],
  ]
  let rejected = 0
  for (const [name, run, expected] of cases) {
    let actual = null
    try { run() } catch (error) { actual = error }
    if (!(actual instanceof RaceError) || actual.code !== expected) {
      throw new RaceError('PREDICATE_SELFTEST', `${name}: expected ${expected}, got ${actual?.code ?? 'accepted'}`)
    }
    rejected++
  }
  judgeRace({ mode: 'fresh', taskId: TASK_ID, slotMs: SLOT_MS, claimedAtMs: SLOT_MS, before: [], after: [row], results: [winner, failed] })
  judgeRace({ mode: 'fresh', taskId: TASK_ID, slotMs: SLOT_MS, claimedAtMs: SLOT_MS, before: [], after: [row], results: [winner, duplicate] })
  judgeRace({ mode: 'existing', taskId: TASK_ID, slotMs: SLOT_MS, claimedAtMs: SLOT_MS, before: [oldRow], after: [oldRow, row], results: [winner, failed] })
  return { rejected, total: cases.length }
}

function alive(pid) {
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}
async function noAlive(pids, timeoutMs = 500) {
  const end = Date.now() + timeoutMs
  let list = pids.filter(alive)
  while (list.length && Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 10))
    list = pids.filter(alive)
  }
  return list
}
function removeRoot(root) {
  let error = null
  try { rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch (caught) { error = caught }
  return { ok: error === null && !existsSync(root), error }
}
async function withTempRoot(prefix, run) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  let value = null
  let primary = null
  try { value = await run(root) } catch (error) { primary = error }
  const cleaned = removeRoot(root)
  if (!cleaned.ok) {
    if (primary) {
      primary.cleanupFailed = true
      primary.cleanupError = brief(cleaned.error ?? 'root still exists')
    } else {
      primary = new RaceError('TEMP_LEFTOVER', brief(cleaned.error ?? 'root still exists'))
    }
  }
  if (primary) throw primary
  return value
}

async function checkSupervisor() {
  const cases = [
    { name: 'early-exit', faults: { A: 'early-exit' }, code: 'CHILD_EXIT_EARLY', readyTimeoutMs: 5000, resultTimeoutMs: 5000, readySeen: false },
    { name: 'hang-after-ready', faults: { A: 'hang' }, code: 'RACE_TIMEOUT', readyTimeoutMs: 5000, resultTimeoutMs: 250, readySeen: true },
    { name: 'malformed-output', faults: { A: 'malformed' }, code: 'BAD_CHILD_OUTPUT', readyTimeoutMs: 5000, resultTimeoutMs: 3000, readySeen: true },
  ]
  let rejected = 0
  let residualPids = 0
  let tempLeft = 0
  for (const test of cases) {
    try {
      await withTempRoot('lt-claim-supervisor-', async root => {
        const pids = []
        let error = null
        let readyCount = 0
        try {
          await runTimedPair({
            root, dbPath: join(root, 'claims.sqlite'), taskId: TASK_ID, slotMs: SLOT_MS, maxLagMs: MAX_LAG_MS,
            startWall: START_WALL, startMono: START_MONO, readyTimeoutMs: test.readyTimeoutMs,
            resultTimeoutMs: test.resultTimeoutMs, faults: test.faults, onSpawn: spawned => pids.push(...spawned),
            onReady: () => { readyCount++ },
          })
        } catch (caught) { error = caught }
        if (!error) throw new RaceError('SUPERVISOR_SELFTEST', `${test.name} unexpectedly resolved`)
        if (error.code !== test.code) {
          throw new RaceError('SUPERVISOR_SELFTEST', `${test.name}: expected ${test.code}, got ${error.code}`)
        }
        if (test.readySeen && readyCount !== 1) {
          throw new RaceError('SUPERVISOR_SELFTEST', `${test.name}: ready barrier not reached`)
        }
        if (!test.readySeen && readyCount !== 0) {
          throw new RaceError('SUPERVISOR_SELFTEST', `${test.name}: ready unexpectedly reached`)
        }
        const still = await noAlive(pids)
        if (still.length) {
          residualPids += still.length
          throw new RaceError('SUPERVISOR_RESIDUE', `${test.name} left ${still.length} child process(es)`)
        }
        rejected++
      })
    } catch (error) {
      if (error?.code === 'TEMP_LEFTOVER' || error?.cleanupFailed) tempLeft++
      throw error
    }
  }
  return { rejected, total: cases.length, residualPids, tempLeft }
}

const SEED_ROW = { task_id: OLD_TASK, slot_ms: OLD_SLOT, claimed_at_ms: OLD_SLOT }

async function seedExisting({ root, dbPath, timeoutFor }) {
  const seed = await runOne({
    root, dbPath, taskId: OLD_TASK, slotMs: OLD_SLOT, maxLagMs: MAX_LAG_MS,
    startWall: OLD_START, startMono: OLD_START, side: 'S', timeoutMs: timeoutFor(),
    checkReady: () => {
      if (existsSync(dbPath)) throw new RaceError('DB_CREATED_BEFORE_TRIGGER', 'seed database exists before release')
    },
  })
  const read = seed.dispatchObservations?.[0]
  if (seed.state !== 'dispatched' || seed.calls !== 1 || read?.ok !== true || !isDeepStrictEqual(read.row, SEED_ROW)) {
    throw new RaceError('SEED_FAILED', `state=${seed.state} calls=${seed.calls}`)
  }
  const rows = readRows(dbPath)
  if (!isDeepStrictEqual(rows, [SEED_ROW])) throw new RaceError('SEED_ROW_MISMATCH', `rows=${rows.length}`)
  return rows
}

async function runGroup({ mode, root, timeoutFor }) {
  const dbPath = join(root, 'claims.sqlite')
  const before = []
  const progress = { seedProcesses: 0, initialResults: null, confirmed: false, reopenResults: null }
  try {
    if (mode === 'existing') {
      progress.seedProcesses = 1
      before.push(...await seedExisting({ root, dbPath, timeoutFor }))
    }
    const initial = await runTimedPair({
      root, dbPath, taskId: TASK_ID, slotMs: SLOT_MS, maxLagMs: MAX_LAG_MS,
      startWall: START_WALL, startMono: START_MONO, timeoutMs: timeoutFor(),
      onReady: async () => {
        if (mode === 'fresh' && existsSync(dbPath)) throw new RaceError('DB_CREATED_BEFORE_TRIGGER', 'claim database exists before release')
        if (mode === 'existing' && !isDeepStrictEqual(readRows(dbPath), before)) {
          throw new RaceError('DB_CHANGED_BEFORE_TRIGGER', 'existing rows changed while only armed')
        }
      },
    })
    progress.initialResults = initial.results
    const after = readRows(dbPath)
    const judged = judgeRace({ mode, taskId: TASK_ID, slotMs: SLOT_MS, claimedAtMs: SLOT_MS, before, after, results: initial.results })
    progress.confirmed = true

    // Sequential reopens: a zero-wait second opener may legitimately lose the
    // lock with "failed"; starting after the first has closed requires both
    // reopeners to prove an existing row and produce duplicate with no dispatch.
    for (const side of ['A', 'B']) {
      const result = await runOne({
        root, dbPath, taskId: TASK_ID, slotMs: SLOT_MS, maxLagMs: MAX_LAG_MS,
        startWall: START_WALL, startMono: START_MONO, side, timeoutMs: timeoutFor(),
      })
      progress.reopenResults = [...(progress.reopenResults ?? []), result]
      if (result.state !== 'duplicate' || result.calls !== 0 || result.dispatchObservations?.length) {
        throw new RaceError('REOPEN_NOT_DUPLICATE', `${side}:${result.state}/${result.calls}`)
      }
      const proof = result.duplicateObservation
      if (!proof || proof.ok !== true || !isDeepStrictEqual(proof.row, judged.newRow)) {
        throw new RaceError('UNPROVEN_DUPLICATE', `reopen ${side} could not read the existing row`)
      }
    }
    if (!isDeepStrictEqual(readRows(dbPath), after)) throw new RaceError('ROWS_CHANGED_ON_REOPEN', 'rows changed after confirmed reopen')
    return { judged, progress }
  } catch (error) {
    error.progress = progress
    throw error
  }
}

function statsOf(values) {
  const finite = values.filter(Number.isFinite)
  if (!finite.length) return { n: 0, minMs: null, avgMs: null, maxMs: null }
  return {
    n: finite.length,
    minMs: Number(Math.min(...finite).toFixed(3)),
    avgMs: Number((finite.reduce((sum, value) => sum + value, 0) / finite.length).toFixed(3)),
    maxMs: Number(Math.max(...finite).toFixed(3)),
  }
}
const stateText = states => Object.keys(states).sort().map(key => `${key}:${states[key]}`).join(',') || 'none'

async function main() {
  const mode = process.argv[2]
  if (!['fresh', 'existing'].includes(mode)) {
    console.error('usage: node test/blackbox/research-claim-race.mjs fresh|existing')
    process.exitCode = 2
    return
  }
  const startedAt = Date.now()
  const deadline = startedAt + COMMAND_BUDGET_MS
  const counterexamples = checkCounterexamples()
  const supervisor = await checkSupervisor()
  if (supervisor.rejected !== supervisor.total || supervisor.residualPids || supervisor.tempLeft) {
    throw new RaceError('SUPERVISOR_SELFTEST', JSON.stringify(supervisor))
  }

  const groups = []
  const stats = {
    initialProcesses: 0, initialDispatches: 0, initialStates: {},
    confirmedGroups: 0, reopenProcesses: 0, reopenDispatches: 0, reopenStates: {},
  }
  const timings = { callbackMs: [], groupMs: [] }
  let groupCleanupFailures = 0

  const absorb = progress => {
    if (!progress) return
    for (const [phase, resultsKey, countKey, statesKey] of [
      ['initial', 'initialResults', 'initialProcesses', 'initialStates'],
      ['reopen', 'reopenResults', 'reopenProcesses', 'reopenStates'],
    ]) {
      if (!Array.isArray(progress[resultsKey])) continue
      stats[countKey] += progress[resultsKey].length
      for (const result of progress[resultsKey]) {
        const state = String(result.state ?? 'missing')
        stats[statesKey][state] = (stats[statesKey][state] ?? 0) + 1
        if (Number.isInteger(result.calls)) stats[phase === 'initial' ? 'initialDispatches' : 'reopenDispatches'] += result.calls
        if (Number.isFinite(result.callbackMs)) timings.callbackMs.push(result.callbackMs)
      }
    }
    if (progress.confirmed) stats.confirmedGroups++
  }
  const timeoutFor = () => {
    const remaining = deadline - Date.now() - 500
    if (remaining < 250) throw new RaceError('BUDGET_EXHAUSTED', `${Math.max(0, remaining)}ms remains`)
    return Math.min(OPERATION_CAP_MS, remaining)
  }

  for (let index = 0; index < GROUPS; index++) {
    if (deadline - Date.now() < 1500) break
    const groupStart = Date.now()
    let outcome = null
    let error = null
    try {
      outcome = await withTempRoot('lt-claim-race-', root => runGroup({ mode, root, timeoutFor }))
    } catch (caught) { error = caught }
    timings.groupMs.push(Date.now() - groupStart)
    if (outcome) {
      absorb(outcome.progress)
      const { winner, loserState } = outcome.judged
      groups.push({
        index: index + 1, passed: true, winner, loserState,
        marker: `${winner}/${loserState === 'failed' ? 'F' : 'D'}`,
      })
    } else {
      absorb(error?.progress)
      if (error?.cleanupFailed || codeOf(error) === 'TEMP_LEFTOVER') groupCleanupFailures++
      const code = codeOf(error)
      const message = brief(error)
      groups.push({ index: index + 1, passed: false, code, message, marker: 'X' })
      console.error(`[claim-race] group ${index + 1}/${GROUPS} FAIL ${code}: ${message}`)
      if (error?.cleanupFailed) console.error(`[claim-race] group ${index + 1} cleanup failed: ${error.cleanupError ?? 'unknown'}`)
    }
  }

  const passed = groups.filter(group => group.passed).length
  const failed = groups.filter(group => !group.passed).length
  const missing = GROUPS - groups.length
  let coverage = 'PASS'
  try { judgeCoverage(groups, GROUPS) } catch (error) { coverage = codeOf(error) }
  const trace = Array.from({ length: GROUPS }, (_, index) => groups[index]?.marker ?? '-').join(' ')
  const residualTemp = supervisor.tempLeft + groupCleanupFailures
  const elapsedMs = Date.now() - startedAt
  const summary = {
    mode, status: coverage, trace,
    groups: { planned: GROUPS, attempted: groups.length, passed, failed, missing },
    initial: {
      processes: stats.initialProcesses, dispatches: stats.initialDispatches, states: stats.initialStates,
      newRowsConfirmed: stats.confirmedGroups, oldRowsPreserved: mode === 'existing' ? stats.confirmedGroups : 0,
    },
    reopen: {
      confirmedGroups: stats.confirmedGroups, processes: stats.reopenProcesses, dispatches: stats.reopenDispatches,
      states: stats.reopenStates, passedGroups: passed, rowsUnchanged: passed,
    },
    timing: { callbackMs: statsOf(timings.callbackMs), groupMs: statsOf(timings.groupMs), elapsedMs },
    checks: { counterexamples, supervisor, groupCleanupFailures },
  }
  console.log(`[claim-race] ${mode}: ${coverage} groups=${passed}/${GROUPS} passed failed=${failed} missing=${missing}`)
  console.log(`  trace(20): ${trace}`)
  console.log(`  initial: processes=${stats.initialProcesses}/40 dispatches=${stats.initialDispatches} states=${stateText(stats.initialStates)} newRowsConfirmed=${stats.confirmedGroups}/20`)
  if (mode === 'existing') console.log(`  old rows: preserved in passed groups=${stats.confirmedGroups}/20`)
  console.log(`  reopen(sequential): confirmedGroups=${stats.confirmedGroups}/20 processes=${stats.reopenProcesses}/40 dispatches=${stats.reopenDispatches} states=${stateText(stats.reopenStates)} passedGroups=${passed}/20`)
  console.log(`  timing: callbackMs ${JSON.stringify(summary.timing.callbackMs)}; groupMs ${JSON.stringify(summary.timing.groupMs)}; elapsedMs=${elapsedMs}`)
  console.log(`  checks: counterexamples=${counterexamples.rejected}/${counterexamples.total} rejected; supervisorFaults=${supervisor.rejected}/${supervisor.total} rejected; residualPids=${supervisor.residualPids}; residualTemp=${residualTemp}`)
  console.log(`[claim-race-summary] ${JSON.stringify(summary)}`)
  process.exitCode = coverage === 'PASS' && supervisor.residualPids === 0 && residualTemp === 0 ? 0 : 1
}

main().catch(error => {
  console.error(`[claim-race] FATAL ${codeOf(error)}: ${brief(error)}`)
  process.exitCode = 1
})

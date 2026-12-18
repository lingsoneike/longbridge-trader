// Offline acceptance for paper-team continuity (verify-paper-team-continuity T1/T5).
// The parent never imports the plugin or the scenario modules: it starts two
// isolated child processes, checks their fixed results against independent
// expectations, removes their temporary roots, and only then prints one JSON line.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const HERE = dirname(fileURLToPath(import.meta.url))
const CHILD = join(HERE, '_continuity-child.mjs')
const CHILD_TIMEOUT_MS = 70_000
const MAX_RESULT_BYTES = 256 * 1024
const MAX_CHILD_OUTPUT = 64 * 1024
const ROLES = ['pilot', 'research']

class FixedFailure extends Error {
  constructor(stage, category) {
    super('offline continuity acceptance failed')
    this.stage = stage
    this.category = category
  }
}

const SETTLEMENT = { gross: -10, fees: 29.5, net: -39.5, cash: 999960.5 }
const EXPECTED_WEEKS = [
  { scenario: 'full', expected: 55, completed: 55, noIntent: 54, failed: 0, missing: [], complete: true, settlement: SETTLEMENT },
  { scenario: 'monday', expected: 55, completed: 54, noIntent: 53, failed: 0, missing: ['2026-11-30T13:00+08:00'], complete: false, settlement: SETTLEMENT },
  { scenario: 'thursday', expected: 55, completed: 54, noIntent: 53, failed: 0, missing: ['2026-12-03T13:00+08:00'], complete: false, settlement: SETTLEMENT },
]
const EXPECTED_INTERRUPTIONS = { attempts: 2, slots: 1, recovered: 1, paused: true }
const EXPECTED_RESEARCH = { claims: 3, calls: 3, unclassified: 2, failed: 1, stoppedBeforeClaim: true, unknown: 1, retries: 0 }

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasExactKeys(value, keys) {
  if (!isRecord(value)) return false
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function matchesExact(actual, expected) {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false
    return expected.every((item, index) => matchesExact(actual[index], item))
  }
  if (isRecord(expected)) {
    if (!isRecord(actual)) return false
    const keys = Object.keys(expected)
    if (!hasExactKeys(actual, keys)) return false
    return keys.every(key => matchesExact(actual[key], expected[key]))
  }
  return Object.is(actual, expected)
}

function validatePilot(pilot) {
  if (!hasExactKeys(pilot, ['weeks', 'interruptions']) || !Array.isArray(pilot.weeks)
    || pilot.weeks.length !== EXPECTED_WEEKS.length) throw new FixedFailure('validate', 'PILOT_SHAPE')
  for (const row of pilot.weeks) {
    if (!hasExactKeys(row, ['scenario', 'expected', 'completed', 'noIntent', 'failed', 'missing', 'complete', 'settlement'])
      || !Array.isArray(row.missing) || !row.missing.every(item => typeof item === 'string')
      || typeof row.complete !== 'boolean'
      || !hasExactKeys(row.settlement, ['gross', 'fees', 'net', 'cash'])) throw new FixedFailure('validate', 'PILOT_SHAPE')
  }
  if (!hasExactKeys(pilot.interruptions, ['attempts', 'slots', 'recovered', 'paused'])) throw new FixedFailure('validate', 'PILOT_SHAPE')
  if (!matchesExact(pilot, { weeks: EXPECTED_WEEKS, interruptions: EXPECTED_INTERRUPTIONS })) {
    throw new FixedFailure('validate', 'PILOT_MISMATCH')
  }
}

function validateResearch(research) {
  if (!hasExactKeys(research, ['claims', 'calls', 'unclassified', 'failed', 'stoppedBeforeClaim', 'unknown', 'retries'])) {
    throw new FixedFailure('validate', 'RESEARCH_SHAPE')
  }
  if (!matchesExact(research, EXPECTED_RESEARCH)) throw new FixedFailure('validate', 'RESEARCH_MISMATCH')
}

function canonical(pilot, research) {
  return {
    schemaVersion: 1,
    scope: 'offline-paper',
    provesLiveOperation: false,
    linkedResearchTrades: false,
    checksPassed: true,
    research: {
      claims: research.claims,
      calls: research.calls,
      unclassified: research.unclassified,
      failed: research.failed,
      stoppedBeforeClaim: research.stoppedBeforeClaim,
      unknown: research.unknown,
      retries: research.retries,
    },
    weeks: pilot.weeks.map(row => ({
      scenario: row.scenario,
      expected: row.expected,
      completed: row.completed,
      noIntent: row.noIntent,
      failed: row.failed,
      missing: [...row.missing],
      complete: row.complete,
      settlement: {
        gross: row.settlement.gross,
        fees: row.settlement.fees,
        net: row.settlement.net,
        cash: row.settlement.cash,
      },
    })),
    interruptions: {
      attempts: pilot.interruptions.attempts,
      slots: pilot.interruptions.slots,
      recovered: pilot.interruptions.recovered,
      paused: pilot.interruptions.paused,
    },
    brokerWriteAttempts: 0,
  }
}

function childEnv(root) {
  const env = {
    PATH: '',
    ELECTRON_RUN_AS_NODE: '1',
    HOME: root,
    USERPROFILE: root,
    TMP: root,
    TEMP: root,
    TMPDIR: root,
  }
  for (const key of ['SystemRoot', 'WINDIR']) {
    if (typeof process.env[key] === 'string' && process.env[key]) env[key] = process.env[key]
  }
  const tz = process.env.TZ
  if (validTimeZone(tz)) env.TZ = tz
  return env
}

function validTimeZone(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(value)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0)
    return true
  } catch {
    return false
  }
}

// Node may print a one-time ExperimentalWarning for node:sqlite on stderr even
// in a healthy child. Tolerate only that known warning (and its trace hint);
// every other unexpected stderr byte is a failure and is never echoed.
function benignStderr(text) {
  const warning = '\\(node:\\d+\\) ExperimentalWarning: SQLite is an experimental feature(?: and might change at any time)?'
  const hint = '\\(Use `node --trace-warnings \\.\\.\\.` to show where the warning was created\\)'
  return new RegExp(`^(?:${warning})(?:\\r?\\n${hint})?(?:\\r?\\n)?$`).test(text)
}

function killTree(child) {
  if (!child || !child.pid) return
  if (process.platform === 'win32') {
    const taskkill = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'taskkill.exe') : 'taskkill'
    try {
      spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 })
    } catch {
      // Fall back to terminating the direct child below.
    }
    try { child.kill('SIGKILL') } catch { /* already gone */ }
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    try { child.kill('SIGKILL') } catch { /* already gone */ }
  }
}

function runChild(role, root) {
  const resultPath = join(root, 'result.json')
  let child
  try {
    child = spawn(process.execPath, [CHILD, role, resultPath], {
      cwd: root,
      env: childEnv(root),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
  } catch {
    throw new FixedFailure(role, 'SPAWN_FAILED')
  }
  return new Promise((resolve, reject) => {
    let settled = false
    let timedOut = false
    let outputLimited = false
    let stdoutBytes = 0
    let stderrBytes = 0
    const stderrChunks = []
    let timer = null
    const finish = (outcome) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      outcome.spawnError ? reject(new FixedFailure(role, 'SPAWN_FAILED')) : resolve({ role, outcome })
    }
    child.once('error', () => finish({ spawnError: true }))
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_CHILD_OUTPUT && !outputLimited) {
        outputLimited = true
        killTree(child)
      }
    })
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length
      if (stderrBytes > MAX_CHILD_OUTPUT && !outputLimited) {
        outputLimited = true
        killTree(child)
      }
      else if (stderrBytes <= MAX_CHILD_OUTPUT) stderrChunks.push(chunk)
    })
    child.once('close', (code, signal) => finish({ code, signal, timedOut, outputLimited, stdoutBytes, stderrBytes, stderrText: Buffer.concat(stderrChunks).toString('utf8') }))
    timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, CHILD_TIMEOUT_MS)
  }).then(({ outcome }) => {
    if (outcome.outputLimited) throw new FixedFailure(role, 'OUTPUT_LIMIT')
    if (outcome.timedOut) throw new FixedFailure(role, 'TIMEOUT')
    if (outcome.code !== 0 || outcome.signal) throw new FixedFailure(role, 'NONZERO_EXIT')
    if (outcome.stdoutBytes > 0) throw new FixedFailure(role, 'UNEXPECTED_STDOUT')
    if (outcome.stderrBytes > 0 && !benignStderr(outcome.stderrText)) throw new FixedFailure(role, 'UNEXPECTED_STDERR')
    let stat
    try {
      stat = lstatSync(resultPath)
    } catch {
      throw new FixedFailure(role, 'RESULT_MISSING')
    }
    if (!stat.isFile() || stat.size > MAX_RESULT_BYTES) throw new FixedFailure(role, 'RESULT_INVALID')
    let text
    try {
      text = readFileSync(resultPath, 'utf8')
    } catch {
      throw new FixedFailure(role, 'RESULT_UNREADABLE')
    }
    try {
      return JSON.parse(text)
    } catch {
      throw new FixedFailure(role, 'RESULT_INVALID')
    }
  })
}

async function removeTree(path) {
  if (!path) return true
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    } catch {
      // A short-lived file handle may still be draining; retry below.
    }
    if (!existsSync(path)) return true
    await delay(150)
  }
  return !existsSync(path)
}

async function main() {
  if (process.argv.length !== 2) throw new FixedFailure('arguments', 'UNEXPECTED_ARGUMENT')
  let base = null
  const roots = new Map()
  let value = null
  let failure = null
  try {
    try {
      base = mkdtempSync(join(tmpdir(), 'lbt-continuity-'))
      for (const role of ROLES) roots.set(role, mkdtempSync(join(base, `${role}-`)))
    } catch {
      throw new FixedFailure('setup', 'TEMP_CREATE_FAILED')
    }
    const settled = await Promise.all(ROLES.map(async (role) => {
      try {
        return { role, value: await runChild(role, roots.get(role)) }
      } catch (error) {
        return { role, error: error instanceof FixedFailure ? error : new FixedFailure(role, 'CHILD_FAILED') }
      }
    }))
    const failed = settled.find(item => item.error)
    if (failed) throw failed.error
    const pilot = settled.find(item => item.role === 'pilot').value
    const research = settled.find(item => item.role === 'research').value
    validatePilot(pilot)
    validateResearch(research)
    value = canonical(pilot, research)
  } catch (error) {
    failure = error instanceof FixedFailure ? error : new FixedFailure('internal', 'UNEXPECTED')
  }
  let cleanupOk = true
  for (const root of roots.values()) cleanupOk = (await removeTree(root)) && cleanupOk
  if (base) cleanupOk = (await removeTree(base)) && cleanupOk
  if (!failure && !cleanupOk) failure = new FixedFailure('cleanup', 'TEMP_NOT_REMOVED')
  if (failure) throw failure
  return value
}

let reported = false
function failFixed(stage, category) {
  if (reported) return
  reported = true
  try {
    process.stderr.write(`paper-team-continuity failed: stage=${stage} category=${category}\n`)
  } catch {
    // Nothing else may be written on failure.
  }
  process.exitCode = 1
}

process.on('uncaughtException', () => {
  failFixed('internal', 'UNEXPECTED')
  process.exit(1)
})
process.on('unhandledRejection', () => {
  failFixed('internal', 'UNEXPECTED')
  process.exit(1)
})

try {
  const result = await main()
  process.stdout.write(`${JSON.stringify(result)}\n`)
} catch (error) {
  const failure = error instanceof FixedFailure ? error : new FixedFailure('internal', 'UNEXPECTED')
  failFixed(failure.stage, failure.category)
}

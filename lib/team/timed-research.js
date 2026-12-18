import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { performance } from 'node:perf_hooks'
import { TrustedOneShotTimer } from './trusted-one-shot-timer.js'
import { researchStopped } from './research-stop.js'

const id = /^[A-Za-z0-9._:-]{1,96}(?![\s\S])/u
const pipelineId = /^PL\d{6,32}(?![\s\S])/u
const modeNames = new Set(['paper', 'broker-paper'])
const snapshotKeys = ['pipeline', 'mode', 'team', 'scopeFingerprint', 'sourceRevision', 'knowledgeRevision', 'modeRevision']
const knownErrors = new Set(['RESEARCH_EXPIRY_INVALID', 'RESEARCH_SCOPE_CHANGED', 'RESEARCH_SCOPE_UNAVAILABLE',
  'RESEARCH_SOURCE_UNAVAILABLE', 'RESEARCH_RUN_EXISTS', 'RESEARCH_GRANT_UNAVAILABLE', 'RESEARCH_SYMBOL_UNAVAILABLE',
  'RESEARCH_DRAFT_INVALID', 'RESEARCH_CONTEXT_INVALID', 'RESEARCH_STOPPED', 'RESEARCH_DEADLINE',
  'RESEARCH_CREDENTIAL_UNAVAILABLE', 'RESEARCH_TAPE_UNAVAILABLE', 'RESEARCH_RELEASE_UNAVAILABLE'])
const error = code => Object.assign(new Error(code), { code })

function decodeWorkerResult(text) {
  if (typeof text !== 'string' || !text.isWellFormed() || Buffer.byteLength(text) > 4096) throw error('RESEARCH_DRAFT_INVALID')
  try { return JSON.parse(text) } catch { throw error('RESEARCH_DRAFT_INVALID') }
}

/**
 * Compose a trusted private timer with the plugin's synchronous draft authority.
 * Only a trusted Host should call this constructor, with a worker adapter that
 * enforces isolated native execution. `runWorker` receives no grant, DB handle,
 * credentials or order callback; only it can manage its worker process. No route
 * or schedule receipt can wake this object. Import/creation is inert.
 */
export function createTimedResearch({ drafts, dbPath, taskId, slotMs, maxLagMs, pipeline, mode,
  runBudgetMs = 60_000, runWorker, beforeRecord, now = Date.now, monotonicNow = () => performance.now(), schedule }) {
  if (typeof dbPath !== 'string' || !isAbsolute(dbPath) || typeof taskId !== 'string' || !id.test(taskId) ||
      typeof pipeline !== 'string' || !pipelineId.test(pipeline) || !modeNames.has(mode) ||
      !Number.isSafeInteger(runBudgetMs) || runBudgetMs <= 0 || runBudgetMs > 120_000 ||
      (beforeRecord !== undefined && typeof beforeRecord !== 'function') ||
      typeof runWorker !== 'function' || ['capture', 'authorize', 'record'].some(name => typeof drafts?.[name] !== 'function')) {
    throw new TypeError('Invalid timed research configuration')
  }
  const runId = 'timed:' + createHash('sha256').update(JSON.stringify([taskId, slotMs, pipeline, mode])).digest('hex')
  const controller = new AbortController()
  let snapshot
  let armed = false
  let outcome = null
  const finish = (status, code) => { outcome = Object.freeze(code ? { runId, status, code } : { runId, status }) }
  const fail = reason => {
    let code
    try { code = reason?.code } catch { /* Do not project arbitrary worker errors. */ }
    finish('denied', knownErrors.has(code) ? code : 'RESEARCH_FAILED')
  }

  const timer = new TrustedOneShotTimer({ dbPath, taskId, slotMs, maxLagMs, now, monotonicNow, schedule,
    async dispatch() {
      let grant, decision, tape
      let deadlineTimer
      let rejectOnAbort
      try {
        const start = now()
        const mono = monotonicNow()
        const expiresAt = start + runBudgetMs
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(expiresAt) || !Number.isFinite(mono)) throw error('RESEARCH_DEADLINE')
        const { signal } = controller
        const ensureDeadline = () => {
          signal.throwIfAborted()
          const wall = now()
          const monotonic = monotonicNow()
          if (!Number.isSafeInteger(wall) || !Number.isFinite(monotonic) || wall < start || wall >= expiresAt ||
              monotonic < mono || monotonic - mono >= runBudgetMs) throw error('RESEARCH_DEADLINE')
        }
        const ensureCurrent = () => {
          ensureDeadline()
          const current = drafts.capture(pipeline, mode)
          if (snapshotKeys.some(key => snapshot[key] !== current[key])) throw error('RESEARCH_SCOPE_CHANGED')
        }
        ensureDeadline()
        // Another Host may have stopped this slot after arming, before the claim.
        if (researchStopped(dbPath, { taskId, slotMs, pipeline, mode })) throw error('RESEARCH_STOPPED')
        // Authorization rechecks the arm-time snapshot and creates the unique run
        // before any worker prompt; timer claim alone has no draft authority.
        grant = drafts.authorize(snapshot, runId, expiresAt)
        ensureDeadline()
        const cancellation = new Promise((_, reject) => {
          rejectOnAbort = () => reject(signal.reason)
          signal.addEventListener('abort', rejectOnAbort, { once: true })
        })
        deadlineTimer = setTimeout(() => controller.abort(error('RESEARCH_DEADLINE')), runBudgetMs)
        const output = await Promise.race([
          cancellation,
          Promise.resolve().then(() => {
            ensureCurrent()
            const context = drafts.workerContext?.(snapshot)
            ensureDeadline()
            const input = Object.freeze({ pipeline, mode, runId, signal, ensureCurrent, ...(context ? { context } : {}) })
            return runWorker(input, (value, evidence) => {
              if (decision !== undefined || !['no-trade', 'insufficient-data'].includes(value)) throw error('RESEARCH_DRAFT_INVALID')
              decision = value
              tape = evidence
            })
          }),
        ])
        ensureDeadline()
        const dto = decodeWorkerResult(output)
        // The final worker checkpoint precedes promise settlement. Recheck in
        // this same synchronous turn, without passing the pin into draft data.
        const checked = beforeRecord?.()
        if (checked !== undefined) {
          void Promise.resolve(checked).catch(() => {})
          throw error('RESEARCH_SCOPE_UNAVAILABLE')
        }
        ensureDeadline()
        // Synchronous authoritative check+write; no retry on denials or faults.
        const written = drafts.record(snapshot, runId, grant, dto, decision, tape)
        if (written?.runId !== runId || written?.status !== 'pending') throw error('RESEARCH_FAILED')
        finish('pending')
      } catch (reason) {
        fail(reason)
        if (!controller.signal.aborted) controller.abort(error(outcome.code))
        // Best effort only: never cross a revoked scope, revive a grant, or
        // retry a run if storage is unavailable. Unconfirmed stays unknown.
        if (grant) {
          try { drafts.abandon?.(snapshot, runId, grant, outcome.code) } catch { /* fail closed */ }
        }
        throw error(outcome.code)
      } finally {
        clearTimeout(deadlineTimer)
        if (rejectOnAbort) controller.signal.removeEventListener('abort', rejectOnAbort)
      }
    },
  })

  return Object.freeze({
    get state() { return timer.state },
    get outcome() { return outcome },
    arm() {
      if (armed || controller.signal.aborted) return false
      armed = true
      try { snapshot = drafts.capture(pipeline, mode) } catch (reason) { fail(reason); return false }
      return timer.arm()
    },
    stop() {
      if (outcome || controller.signal.aborted) return false
      if (timer.cancel()) {
        controller.abort(error('RESEARCH_STOPPED'))
        finish('denied', 'RESEARCH_STOPPED')
        return true
      }
      if (timer.state !== 'dispatching') return false
      controller.abort(error('RESEARCH_STOPPED'))
      return true
    },
  })
}

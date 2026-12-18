import { randomUUID } from 'node:crypto'
import { createTimedResearch } from './timed-research.js'
import { researchSlotRecord, recordResearchStop } from './research-stop.js'
import { checkResearchRelease } from './research-release.js'
import { createCredentialResearchWorker, pinResearchCredentials, researchCredentialScope } from './research-credential-worker.js'

const workerKey = 'longbridgeIsolatedResearchWorker'
const keys = ['taskId', 'slotMs', 'pipeline', 'mode', 'maxLagMs']
const unavailable = code => Object.assign(new Error(code), { code })

export function parseTimedResearchPlan(raw) {
  if (!raw || typeof raw !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(raw)) ||
      Reflect.ownKeys(raw).length !== keys.length) return null
  const plan = {}
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(raw, key)
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) return null
    plan[key] = field.value
  }
  if (typeof plan.taskId !== 'string' || !/^[A-Za-z0-9._:-]{1,96}(?![\s\S])/u.test(plan.taskId) ||
      typeof plan.pipeline !== 'string' || !/^PL\d{6,32}(?![\s\S])/u.test(plan.pipeline) ||
      !['paper', 'broker-paper'].includes(plan.mode) || !Number.isSafeInteger(plan.slotMs) || plan.slotMs < 0 ||
      !Number.isSafeInteger(plan.maxLagMs) || plan.maxLagMs < 1 || plan.maxLagMs > 30_000) return null
  return Object.freeze(plan)
}

/** One plan from trusted Host configuration, never from an HTTP or Agent input. */
export function bindTimedResearchHost(ctx, { rawPlan, researchRuntime, paperOnly, effectiveMode, dbPath, getDrafts, readTape }) {
  const plan = parseTimedResearchPlan(rawPlan)
  if (!paperOnly || !plan) return null
  let run, bound, attempted = false, activation = 0
  const stopRef = randomUUID()
  let stopState = null, recovered = null
  let inactive = 'worker-unavailable', scope = null
  const dedicated = researchRuntime !== undefined
  if (dedicated) {
    try { scope = researchCredentialScope(researchRuntime, plan) } catch { inactive = 'runtime-invalid' }
    if (scope) ctx.on('credentials/record-updated', key => {
      if (key !== scope.key) return
      attempted = true
      activation++
      inactive = 'credential-changed'
      run?.stop()
    })
  }
  const dependency = dedicated ? 'credentials' : workerKey
  const refreshSlot = () => {
    try { recovered = researchSlotRecord(dbPath, plan) } catch { recovered = 'unknown' }
    return recovered
  }
  const modeChanged = () => {
    if (effectiveMode() !== plan.mode) {
      activation++
      run?.stop()
      if (bound) inactive = 'mode-mismatch'
      return
    }
    if (attempted) return
    // Check the durable slot even if this Host cannot bind a worker. Never
    // infer an outcome from the clock or look up drafts for public status.
    refreshSlot()
    if (recovered) { attempted = true; return }
    if (plan.slotMs <= Date.now()) { attempted = true; inactive = 'stale'; return }
    if (!bound) return
    attempted = true
    const handle = bound
    const token = ++activation
    const current = () => activation === token && bound === handle && effectiveMode() === plan.mode
    const start = runtimePin => {
      const { child, service, pin: credentialPin, worker, runResearch } = handle
      try {
        run = createTimedResearch({ ...plan, dbPath, drafts: getDrafts(),
          beforeRecord: dedicated ? () => { runtimePin.assertCurrent(); if (!current() || !credentialPin.current(child.get(dependency))) throw unavailable('RESEARCH_SCOPE_UNAVAILABLE') } : undefined,
          async runWorker(request, onDecision) {
            const ensureCurrent = () => {
              const current = child.get(dependency)
              if (bound !== handle || (dedicated ? !credentialPin.current(current) : current !== service) ||
                  worker.runResearch !== runResearch) throw unavailable('RESEARCH_SCOPE_UNAVAILABLE')
              if (dedicated) runtimePin.assertCurrent()
              request.ensureCurrent()
            }
            ensureCurrent()
            if (request.context?.schema !== 'longbridge-research-input-v1') throw unavailable('RESEARCH_CONTEXT_INVALID')
            if (dedicated) {
              // Claimed first; revalidate the pinned identity and complete build
              // before any credential, market-data or worker I/O.
              await checkResearchRelease(scope, runtimePin)
              ensureCurrent()
            }
            const input = Object.freeze({ ...request, ensureCurrent, ...(dedicated ? { runtimePin } : {}) })
            // Ambient services can only supply a draft. Only the private release
            // proves a reader turn, never a decision field inside the draft.
            const output = dedicated ? await runResearch.call(worker, input, onDecision) : await runResearch.call(worker, input)
            ensureCurrent()
            return output
          },
        })
        run.arm()
      } catch {
        run?.stop()
        inactive = 'setup-failed'
      }
    }
    if (!dedicated) { start(undefined); return }
    // Version pinning performs a heavyweight, asynchronous read. Nothing may
    // arm if the mode, service registration or slot facts change while waiting.
    const isCurrent = () => { try { return current() } catch { return false } }
    void (async () => {
      try {
        let runtimePin
        try { runtimePin = await checkResearchRelease(scope) } catch {
          refreshSlot()
          if (isCurrent() && !recovered) inactive = 'release-unavailable'
          return
        }
        if (!isCurrent()) { refreshSlot(); return }
        try { runtimePin.assertCurrent() } catch {
          refreshSlot()
          if (isCurrent() && !recovered) inactive = 'release-unavailable'
          return
        }
        try {
          if (!handle.pin.current(handle.child.get(dependency))) {
            refreshSlot()
            if (!recovered) inactive = 'credential-unavailable'
            return
          }
        } catch {
          refreshSlot()
          if (!recovered) inactive = 'credential-unavailable'
          return
        }
        // Another Host may have stopped or claimed this slot while the
        // preflight was awaiting measurement. Those durable facts win over
        // every release diagnostic and must be re-read before returning.
        if (refreshSlot()) return
        if (plan.slotMs <= Date.now()) {
          if (!refreshSlot()) inactive = 'stale'
          return
        }
        if (!isCurrent()) { refreshSlot(); return }
        try { runtimePin.assertCurrent() } catch {
          refreshSlot()
          if (isCurrent() && !recovered) inactive = 'release-unavailable'
          return
        }
        if (!isCurrent()) { refreshSlot(); return }
        start(runtimePin)
      } catch {
        // No exception during the asynchronous preflight may escape as an
        // unhandled rejection or override an already recorded slot fact.
        refreshSlot()
        if (!recovered && isCurrent()) inactive = 'release-unavailable'
      }
    })()
  }
  modeChanged()
  ctx.inject([dependency], (child) => {
    // Never fall back to an injected worker after selecting a release. Service
    // replacement also must not rearm a previously attempted slot.
    if (attempted || (dedicated && !scope)) return
    const service = child.get(dependency)
    let worker, pin
    try {
      if (dedicated) pin = pinResearchCredentials(service)
      worker = dedicated ? createCredentialResearchWorker(pin, scope, readTape) : service
    }
    catch { inactive = 'credential-unavailable'; return }
    const runResearch = worker?.runResearch
    if (typeof runResearch !== 'function') return
    const handle = bound = { child, service, pin, worker, runResearch }
    child.effect(() => () => {
      if (bound === handle) {
        bound = undefined
        activation++
        inactive = 'worker-unavailable'
        run?.stop()
      }
    }, 'longbridge-trader: one-shot research')
    modeChanged()
  })
  function status(pipeline, mode) {
    if (pipeline !== plan.pipeline || mode !== plan.mode) return undefined
    if (stopState) return { slotMs:plan.slotMs, state:stopState }
    if (recovered) return { slotMs:plan.slotMs, state:recovered }
    if (!run && inactive === 'release-unavailable') return { slotMs:plan.slotMs, state:'denied', code:'RESEARCH_RELEASE_UNAVAILABLE' }
    const outcome = run?.outcome
    const state = outcome?.status === 'pending' ? 'draft-recorded' : outcome?.status ?? run?.state ?? inactive
    return { slotMs: plan.slotMs, state, ...(outcome?.code ? { code: outcome.code } : {}) }
  }
  const canStop = () => !stopState && !run?.outcome && ['armed','dispatching'].includes(run?.state) && effectiveMode() === plan.mode
  return Object.freeze({ modeChanged, status,
    operatorStatus(pipeline, mode) {
      const report = status(pipeline,mode)
      return report && canStop() ? { ...report, stopRef } : report
    },
    stopSlot({ pipeline, mode, slotMs, stopRef: ref }) {
      if (pipeline !== plan.pipeline || mode !== plan.mode || slotMs !== plan.slotMs || ref !== stopRef || !canStop()) return false
      const dispatching = run.state === 'dispatching'
      if (!run.stop()) return false
      // A failed disk write must not let this in-memory worker continue, or
      // suggest to the operator that a restart is safe.
      stopState = 'stop-unconfirmed'
      recordResearchStop(dbPath,plan,dispatching)
      stopState = 'operator-stopped'
      return true
    },
  })
}

import { createTimedResearch } from './timed-research.js'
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
export function bindTimedResearchHost(ctx, { rawPlan, researchRuntime, paperOnly, effectiveMode, dbPath, getDrafts }) {
  const plan = parseTimedResearchPlan(rawPlan)
  if (!paperOnly || !plan) return null
  let run, bound, attempted = false
  let inactive = 'worker-unavailable', scope = null
  const dedicated = researchRuntime !== undefined
  if (dedicated) {
    try { scope = researchCredentialScope(researchRuntime, plan) } catch { inactive = 'runtime-invalid' }
    if (scope) ctx.on('credentials/record-updated', key => {
      if (key !== scope.key) return
      attempted = true
      inactive = 'credential-changed'
      run?.stop()
    })
  }
  const dependency = dedicated ? 'credentials' : workerKey
  const modeChanged = () => {
    if (effectiveMode() !== plan.mode) {
      run?.stop()
      if (bound) inactive = 'mode-mismatch'
      return
    }
    if (!bound || attempted) return
    attempted = true
    if (plan.slotMs <= Date.now()) { inactive = 'stale'; return }
    const handle = bound
    const { child, service, pin, worker, runResearch } = handle
    try {
      run = createTimedResearch({ ...plan, dbPath, drafts: getDrafts(),
        async runWorker(request, onDecision) {
          const ensureCurrent = () => {
            const current = child.get(dependency)
            if (bound !== handle || (dedicated ? !pin.current(current) : current !== service) ||
                worker.runResearch !== runResearch) throw unavailable('RESEARCH_SCOPE_UNAVAILABLE')
            request.ensureCurrent()
          }
          ensureCurrent()
          if (request.context?.schema !== 'longbridge-research-input-v1') throw unavailable('RESEARCH_CONTEXT_INVALID')
          const input = Object.freeze({ ...request, ensureCurrent })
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
  ctx.inject([dependency], (child) => {
    // Never fall back to an injected worker after selecting a release. Service
    // replacement also must not rearm a previously attempted slot.
    if (attempted || (dedicated && !scope)) return
    const service = child.get(dependency)
    let worker, pin
    try {
      if (dedicated) pin = pinResearchCredentials(service)
      worker = dedicated ? createCredentialResearchWorker(pin, scope) : service
    }
    catch { inactive = 'credential-unavailable'; return }
    const runResearch = worker?.runResearch
    if (typeof runResearch !== 'function') return
    const handle = bound = { child, service, pin, worker, runResearch }
    child.effect(() => () => {
      if (bound === handle) {
        bound = undefined
        inactive = 'worker-unavailable'
        run?.stop()
      }
    }, 'longbridge-trader: one-shot research')
    modeChanged()
  })
  return Object.freeze({ modeChanged, status(pipeline, mode) {
    if (pipeline !== plan.pipeline || mode !== plan.mode) return undefined
    const outcome = run?.outcome
    const state = outcome?.status === 'pending' ? 'draft-recorded' : outcome?.status ?? run?.state ?? inactive
    return { slotMs: plan.slotMs, state, ...(outcome?.code ? { code: outcome.code } : {}) }
  } })
}

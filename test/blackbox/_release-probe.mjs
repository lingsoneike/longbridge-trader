import assert from 'node:assert/strict'

// Offline-only release/runtime fixture. It keeps the async pin contract of the
// real module: one opaque pin per fixed identity, checked against the exact
// build scope, and an observed version change is permanently invalid for that
// pin (even if the fixture is later restored to the original version).
const pins = new WeakMap()
const deny = () => { throw Object.assign(new Error('RESEARCH_RELEASE_UNAVAILABLE'), { code: 'RESEARCH_RELEASE_UNAVAILABLE' }) }
const fresh = () => ({
  calls: 0, failAt: 0, version: 'A', hook: null,
  launches: [], readerCalls: 0, reviewerCalls: 0, workerHooks: {}, readTape: null,
})
export const probe = {
  ...fresh(),
  reset() { Object.assign(this, fresh()) },
}

// Only the tape-boundary test redirects the Host's tape factory here.
export function createResearchTape() {
  assert.equal(typeof probe.readTape, 'function')
  return probe.readTape
}

function fixedScope(scope) {
  assert(scope && typeof scope === 'object')
  assert.equal(typeof scope.executable, 'string')
  assert.match(scope.sha256, /^[a-f0-9]{64}$/u)
  assert.equal(typeof scope.endpoint, 'string')
  assert(scope.endpoint.startsWith('https://no-network.invalid/'))
  assert.equal(typeof scope.model, 'string')
}

export function assertResearchPin(pin, { executable, sha256 }) {
  const original = pins.get(pin)
  if (!original || original.executable !== executable || original.sha256 !== sha256) {
    if (pin !== null && (typeof pin === 'object' || typeof pin === 'function')) pins.delete(pin)
    deny()
  }
  pin.assertCurrent()
}

export async function checkResearchRelease(scope, previous) {
  const call = ++probe.calls
  if (probe.hook) await probe.hook(scope, previous, call)
  if (call === probe.failAt) {
    if (previous !== undefined) pins.delete(previous)
    deny()
  }
  if (previous !== undefined) {
    assertResearchPin(previous, scope)
    return previous
  }
  fixedScope(scope)
  const version = probe.version
  const identity = Object.freeze({ runtime: 'offline-fixture', version })
  const record = { executable: scope.executable, sha256: scope.sha256, version, invalid: false }
  const pin = Object.freeze({ identity, assertCurrent() {
    if (record.invalid || probe.version !== record.version) {
      record.invalid = true
      pins.delete(pin)
      deny()
    }
  } })
  pins.set(pin, record)
  pin.assertCurrent()
  return pin
}

// Synthetic native worker used only when a black-box test redirects the
// credential worker's Windows launcher import to this fixture. It models the
// two sequential roles and invokes the real worker-provided checkpoints between
// them. Hooks let tests inject a version change at a precise boundary.
export function createWindowsResearchWorker(options) {
  if (typeof options?.ensureCurrent !== 'function' || options.runtimePin === undefined) {
    throw Object.assign(new Error('RESEARCH_WINDOWS_LAUNCH'), { code: 'RESEARCH_WINDOWS_LAUNCH' })
  }
  const { runtimePin, ensureCurrent } = options
  const launch = Object.freeze({ runtimePin, executable: options.executable, sha256: options.sha256 })
  probe.launches.push(launch)
  return Object.freeze({ async runResearch(request, onDecision) {
    const hooks = probe.workerHooks
    ensureCurrent()
    hooks.beforeReader?.(request, launch)
    ensureCurrent()
    probe.readerCalls++
    hooks.afterReader?.(request, launch)
    ensureCurrent()
    hooks.beforeReviewer?.(request, launch)
    ensureCurrent()
    probe.reviewerCalls++
    hooks.afterReviewer?.(request, launch)
    ensureCurrent()
    onDecision?.('no-trade')
    hooks.afterDecision?.(request, launch)
    ensureCurrent()
    await hooks.beforeResult?.(request, launch)
    return JSON.stringify({ symbol: '2801.HK', thesis: 'Synthetic draft only; this is not trade authorization.', confidence: 0.2 })
  } })
}

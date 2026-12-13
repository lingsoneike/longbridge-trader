import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { types } from 'node:util'
import { validateResearchModelConfig } from './research-model-transport.js'
import { createWindowsResearchWorker } from './research-windows-launch.js'

const denied = () => Object.assign(new Error('RESEARCH_CREDENTIAL_UNAVAILABLE'), { code: 'RESEARCH_CREDENTIAL_UNAVAILABLE' })
const fields = (obj, names) => {
  if (!obj || typeof obj !== 'object' || types.isProxy(obj) || ![Object.prototype, null].includes(Object.getPrototypeOf(obj)) ||
      Reflect.ownKeys(obj).length !== names.length) throw denied()
  return names.map(key => {
    const d = Object.getOwnPropertyDescriptor(obj, key)
    if (!d?.enumerable || !Object.hasOwn(d, 'value')) throw denied()
    return d.value
  })
}

// Non-secret, Host-only settings. No path, command, environment name or key
// reference is accepted. Changing the destination OR build selects a different
// record: the old token can never silently travel to the new destination.
export function researchCredentialScope(runtime, { mode, pipeline }) {
  const [release, sha256, endpoint, model] = fields(runtime, ['release', 'sha256', 'endpoint', 'model'])
  if (!['paper', 'broker-paper'].includes(mode) || typeof pipeline !== 'string' || !/^PL\d{6,32}$/u.test(pipeline) ||
      typeof release !== 'string' || !/^[0-9a-f]{32}$/u.test(release) ||
      typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(sha256)) throw denied()
  validateResearchModelConfig({ endpoint, model, apiKey: 'validation-only', timeoutMs: 20000 })
  const tag = createHash('sha256').update(JSON.stringify(['research-model-v1', mode, pipeline, release, sha256, endpoint, model])).digest('hex')
  const key = `longbridge-trader/research-${mode}-${pipeline.toLowerCase()}-${tag}`
  const executable = join(homedir(), 'AppData', 'Local', 'LongbridgeResearch', release, 'ResearchWindows.exe')
  return Object.freeze({ mode, pipeline, key, executable, sha256, endpoint, model })
}

// Installed Cordis returns a fresh tracing proxy for every service AND method
// lookup. Compare provider identity and implementation, not wrapper identity.
// Never invoke an unwrapped service: calls must retain their injected context.
function recordImplementation(service) {
  for (let owner = service; owner; owner = Object.getPrototypeOf(owner)) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, 'readRecord')
    if (descriptor) return descriptor.value
  }
}

export function pinResearchCredentials(service) {
  if (!service) throw denied()
  const traced = types.isProxy(service)
  const tracker = Symbol.for('cordis.tracker')
  const original = Symbol.for('cordis.original')
  const identity = value => {
    if (!traced) return value
    if (!types.isProxy(value) || value[tracker]?.associate !== 'credentials') return undefined
    return value[original]
  }
  const provider = identity(service)
  const implementation = recordImplementation(service)
  const read = service.readRecord
  if (!provider || typeof implementation !== 'function' || typeof read !== 'function' ||
      (!traced && read !== implementation)) throw denied()
  return Object.freeze({
    current(value) {
      return identity(value) === provider && recordImplementation(value) === implementation
    },
    readRecord(key) {
      if (recordImplementation(service) !== implementation) throw denied()
      return read.call(service, key)
    },
  })
}

// Never register this object globally. Only the private timer may use it,
// after durable slot claim and authorization. No environment fallback, no
// long-lived key cache and no credentials in the request passed to a Worker.
export function createCredentialResearchWorker(credentials, scope) {
  const read = credentials?.readRecord
  if (typeof read !== 'function') throw denied()
  const { key, executable, sha256, endpoint, model } = scope
  const currentConfig = async () => {
    try {
      if (credentials.readRecord !== read) throw denied()
      const [kind, apiKey] = fields(await read.call(credentials, key), ['kind', 'key'])
      if (kind !== 'api-key') throw denied()
      return validateResearchModelConfig({ endpoint, model, apiKey, timeoutMs: 20000 })
    } catch { throw denied() }
  }
  return Object.freeze({ async runResearch(request, onDecision) {
    if (request.mode !== scope.mode || request.pipeline !== scope.pipeline || request.context?.orderAuthority !== false) throw denied()
    const check = () => {
      request.signal.throwIfAborted()
      request.ensureCurrent()
      if (credentials.readRecord !== read) throw denied()
    }
    check()
    const config = await currentConfig()
    check()
    const worker = createWindowsResearchWorker({ executable, sha256, endpoint, model, readModelConfig: () => config })
    let decision
    const text = await worker.runResearch({ ...request, ensureCurrent: check }, value => { decision = value })
    check()
    // An observed change aborts the timer immediately. Also reject stale output
    // after an independent store edit, even if delivery of the event is late.
    const latest = await currentConfig()
    check()
    if (latest.apiKey !== config.apiKey) throw denied()
    if (decision !== 'no-trade' && decision !== 'insufficient-data') throw denied()
    onDecision?.(decision)
    return text
  } })
}

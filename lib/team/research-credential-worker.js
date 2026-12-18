import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { types } from 'node:util'
import { checkResearchFreshness, validateResearchModelConfig, validateResearchModelContext } from './research-model-transport.js'
import { createWindowsResearchWorker } from './research-windows-launch.js'
import { assertResearchPin, checkResearchRelease } from './research-release.js'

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
  const withTape = runtime && typeof runtime === 'object' && !types.isProxy(runtime) && Object.hasOwn(runtime, 'tapeSymbol')
  const [release, sha256, endpoint, model, tapeSymbol] = fields(runtime, ['release', 'sha256', 'endpoint', 'model', ...(withTape ? ['tapeSymbol'] : [])])
  if (withTape && (typeof tapeSymbol !== 'string' || !/^\d{1,5}\.HK$/u.test(tapeSymbol))) throw denied()
  if (!['paper', 'broker-paper'].includes(mode) || typeof pipeline !== 'string' || !/^PL\d{6,32}$/u.test(pipeline) ||
      typeof release !== 'string' || !/^[0-9a-f]{32}$/u.test(release) ||
      typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(sha256)) throw denied()
  validateResearchModelConfig({ endpoint, model, apiKey: 'validation-only', timeoutMs: 20000 })
  const purpose = withTape ? ['research-model-v2', 'longbridge-cli-trades', tapeSymbol] : ['research-model-v1']
  const tag = createHash('sha256').update(JSON.stringify([...purpose, mode, pipeline, release, sha256, endpoint, model])).digest('hex')
  const key = `longbridge-trader/research-${mode}-${pipeline.toLowerCase()}-${tag}`
  const executable = join(homedir(), 'AppData', 'Local', 'LongbridgeResearch', release, 'ResearchWindows.exe')
  return Object.freeze({ mode, pipeline, key, executable, sha256, endpoint, model, ...(withTape ? { tapeSymbol } : {}) })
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
export function createCredentialResearchWorker(credentials, scope, readTape) {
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
    if (request.mode !== scope.mode || request.pipeline !== scope.pipeline || request.context?.orderAuthority !== false ||
        request.context.schema !== 'longbridge-research-input-v1') throw denied()
    let context = validateResearchModelContext(request.context)
    if (scope.tapeSymbol && (typeof readTape !== 'function' || context.symbols.length !== 1 || context.symbols[0] !== scope.tapeSymbol)) throw denied()
    const check = () => {
      request.signal.throwIfAborted()
      assertResearchPin(request.runtimePin, scope)
      request.ensureCurrent()
      if (credentials.readRecord !== read) throw denied()
      checkResearchFreshness(context)
    }
    check()
    const config = await currentConfig()
    check()
    if (scope.tapeSymbol) {
      const data = await readTape(scope.pipeline, scope.mode, request.signal)
      check()
      if (data?.pipeline !== scope.pipeline || data.mode !== scope.mode || data.symbol !== scope.tapeSymbol || data.session !== 'open' ||
          data.state !== 'recent' || data.orderAuthority !== false || data.windowMs !== 60000) {
        throw Object.assign(new Error('RESEARCH_TAPE_UNAVAILABLE'), { code:'RESEARCH_TAPE_UNAVAILABLE' })
      }
      const { source, symbol, fetchedAt, validUntil, ticks } = data
      context = validateResearchModelContext({ ...context, schema:'longbridge-research-input-v2', factsAvailable:true,
        tape:{ source, symbol, fetchedAt, validUntil, ticks } })
      if ((await currentConfig()).apiKey !== config.apiKey) throw denied()
      check()
    }
    // A previously pinned rules-only release might not enforce rule expiry
    // between roles. Both protocols must match before any secret leaves here.
    await checkResearchRelease(scope, request.runtimePin)
    check()
    const worker = createWindowsResearchWorker({ executable, sha256, endpoint, model, readModelConfig: () => config,
      runtimePin: request.runtimePin, ensureCurrent: check })
    let decision
    const text = await worker.runResearch({ ...request, context, ensureCurrent: check }, value => { decision = value })
    check()
    // An observed change aborts the timer immediately. Also reject stale output
    // after an independent store edit, even if delivery of the event is late.
    const latest = await currentConfig()
    check()
    if (latest.apiKey !== config.apiKey) throw denied()
    if (decision !== 'no-trade' && decision !== 'insufficient-data') throw denied()
    onDecision?.(decision, context.tape)
    return text
  } })
}

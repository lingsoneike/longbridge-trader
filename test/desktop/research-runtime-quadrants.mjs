// Explicit-run, offline-only desktop fixture for the four research runtime cells.
// No production module is edited. A private temporary source tree is built into
// a private profile so the real credential scope and trusted release admission
// are exercised, with only a test-only SDK entry and one in-memory host approval.
import childProcess from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { constants as fsConstants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const offlineEndpoint = 'https://no-network.invalid/v1/chat/completions'
export const offlineModel = 'offline-model'
export const offlineApiKey = 'offline-only-not-a-secret'
export const offlineDraft = Object.freeze({
  symbol: '700.HK', thesis: 'Native offline bridge lacks market evidence.', confidence: 0.2,
})
export const cells = Object.freeze([
  Object.freeze({ id: 'paper-rules', mode: 'paper', pipeline: 'PL26010101', tape: false }),
  Object.freeze({ id: 'paper-tape', mode: 'paper', pipeline: 'PL26010101', tape: true }),
  Object.freeze({ id: 'broker-paper-rules', mode: 'broker-paper', pipeline: 'PL26010102', tape: false }),
  Object.freeze({ id: 'broker-paper-tape', mode: 'broker-paper', pipeline: 'PL26010102', tape: true }),
])
export const expectedRpc = Object.freeze([
  Object.freeze({ method: 'initialize', sessionId: null }),
  Object.freeze({ method: 'session/prompt', sessionId: 'lb-research-reader' }),
  Object.freeze({ method: 'session/wait', sessionId: 'lb-research-reader' }),
  Object.freeze({ method: 'session/prompt', sessionId: 'lb-research-reviewer' }),
  Object.freeze({ method: 'session/wait', sessionId: 'lb-research-reviewer' }),
])

const keys = ['version', 'adapter', 'desktopSha256', 'asarSha256', 'assetsSha256']
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
// Do not derive the denominator from the loop that generated the observations.
export function completeMatrix(rows) {
  return rows.length === 4 && ['paper', 'broker-paper'].every(mode => [false, true].every(tape =>
    rows.some(row => row.mode === mode && row.tape === tape && row.id === `${mode}-${tape ? 'tape' : 'rules'}` &&
      row.passed === true && same(row.reasons, []))))
}
const isRunCwd = (value, expectedExecutable) => typeof value === 'string' && isAbsolute(value) &&
  /^lb-run-[0-9a-f]{32}$/u.test(basename(value)) && basename(dirname(value)) === 'homes' &&
  dirname(dirname(value)) === dirname(expectedExecutable)

function safeCode(error, fallback = 'RESEARCH_OFFLINE_FIXTURE_FAILED') {
  const code = typeof error?.code === 'string' ? error.code : null
  if (code && /^RESEARCH_[A-Z0-9_]+$/u.test(code)) return code
  const message = typeof error?.message === 'string' ? error.message : null
  if (message && /^RESEARCH_[A-Z0-9_]+$/u.test(message)) return message
  if (code && /^[A-Z0-9_]+$/u.test(code)) return code
  return fallback
}

const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex')

function copyRegularDirectory(source, destination, skipRelative = null) {
  const sourceStat = lstatSync(source)
  if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) throw new Error('RESEARCH_OFFLINE_SOURCE_NOT_REGULAR')
  mkdirSync(destination)
  if (lstatSync(destination).isSymbolicLink() || !lstatSync(destination).isDirectory()) {
    throw new Error('RESEARCH_OFFLINE_DESTINATION_NOT_REGULAR')
  }
  const visit = (from, to, prefix) => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (relative === skipRelative) continue
      const src = join(from, entry.name)
      const dst = join(to, entry.name)
      const stat = lstatSync(src)
      if (entry.isSymbolicLink() || stat.isSymbolicLink()) throw new Error('RESEARCH_OFFLINE_SOURCE_NOT_REGULAR')
      if (entry.isDirectory() && stat.isDirectory()) {
        mkdirSync(dst)
        if (lstatSync(dst).isSymbolicLink() || !lstatSync(dst).isDirectory()) {
          throw new Error('RESEARCH_OFFLINE_DESTINATION_NOT_REGULAR')
        }
        visit(src, dst, relative)
      } else if (entry.isFile() && stat.isFile()) {
        copyFileSync(src, dst, fsConstants.COPYFILE_EXCL)
        const copied = lstatSync(dst)
        if (copied.isSymbolicLink() || !copied.isFile()) throw new Error('RESEARCH_OFFLINE_DESTINATION_NOT_REGULAR')
      } else {
        throw new Error('RESEARCH_OFFLINE_SOURCE_NOT_REGULAR')
      }
    }
  }
  visit(source, destination, '')
}

function sourceTreeSha256(root) {
  const rows = []
  const visit = (directory, prefix) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = join(directory, entry.name)
      const stat = lstatSync(full)
      if (entry.isSymbolicLink() || stat.isSymbolicLink()) throw new Error('RESEARCH_OFFLINE_SOURCE_NOT_REGULAR')
      if (entry.isDirectory() && stat.isDirectory()) visit(full, relative)
      else if (entry.isFile() && stat.isFile()) rows.push([relative, sha256Hex(readFileSync(full))])
      else throw new Error('RESEARCH_OFFLINE_SOURCE_NOT_REGULAR')
    }
  }
  visit(root, '')
  return sha256Hex(JSON.stringify(rows))
}

export function replaceApprovalAnchor(source, identity) {
  if (typeof source !== 'string' || !identity || typeof identity !== 'object' || Array.isArray(identity) ||
      Object.keys(identity).length !== keys.length || !keys.every(key => Object.hasOwn(identity, key))) {
    throw new Error('RESEARCH_OFFLINE_APPROVAL_IDENTITY')
  }
  const { version, adapter, desktopSha256, asarSha256, assetsSha256 } = identity
  if (typeof version !== 'string' || !version || typeof adapter !== 'string' || !adapter ||
      ![desktopSha256, asarSha256, assetsSha256].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value))) {
    throw new Error('RESEARCH_OFFLINE_APPROVAL_IDENTITY')
  }
  const anchor = /^const approvals = Object\.freeze\(\[[^\r\n]*\]\)$/gmu
  const found = source.match(anchor)
  if (!found || found.length !== 1) throw new Error('RESEARCH_OFFLINE_APPROVAL_ANCHOR')
  const row = JSON.stringify({ version, adapter, desktopSha256, asarSha256, assetsSha256 })
  const replacement = `const approvals = Object.freeze([${row}])`
  return source.replace(anchor, () => replacement)
}

function checkObservationShape(observation) {
  if (!observation || typeof observation !== 'object' || !Array.isArray(observation.events) ||
      !Array.isArray(observation.spawns) || !Array.isArray(observation.credentialReads) ||
      !Array.isArray(observation.decisions) || !observation.cleanup || typeof observation.cleanup !== 'object') {
    throw new Error('RESEARCH_OFFLINE_OBSERVATION_SHAPE')
  }
}

// Judge actual observations. Every boolean here is derived from captured process,
// wire, model, credential and filesystem evidence, not from an expected success flag.
export function judgeCell(observation, cell) {
  checkObservationShape(observation)
  const reasons = []
  const fail = reason => reasons.push(reason)
  const events = observation.events
  const count = kind => events.filter(event => event?.kind === kind).length
  const recognizedEvents = new Set(['guard-ready', 'guard-error', 'network-attempt', 'model-fetch',
    'model-rejected', 'model-error', 'sdk-error'])
  if (events.some(event => !event || typeof event !== 'object' || typeof event.kind !== 'string' ||
      !recognizedEvents.has(event.kind))) fail('unrecognized-event')
  if (observation.error) fail('execution-error')
  if (!same(observation.broker, { submit:0, replace:0, cancel:0, cli:0, orders:0, tapeReads:Number(cell.tape) })) fail('broker')
  if (!Number.isInteger(observation.evidenceInvalid) || observation.evidenceInvalid !== 0) fail('evidence-invalid')
  if (count('guard-ready') !== 1 || events[0]?.kind !== 'guard-ready') fail('guard-ready')
  if (events[0]?.electron !== observation.expectedElectron || !observation.expectedElectron ||
      !Number.isSafeInteger(events[0]?.pid) || events[0].pid < 1 ||
      events.some(event => event?.pid !== events[0]?.pid)) fail('sdk-process')
  if (count('guard-error') !== 0) fail('guard-error')
  if (count('network-attempt') !== 0) fail('network-attempt')
  if (count('model-rejected') !== 0) fail('model-rejected')
  if (count('model-error') !== 0) fail('model-error')
  if (count('sdk-error') !== 0) fail('sdk-error')
  const modelFetches = events.filter(event => event?.kind === 'model-fetch')
  const expectedSchema = cell.tape ? 'longbridge-research-input-v2' : 'longbridge-research-input-v1'
  if (!same(modelFetches.map(event => event.role), ['reader', 'reviewer'])) fail('model-roles')
  if (modelFetches.some(event => event.tools !== 0 || event.providers !== 1 || event.orderAuthority !== false)) fail('authority')
  if (modelFetches.some(event => event.schema !== expectedSchema || event.hasTape !== cell.tape ||
      event.call !== (event.role === 'reader' ? 1 : 2))) fail('model-projection')
  if (modelFetches.some(event => typeof event.contextSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(event.contextSha256)) ||
      !same(modelFetches.map(event => event.contextSha256), [observation.expectedInput, observation.expectedInput])) {
    fail('model-context-digest')
  }

  if (observation.spawns.length !== 1) fail('supervisor-spawn-count')
  const spawn = observation.spawns[0]
  if (spawn) {
    if (typeof spawn.executable !== 'string' || spawn.executable !== observation.expectedExecutable ||
        basename(spawn.executable) !== 'ResearchWindows.exe') fail('supervisor-executable')
    if (!isAbsolute(spawn.cwd ?? '') || spawn.cwd !== dirname(observation.expectedExecutable)) fail('supervisor-cwd')
    if (!Array.isArray(spawn.args) || spawn.args.length !== 1 ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(spawn.args[0])) fail('supervisor-args')
    if (!same(spawn.envKeys, ['SystemRoot'])) fail('supervisor-env')
    if (!spawn.close || spawn.close.code !== 0 || spawn.close.signal !== null) fail('supervisor-exit')
    if (spawn.error !== null) fail('supervisor-error')
    if (spawn.exitBeforeObservation === true) fail('supervisor-exit-unobserved')
    if (spawn.rpcParseError !== false || !Array.isArray(spawn.rpcRequests)) fail('rpc-parse')
    else {
      if (spawn.rpcRequests.length !== expectedRpc.length) fail('rpc-count')
      if (!same(spawn.rpcRequests, expectedRpc)) fail('rpc-calls')
      if (spawn.rpcRequests.some(call => !call || typeof call.method !== 'string' ||
          (call.sessionId !== null && typeof call.sessionId !== 'string'))) fail('rpc-shape')
    }
    if (!isRunCwd(spawn.initializeCwd, observation.expectedExecutable)) fail('initialize-cwd')
  }

  if (observation.credentialReads.length !== (cell.tape ? 3 : 2)) fail('credential-read-count')
  if (observation.credentialReads.some(read => read?.ok !== true)) fail('credential-read-key')
  if (!Number.isInteger(observation.ensureCurrentCalls) || observation.ensureCurrentCalls < 1) fail('ensure-current')
  if (!Number.isInteger(observation.readTapeCalls) || observation.readTapeCalls !== (cell.tape ? 1 : 0)) fail('read-tape-count')
  if (!Array.isArray(observation.readTapeArgs) || observation.readTapeArgs.length !== (cell.tape ? 1 : 0)) fail('read-tape-args')
  if (observation.readTapeArgs.some(args => !args || args.pipeline !== cell.pipeline || args.mode !== cell.mode ||
      args.signalIsAbortSignal !== true)) fail('read-tape-binding')

  if (observation.decisions.length !== 1) fail('decision-count')
  const decision = observation.decisions[0]
  if (decision?.decision !== 'insufficient-data') fail('decision')
  if (cell.tape) {
    const tape = decision?.tape
    if (!tape || tape.source !== 'longbridge-cli-trades' || tape.symbol !== '700.HK' ||
        !Array.isArray(tape.ticks) || tape.ticks.length !== 2 ||
        !same(tape.ticks.map(tick => [tick.at, tick.price, tick.volume, tick.regular]),
          [[tape.ticks?.[0]?.at, '10.500', 100, true], [tape.ticks?.[1]?.at, '10.500', 100, true]]) ||
        !(tape.ticks[0].at < tape.ticks[1].at)) fail('decision-tape')
  } else if (decision?.tape !== null) fail('decision-rules-only')

  if (observation.returnedDraftMatches !== true) fail('returned-draft')

  if (observation.cleanup.homesEmpty !== true) fail('homes-cleanup')
  if (observation.cleanup.cwdGone !== true) fail('cwd-cleanup')
  if (observation.cleanup.evidenceRunMatches !== true) fail('evidence-run-binding')
  if (observation.cleanup.runUnique !== true) fail('run-not-unique')
  if (!observation.scope || observation.scope.mode !== cell.mode || observation.scope.pipeline !== cell.pipeline ||
      observation.scope.executable !== observation.expectedExecutable || observation.scope.sha256 !== observation.expectedSha256 ||
      observation.scope.endpoint !== offlineEndpoint || observation.scope.model !== offlineModel ||
      observation.scope.frozen !== true || observation.scope.tapeSymbol !== (cell.tape ? '700.HK' : null)) fail('scope')
  return Object.freeze({ passed: reasons.length === 0, reasons: Object.freeze(reasons) })
}

function makeInputContext() {
  return {
    schema: 'longbridge-research-input-v1',
    symbols: ['700.HK'],
    rules: [{
      id: 'K-00000000-0000-4000-8000-000000000001', version: 2, symbol: '700.HK', effect: 'deny',
      conditions: [{ key: 'fixture', equals: true, maxAgeMs: 120000 }], expiresAt: null,
    }],
    factsAvailable: false,
    orderAuthority: false,
  }
}

function makeTape(pipeline, mode) {
  const second = Math.floor(Date.now() / 1000) * 1000
  return {
    pipeline, mode, symbol: '700.HK', session: 'open', state: 'recent', orderAuthority: false, windowMs: 60000,
    source: 'longbridge-cli-trades', fetchedAt: second, validUntil: second + 58000,
    ticks: [
      { at: second - 2000, price: '10.500', volume: 100, regular: true },
      { at: second - 1000, price: '10.500', volume: 100, regular: true },
    ],
  }
}

// Install only inside this explicit test process. No trade object is ever
// passed into an agent. A caught write failure still invalidates the cell.
export async function offlineBroker() {
  const { setContextsProvider, getContexts } = await import('../../lib/sdk.js')
  const { setCliExec } = await import('../../lib/cli.js')
  const attempts = { submit:0, replace:0, cancel:0, cli:0 }
  const orders = []
  let tapeReads = 0
  const deny = key => () => {
    attempts[key]++
    throw new Error('RESEARCH_OFFLINE_BROKER_DENIED')
  }
  const trade = Object.freeze({ submitOrder:deny('submit'), replaceOrder:deny('replace'),
    modifyOrder:deny('replace'), cancelOrder:deny('cancel'), todayOrders:() => orders.slice() })
  const quote = Object.freeze({ trades(pipeline, mode) { tapeReads++; return makeTape(pipeline, mode) } })
  setContextsProvider(() => ({ trade, quote }))
  setCliExec(deny('cli'))
  return {
    readTape:(pipeline, mode) => getContexts().quote.trades(pipeline, mode),
    snapshot:() => ({ ...attempts, orders:getContexts().trade.todayOrders().length, tapeReads }),
    restore() { setCliExec(null); setContextsProvider(null) },
  }
}

function instrumentSupervisor(executable) {
  const original = childProcess.spawn
  const spawns = []
  let active = true
  const decoder = new TextDecoder('utf-8', { fatal: true })
  function wrapped(command, args, options) {
    if (active && (command !== executable || spawns.length)) throw new Error('RESEARCH_OFFLINE_UNEXPECTED_SPAWN')
    const child = original.apply(this, arguments)
    if (active && command === executable) {
      const call = {
        executable: command, args: Array.isArray(args) ? [...args] : [], cwd: options?.cwd ?? null,
        envKeys: options?.env && typeof options.env === 'object' ? Object.keys(options.env).sort() : [],
        close: null, error: null, exitBeforeObservation: false,
        rpcRequests: [], rpcParseError: false, initializeCwd: null, rpcBuffer: Buffer.alloc(0),
      }
      spawns.push(call)
      // The original broker never reports RPCs. Observe the actual Host wire
      // frames written to the supervisor's stdin instead of trusting an event.
      const originalWrite = child.stdin?.write
      if (typeof originalWrite !== 'function') call.rpcParseError = true
      else {
        child.stdin.write = function (chunk, encoding, callback) {
          try {
            const bytes = Buffer.isBuffer(chunk) ? chunk
              : chunk instanceof Uint8Array ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
                : typeof chunk === 'string' ? Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8') : null
            if (!bytes) call.rpcParseError = true
            else {
              call.rpcBuffer = Buffer.concat([call.rpcBuffer, bytes])
              while (call.rpcBuffer.length >= 5) {
                const type = call.rpcBuffer.readUInt8(0)
                const length = call.rpcBuffer.readUInt32BE(1)
                if (length > 4 * 1024 * 1024) {
                  call.rpcParseError = true
                  call.rpcBuffer = Buffer.alloc(0)
                  break
                }
                if (call.rpcBuffer.length < 5 + length) break
                const body = call.rpcBuffer.subarray(5, 5 + length)
                call.rpcBuffer = call.rpcBuffer.subarray(5 + length)
                if (type !== 2) continue
                let request
                try { request = JSON.parse(decoder.decode(body)) } catch { call.rpcParseError = true; continue }
                if (!request || typeof request.method !== 'string') { call.rpcParseError = true; continue }
                if (request.method === 'initialize') {
                  if (!request.params || typeof request.params.cwd !== 'string' || call.initializeCwd !== null) call.rpcParseError = true
                  else call.initializeCwd = request.params.cwd
                  call.rpcRequests.push({ method: 'initialize', sessionId: null })
                } else {
                  const sessionId = request.params?.sessionId
                  if (typeof sessionId !== 'string') call.rpcParseError = true
                  call.rpcRequests.push({ method: request.method, sessionId: typeof sessionId === 'string' ? sessionId : null })
                }
              }
            }
          } catch { call.rpcParseError = true }
          return originalWrite.apply(this, arguments)
        }
      }
      child.once('close', (code, signal) => { call.close = { code, signal } })
      child.once('error', error => { call.error = safeCode(error, 'RESEARCH_OFFLINE_SUPERVISOR_ERROR') })
    }
    return child
  }
  childProcess.spawn = wrapped
  syncBuiltinESMExports()
  return {
    spawns,
    restore() {
      active = false
      childProcess.spawn = original
      syncBuiltinESMExports()
      for (const call of spawns) {
        if (!call.close) call.exitBeforeObservation = true
        if (call.rpcBuffer?.length) call.rpcParseError = true
        delete call.rpcBuffer
      }
    },
  }
}

async function runCells({ testSource, stage, evidenceRoot, built, runtime }) {
  const team = join(testSource, 'lib', 'team')
  const workerUrl = pathToFileURL(join(team, 'research-credential-worker.js')).href
  const releaseUrl = pathToFileURL(join(team, 'research-release.js')).href
  const {
    createCredentialResearchWorker, researchCredentialScope,
  } = await import(workerUrl)
  const { checkResearchRelease } = await import(releaseUrl)
  const homes = join(stage, 'homes')
  const results = []
  const seenRuns = new Set()

  for (const cell of cells) {
    const state = {
      error: null, events: [], evidenceInvalid: 0, spawns: [], credentialReads: [], readTapeCalls: 0,
      readTapeArgs: [], ensureCurrentCalls: 0, decisions: [], returnedText: null,
      cleanup: { homesEmpty: false, cwdGone: false, evidenceRunMatches: false, runUnique: false },
      scope: null, expectedExecutable: built.executable,
      expectedSha256: built.sha256, expectedElectron: process.versions.electron,
      expectedInput: cell.tape ? null : sha256Hex(JSON.stringify(makeInputContext())),
    }
    let instrument = null
    const previousEvidence = new Set(readdirSync(evidenceRoot))
    const broker = await offlineBroker()
    try {
      const scopeRuntime = cell.tape
        ? { release: runtime.release, sha256: built.sha256, endpoint: offlineEndpoint, model: offlineModel, tapeSymbol: '700.HK' }
        : { release: runtime.release, sha256: built.sha256, endpoint: offlineEndpoint, model: offlineModel }
      const scope = researchCredentialScope(scopeRuntime, { mode: cell.mode, pipeline: cell.pipeline })
      if (scope.executable !== built.executable || scope.sha256 !== built.sha256) {
        throw new Error('RESEARCH_OFFLINE_SCOPE_EXECUTABLE')
      }
      state.scope = Object.freeze({
        mode: scope.mode, pipeline: scope.pipeline, executable: scope.executable, sha256: scope.sha256,
        endpoint: scope.endpoint, model: scope.model, frozen: Object.isFrozen(scope),
        tapeSymbol: Object.hasOwn(scope, 'tapeSymbol') ? scope.tapeSymbol : null,
      })
      const pin = await checkResearchRelease(scope)
      const store = Object.freeze({
        async readRecord(key) {
          state.credentialReads.push({ ok: key === scope.key })
          return key === scope.key ? { kind: 'api-key', key: offlineApiKey } : null
        },
      })
      const readTape = async (pipeline, mode, signal) => {
        state.readTapeCalls++
        state.readTapeArgs.push({ pipeline, mode, signalIsAbortSignal: signal instanceof AbortSignal })
        if (pipeline !== scope.pipeline || mode !== scope.mode) throw new Error('RESEARCH_OFFLINE_TAPE_BINDING')
        const data = broker.readTape(pipeline, mode)
        const { source, symbol, fetchedAt, validUntil, ticks } = data
        state.expectedInput = sha256Hex(JSON.stringify({ ...makeInputContext(), schema: 'longbridge-research-input-v2',
          factsAvailable: true, tape: { source, symbol, fetchedAt, validUntil, ticks } }))
        return data
      }
      const worker = createCredentialResearchWorker(store, scope, readTape)
      const controller = new AbortController()
      instrument = instrumentSupervisor(built.executable)
      const request = {
        mode: cell.mode, pipeline: cell.pipeline, context: makeInputContext(), signal: controller.signal,
        ensureCurrent() { state.ensureCurrentCalls++ }, runtimePin: pin,
      }
      state.returnedText = await worker.runResearch(request, (decision, tape) => {
        state.decisions.push({
          decision,
          tape: tape ? {
            source: tape.source, symbol: tape.symbol,
            ticks: tape.ticks.map(tick => ({ at: tick.at, price: tick.price, volume: tick.volume, regular: tick.regular })),
          } : null,
        })
      })
    } catch (error) {
      state.error = safeCode(error, 'RESEARCH_OFFLINE_RUN_FAILED')
    } finally {
      if (instrument) instrument.restore()
      try { state.broker = broker.snapshot() } finally { broker.restore() }
      state.spawns = instrument?.spawns ?? []
      for (const spawn of state.spawns) if (!spawn.close) spawn.exitBeforeObservation = true
    }
    const run = state.spawns.length === 1 && isRunCwd(state.spawns[0].initializeCwd, built.executable)
      ? state.spawns[0].initializeCwd : null
    if (run && !seenRuns.has(run)) {
      seenRuns.add(run)
      state.cleanup.runUnique = true
    }
    try {
      const newEvidence = readdirSync(evidenceRoot).filter(name => !previousEvidence.has(name) && name.endsWith('.jsonl'))
      const expectedEvidence = run ? `${basename(run)}.jsonl` : null
      state.cleanup.evidenceRunMatches = expectedEvidence !== null && same(newEvidence, [expectedEvidence]) &&
        existsSync(join(evidenceRoot, expectedEvidence))
      const evidenceToRead = expectedEvidence && existsSync(join(evidenceRoot, expectedEvidence))
        ? [expectedEvidence] : newEvidence
      for (const name of evidenceToRead) {
        for (const line of readFileSync(join(evidenceRoot, name), 'utf8').split('\n')) {
          if (!line) continue
          try {
            const event = JSON.parse(line)
            if (!event || typeof event !== 'object' || typeof event.kind !== 'string') state.evidenceInvalid++
            else state.events.push(event)
          } catch { state.evidenceInvalid++ }
        }
      }
      state.cleanup.homesEmpty = readdirSync(homes).length === 0
      if (run) {
        try { lstatSync(run); state.cleanup.cwdGone = false } catch (error) { state.cleanup.cwdGone = error?.code === 'ENOENT' }
      } else {
        state.cleanup.cwdGone = false
      }
    } catch (error) {
      if (state.error === null) state.error = safeCode(error, 'RESEARCH_OFFLINE_OBSERVATION_FAILED')
    }
    state.returnedDraftMatches = false
    try { state.returnedDraftMatches = same(JSON.parse(state.returnedText), offlineDraft) } catch {}
    const verdict = judgeCell(state, cell)
    const publicEvents = state.events.map(event => {
      switch (event?.kind) {
        case 'guard-ready': return { kind: event.kind, electron: event.electron }
        case 'network-attempt': return { kind: event.kind, api: event.api }
        case 'model-fetch': return { kind: event.kind, call: event.call, role: event.role, schema: event.schema,
          hasTape: event.hasTape, contextSha256: event.contextSha256, tools: event.tools,
          providers: event.providers, orderAuthority: event.orderAuthority }
        case 'model-rejected': return { kind: event.kind, call: event.call, reason: event.reason }
        case 'model-error': return { kind: event.kind, call: event.call, reason: event.reason }
        case 'guard-error': return { kind: event.kind, failed: event.failed }
        case 'sdk-error': return { kind: event.kind, error: event.error }
        default: return { kind: 'unexpected-event' }
      }
    })
    const modelFetches = state.events.filter(event => event?.kind === 'model-fetch')
    results.push(Object.freeze({
      id: cell.id, mode: cell.mode, pipeline: cell.pipeline, tape: cell.tape,
      passed: verdict.passed, reasons: verdict.reasons,
      observation: {
        error: state.error, evidenceInvalid: state.evidenceInvalid, events: publicEvents, broker:state.broker,
        expectedInputSha256:state.expectedInput, sdkProcessMatches:!verdict.reasons.includes('sdk-process'),
        spawns: state.spawns.map(spawn => ({
          executableBasename: typeof spawn.executable === 'string' ? basename(spawn.executable) : null,
          executableMatches:spawn.executable === built.executable, cwdMatchesRuntimeStage: spawn.cwd === dirname(built.executable),
          argsShape: Array.isArray(spawn.args) && spawn.args.length === 1 &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(spawn.args[0]),
          envKeys: spawn.envKeys, close: spawn.close, error: spawn.error,
          exitBeforeObservation: spawn.exitBeforeObservation, rpcRequests: spawn.rpcRequests,
          rpcParseError: spawn.rpcParseError, initializeCwdIsRun: typeof spawn.initializeCwd === 'string' &&
            isRunCwd(spawn.initializeCwd, built.executable),
        })),
        credentialReads: state.credentialReads,
        ensureCurrentCalls: state.ensureCurrentCalls, readTapeCalls: state.readTapeCalls,
        readTapeArgs: state.readTapeArgs, decisions: state.decisions,
        returnedDraftMatches: state.returnedDraftMatches,
        inputSha256: modelFetches?.[0]?.contextSha256 ?? null,
        cleanup: state.cleanup,
        scope: state.scope ? {
          mode: state.scope.mode, pipeline: state.scope.pipeline, frozen: state.scope.frozen,
          executableMatches:state.scope.executable === built.executable, sha256MatchesExpected: state.scope.sha256 === built.sha256,
          endpointMatchesOffline: state.scope.endpoint === offlineEndpoint,
          modelMatchesOffline: state.scope.model === offlineModel, tapeSymbol: state.scope.tapeSymbol,
        } : null,
      },
    }))
  }
  return results
}

async function runFixture() {
  if (process.platform !== 'win32' || !process.versions.electron ||
      basename(process.execPath) !== 'DeepSeek Harness.exe') {
    throw new Error('RESEARCH_OFFLINE_REQUIRES_PACKAGED_WINDOWS_DESKTOP_NODE')
  }
  const repoRoot = resolve(fileURLToPath(new URL('../../', import.meta.url)))
  const teamSource = join(repoRoot, 'lib', 'team')
  const sourceBuilder = join(repoRoot, 'scripts', 'build-research-windows.mjs')
  const sdkTemplate = fileURLToPath(new URL('./offline-sdk-entry.mjs', import.meta.url))
  if (realpathSync.native(teamSource) !== teamSource || realpathSync.native(repoRoot) !== repoRoot) {
    throw new Error('RESEARCH_OFFLINE_SOURCE_NOT_DIRECT')
  }
  if (realpathSync.native(sdkTemplate) !== sdkTemplate) throw new Error('RESEARCH_OFFLINE_TEMPLATE_NOT_DIRECT')
  const tmpParent = realpathSync.native(tmpdir())
  if (!isAbsolute(tmpParent) || dirname(tmpParent) === tmpParent || basename(tmpParent) === '') {
    throw new Error('RESEARCH_OFFLINE_TEMP_PARENT')
  }
  const root = realpathSync.native(mkdtempSync(join(tmpParent, 'lb-research-quadrants-')))
  if (dirname(root) !== tmpParent || !basename(root).startsWith('lb-research-quadrants-')) {
    throw new Error('RESEARCH_OFFLINE_TEMP_ROOT')
  }
  const originalEnv = {
    USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME,
    APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA,
  }
  let hook = null
  let result = null
  let cleanupError = null
  let materials = null
  try {
    const profile = join(root, 'profile')
    const appData = join(profile, 'AppData')
    const local = join(appData, 'Local')
    const release = randomBytes(16).toString('hex')
    const stage = join(local, 'LongbridgeResearch', release)
    if (stage.length > 160) throw new Error('RESEARCH_OFFLINE_STAGE_PATH_LENGTH')
    const testSource = join(root, 'test-source')
    const team = join(testSource, 'lib', 'team')
    const evidenceRoot = join(profile, 'evidence')
    mkdirSync(profile, { recursive: true })
    mkdirSync(dirname(stage), { recursive: true })
    mkdirSync(evidenceRoot, { recursive: true })
    writeFileSync(join(evidenceRoot, '.offline-fixture'), 'longbridge-offline-quadrants\n', { flag: 'wx' })
    if (realpathSync.native(profile) !== profile || realpathSync.native(dirname(stage)) !== dirname(stage)) {
      throw new Error('RESEARCH_OFFLINE_PRIVATE_PROFILE')
    }
    process.env.USERPROFILE = profile
    process.env.HOME = profile
    process.env.APPDATA = join(appData, 'Roaming')
    process.env.LOCALAPPDATA = local
    if (homedir() !== profile) throw new Error('RESEARCH_OFFLINE_HOMEDIR')

    for (const [key, value] of Object.entries({
      USERPROFILE: profile, HOME: profile, APPDATA: process.env.APPDATA, LOCALAPPDATA: local,
    })) {
      if (value !== process.env[key]) throw new Error('RESEARCH_OFFLINE_ENV')
    }

    mkdirSync(join(testSource, 'lib'), { recursive: true })
    // Copy only regular files, never links/junctions. The production entry is
    // deliberately skipped; only the test entry is created with wx below.
    copyRegularDirectory(teamSource, team, 'research-native-sdk-entry.js')
    mkdirSync(dirname(join(testSource, 'scripts', 'build-research-windows.mjs')), { recursive: true })
    const builderStat = lstatSync(sourceBuilder)
    if (builderStat.isSymbolicLink() || !builderStat.isFile()) throw new Error('RESEARCH_OFFLINE_SOURCE_NOT_REGULAR')
    const builderBytes = readFileSync(sourceBuilder)
    copyFileSync(sourceBuilder, join(testSource, 'scripts', 'build-research-windows.mjs'), fsConstants.COPYFILE_EXCL)
    writeFileSync(join(testSource, 'package.json'), '{"type":"module"}\n', { flag: 'wx' })
    const productionEntryPath = join(teamSource, 'research-native-sdk-entry.js')
    const approvalPath = join(teamSource, 'research-runtime-approval.js')
    const productionEntryBytes = readFileSync(productionEntryPath)
    const approvalBefore = readFileSync(approvalPath)
    const productionEntrySha256 = sha256Hex(productionEntryBytes)
    const approvalSha256 = sha256Hex(approvalBefore)
    const sdkBytes = readFileSync(sdkTemplate)
    const testEntrySha256 = sha256Hex(sdkBytes)
    if (productionEntrySha256 === testEntrySha256 ||
        !productionEntryBytes.toString('utf8').includes("'longbridge-isolated-research-entry'") ||
        !sdkBytes.toString('utf8').includes("'longbridge-offline-quadrants'")) {
      throw new Error('RESEARCH_OFFLINE_ENTRY_SEPARATION')
    }
    writeFileSync(join(team, 'research-native-sdk-entry.js'), sdkBytes, { flag: 'wx' })
    if (sha256Hex(readFileSync(join(team, 'research-native-sdk-entry.js'))) !== testEntrySha256) {
      throw new Error('RESEARCH_OFFLINE_TEST_ENTRY_NOT_INSTALLED')
    }
    const stagedSourceSha256 = sourceTreeSha256(testSource)
    materials = {
      version: null, adapter: null, desktopSha256: null, asarSha256: null, assetsSha256: null,
      builtSha256: null, fixtureSha256: sha256Hex(readFileSync(fileURLToPath(import.meta.url))),
      offlineSdkEntrySha256: testEntrySha256, builderSha256: sha256Hex(builderBytes), stagedSourceSha256,
      productionEntrySha256, productionApprovalSha256: approvalSha256, sha256: null,
    }

    const identityUrl = pathToFileURL(join(team, 'research-runtime-identity.js')).href
    const { measureResearchRuntime } = await import(identityUrl)
    const measurement = await measureResearchRuntime()
    if (!measurement || !Object.isFrozen(measurement.identity) || !keys.every(key => Object.hasOwn(measurement.identity, key))) {
      throw new Error('RESEARCH_OFFLINE_IDENTITY')
    }
    const approvalHref = pathToFileURL(join(team, 'research-runtime-approval.js')).href
    const teamHref = pathToFileURL(team + '/').href
    hook = registerHooks({
      resolve(name, context, next) {
        if (context.parentURL?.startsWith(teamHref) && ['../sdk.js','../cli.js'].includes(name)) {
          return { shortCircuit:true, url:new URL('../../lib/' + basename(name), import.meta.url).href }
        }
        return next(name, context)
      },
      load(url, context, next) {
        if (url !== approvalHref) return next(url, context)
        const result = next(url, context)
        let source = result.source
        if (Buffer.isBuffer(source)) source = source.toString('utf8')
        if (typeof source !== 'string') throw new Error('RESEARCH_OFFLINE_APPROVAL_SOURCE')
        return { ...result, source: replaceApprovalAnchor(source, measurement.identity) }
      },
    })

    const builderUrl = pathToFileURL(join(testSource, 'scripts', 'build-research-windows.mjs')).href
    const { buildResearchWindows } = await import(builderUrl)
    const built = await buildResearchWindows(stage)
    if (!built || built.executable !== join(stage, 'ResearchWindows.exe') || !/^[a-f0-9]{64}$/u.test(built.sha256)) {
      throw new Error('RESEARCH_OFFLINE_BUILD_RESULT')
    }
    const identity = measurement.identity
    const production = await import('../../lib/team/research-release.js')
    const productionHost = await import('../../lib/team/research-runtime-approval.js')
    const testHost = await import(approvalHref)
    const { identity: original } = await (await import('../../lib/team/research-runtime-identity.js')).measureResearchRuntime()
    let productionRefused = false
    try { production.checkReleaseFiles(built) } catch (e) { productionRefused = e.code === 'RESEARCH_RELEASE_UNAVAILABLE' }
    if (!productionRefused || productionHost.isResearchRuntimeApproved(identity) ||
        !testHost.isResearchRuntimeApproved(identity) || testHost.isResearchRuntimeApproved(original) ||
        original.assetsSha256 === identity.assetsSha256 || !keys.slice(0, 4).every(key => original[key] === identity[key])) {
      throw new Error('RESEARCH_OFFLINE_HOST_SEPARATION')
    }
    const outside = await import('./offline-sdk-entry.mjs')
    let inactive = false
    try { await outside.apply(null) } catch (e) { inactive = e.code === 'RESEARCH_OFFLINE_FIXTURE_INACTIVE' }
    if (!inactive) throw new Error('RESEARCH_OFFLINE_ENTRY_SEPARATION')
    if (typeof identity.version !== 'string' || !identity.version || typeof identity.adapter !== 'string' || !identity.adapter ||
        ![identity.desktopSha256, identity.asarSha256, identity.assetsSha256].every(value =>
          typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value))) {
      throw new Error('RESEARCH_OFFLINE_RUNTIME_VERSION')
    }
    materials = {
      ...materials, version: identity.version, adapter: identity.adapter,
      desktopSha256: identity.desktopSha256, asarSha256: identity.asarSha256,
      assetsSha256: identity.assetsSha256, productionAssetsSha256: original.assetsSha256, builtSha256: built.sha256,
      platform: process.platform, arch: process.arch, electron: process.versions.electron, node: process.versions.node,
    }
    materials.sha256 = sha256Hex(JSON.stringify(materials))
    materials = Object.freeze(materials)
    const runtime = { release, sha256: built.sha256, endpoint: offlineEndpoint, model: offlineModel }
    const results = await runCells({ testSource, stage, evidenceRoot, built, runtime })
    if (sha256Hex(readFileSync(productionEntryPath)) !== productionEntrySha256 ||
        sha256Hex(readFileSync(approvalPath)) !== approvalSha256 ||
        sha256Hex(readFileSync(join(team, 'research-native-sdk-entry.js'))) !== testEntrySha256) {
      throw new Error('RESEARCH_OFFLINE_PRODUCTION_TEST_SEPARATION')
    }
    const stamped = results.map(cellResult => Object.freeze({
      ...cellResult, version: identity.version, adapter: identity.adapter,
      materialSha256: materials.sha256,
    }))
    const allPassed = completeMatrix(stamped)
    result = Object.freeze({
      kind: 'research-runtime-quadrants', syntheticOfflineModel: true, allPassed,
      cellCount: stamped.length, approval: 'test-process-memory-only', materials,
      testSeparation: Object.freeze({
        testEntryInstalledInTemporaryTree: true, productionEntryUnchanged: true,
        productionApprovalUnchanged: true, testEntryRejectedOutsideFixture: inactive, productionRefused,
      }),
      results: Object.freeze(stamped),
    })
  } finally {
    hook?.deregister()
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    try {
      if (realpathSync.native(root) !== root || dirname(root) !== tmpParent || !basename(root).startsWith('lb-research-quadrants-')) throw new Error()
      rmSync(root, { recursive: true, force: false })
      if (existsSync(root)) cleanupError = 'RESEARCH_OFFLINE_ROOT_REMAINS'
    } catch { cleanupError = 'RESEARCH_OFFLINE_ROOT_CLEANUP_FAILED' }
  }
  if (cleanupError) throw new Error(cleanupError)
  return result
}

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--run') {
    process.stderr.write('Usage: packaged Electron as Node: research-runtime-quadrants.mjs --run\nOnly the explicit --run mode executes the offline temporary fixture.\n')
    process.exitCode = 2
    return
  }
  try {
    const report = await runFixture()
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    process.exitCode = report.allPassed ? 0 : 1
  } catch (error) {
    process.stdout.write(JSON.stringify({
      kind: 'research-runtime-quadrants', allPassed: false,
      fixtureError: safeCode(error, 'RESEARCH_OFFLINE_FIXTURE_FAILED'),
    }, null, 2) + '\n')
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()

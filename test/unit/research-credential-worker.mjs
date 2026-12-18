import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { beforeEach, test } from 'node:test'

// The real release module verifies a staged Windows build. Unit tests replace
// it with the offline probe so pins are opaque and issued by the same module
// the worker imports; no production backdoor is added for tests.
const workerUrl = new URL('../../lib/team/research-credential-worker.js', import.meta.url).href
const probeUrl = new URL('../blackbox/_release-probe.mjs', import.meta.url).href
const hooks = registerHooks({ resolve(name, context, next) {
  if (context.parentURL === workerUrl && name === './research-release.js') return { shortCircuit: true, url: probeUrl }
  return next(name, context)
} })
const { createCredentialResearchWorker, pinResearchCredentials, researchCredentialScope } =
  await import('../../lib/team/research-credential-worker.js')
const { checkResearchRelease, probe } = await import('../blackbox/_release-probe.mjs')
hooks.deregister()

const runtime = { endpoint: 'https://no-network.invalid/v1/chat/completions', model: 'offline', sha256: 'a'.repeat(64), release: 'b'.repeat(32) }
const target = { mode: 'paper', pipeline: 'PL000001' }
const scope = researchCredentialScope(runtime, target)
const context = { schema:'longbridge-research-input-v1', symbols:['700.HK'], factsAvailable:false, rules:[], orderAuthority:false }
const request = { ...target, context, ensureCurrent() {}, signal: new AbortController().signal }
const unavailable = { code: 'RESEARCH_CREDENTIAL_UNAVAILABLE', message: 'RESEARCH_CREDENTIAL_UNAVAILABLE' }
const fixturePin = scope => checkResearchRelease(scope)

beforeEach(() => probe.reset())

test('credential address pins mode, pipeline, build, model and destination independently', () => {
  assert.equal(scope.key, researchCredentialScope({ ...runtime }, { ...target }).key)
  const keys = [scope.key]
  for (const override of [{ mode: 'broker-paper' }, { pipeline: 'PL000002' }]) {
    keys.push(researchCredentialScope(runtime, { ...target, ...override }).key)
  }
  for (const override of [{ release: 'c'.repeat(32) }, { sha256: 'd'.repeat(64) }, { model: 'other' },
    { endpoint: 'https://different.invalid/v1/chat/completions' }]) {
    keys.push(researchCredentialScope({ ...runtime, ...override }, target).key)
  }
  assert.equal(new Set(keys).size, 7)
  for (const key of keys) assert.match(key, /^longbridge-trader\/[a-z][a-z0-9-]+$/u)
  assert.throws(() => researchCredentialScope(runtime, { ...target, mode: 'live' }))
  for (const extra of [{ apiKey: 'no' }, { executable: 'no' }, { release: '..' }, { sha256: '0' }, { endpoint: 'http://invalid' }]) {
    assert.throws(() => researchCredentialScope({ ...runtime, ...extra }, target))
  }
})

test('both modes and both protocols rotate every dedicated scope field without reusing an old grant', async () => {
  const all = []
  for (const mode of ['paper', 'broker-paper']) for (const tapeSymbol of [null, '700.HK']) {
    const scopedRuntime = tapeSymbol ? { ...runtime, tapeSymbol } : { ...runtime }
    const baseTarget = { mode, pipeline: 'PL000001' }
    const base = researchCredentialScope(scopedRuntime, baseTarget)
    all.push(base.key)
    const keys = [base.key]
    const variants = [
      researchCredentialScope({ ...scopedRuntime, release: 'c'.repeat(32) }, baseTarget), // release
      researchCredentialScope({ ...scopedRuntime, sha256: 'd'.repeat(64) }, baseTarget), // executable digest
      tapeSymbol
        ? researchCredentialScope({ ...runtime, tapeSymbol: '2801.HK' }, baseTarget) // instrument
        : researchCredentialScope({ ...runtime, tapeSymbol: '700.HK' }, baseTarget), // protocol: rules -> tape
      researchCredentialScope(scopedRuntime, { ...baseTarget, mode: mode === 'paper' ? 'broker-paper' : 'paper' }), // mode
      researchCredentialScope(scopedRuntime, { ...baseTarget, pipeline: 'PL000002' }), // plan
      researchCredentialScope({ ...scopedRuntime, endpoint: 'https://different.invalid/v1/chat/completions' }, baseTarget), // endpoint
      researchCredentialScope({ ...scopedRuntime, model: 'other-model' }, baseTarget), // model
    ]
    if (tapeSymbol) {
      keys.push(researchCredentialScope(runtime, baseTarget).key) // protocol: tape -> rules
      keys.push(...variants.map(item => item.key))
    } else {
      keys.push(...variants.map(item => item.key))
    }
    assert.equal(new Set(keys).size, tapeSymbol ? 9 : 8)
    for (const key of keys) assert.match(key, /^longbridge-trader\/research-(paper|broker-paper)-pl\d{6,32}-[a-f0-9]{64}$/u)

    // The old grant exists under the old address only. The new scope worker
    // must send exactly one read to its own address, get no record, and fail
    // closed without touching any ambient service or old credential value.
    const old = researchCredentialScope(scopedRuntime, baseTarget)
    const next = researchCredentialScope({ ...scopedRuntime, release: 'c'.repeat(32) }, baseTarget)
    const observed = []
    let ambient = 0
    const worker = createCredentialResearchWorker({
      async readRecord(address) {
        observed.push(address)
        return address === old.key ? { kind: 'api-key', key: 'old-grant-only' } : null
      },
      resolve() { ambient++ },
    }, next, next.tapeSymbol ? async () => ({}) : undefined)
    const pin = await fixturePin(next)
    await assert.rejects(worker.runResearch({ ...request, ...baseTarget, context, runtimePin: pin }), unavailable)
    assert.deepEqual(observed, [next.key])
    assert.notEqual(next.key, old.key)
    assert.equal(ambient, 0)
  }
  assert.equal(new Set(all).size, 4)
})

test('reject wrong scope and missing or forged pins before credential I/O', async () => {
  let reads = 0, accesses = 0
  const accessor = { kind: 'api-key', get key() { accesses++; return 'no' } }
  const bad = [undefined, { kind: 'grant', payload: 'private-store-data' }, { kind: 'api-key' }, { kind: 'api-key', key: '' },
    { kind: 'api-key', key: 'no', env: {} }, accessor, new Proxy({}, { ownKeys() { accesses++; return [] } })]
  const store = {
    resolve() { accesses++ },
    async readRecord(key) { assert.equal(key, scope.key); return bad[reads++] },
  }
  const worker = createCredentialResearchWorker(store, scope)
  const pin = await fixturePin(scope)
  const pinned = { ...request, runtimePin: pin }
  for (const override of [{ mode: 'broker-paper' }, { pipeline: 'PL999999' }, { context: { orderAuthority: true } }]) {
    await assert.rejects(worker.runResearch({ ...pinned, ...override }), unavailable)
  }
  assert.equal(reads, 0)
  let forgedCalls = 0
  for (const runtimePin of [undefined, null, {}, { identity: pin.identity, assertCurrent() { forgedCalls++ } }, Object.freeze({ assertCurrent() { forgedCalls++ } })]) {
    const forged = runtimePin === undefined ? { ...request } : { ...request, runtimePin }
    await assert.rejects(worker.runResearch(forged), { code: 'RESEARCH_RELEASE_UNAVAILABLE' })
  }
  assert.equal(reads, 0)
  assert.equal(forgedCalls, 0)
  for (const _ of bad) await assert.rejects(worker.runResearch(pinned), unavailable)
  assert.equal(reads, bad.length)
  assert.equal(accesses, 0)
})

test('pin detects provider and method replacement, and rejects unknown wrappers', () => {
  let reads = 0
  const service = { readRecord() { reads++ } }
  const pin = pinResearchCredentials(service)
  assert(pin.current(service))
  assert(!pin.current({ ...service }))
  assert(!pin.current(undefined))
  assert.throws(() => pinResearchCredentials(new Proxy(service, {})), unavailable)
  service.readRecord = () => { reads++ }
  assert(!pin.current(service))
  assert.throws(() => pin.readRecord(scope.key), unavailable)
  assert.equal(reads, 0)
})

test('tape requires its own record pinned to one instrument and never falls back to rules only', async () => {
  const scopeFor = tapeSymbol => researchCredentialScope({ ...runtime, tapeSymbol }, target)
  const scoped = scopeFor('700.HK')
  assert.equal(new Set([scope.key, scoped.key, scopeFor('2801.HK').key]).size, 3)
  for (const bad of [undefined, null, 'AAPL.US', '700.HK\n', '700.HK --help', ['700.HK']]) assert.throws(() => scopeFor(bad))
  let reads = 0, queries = 0
  const store = { async readRecord(key) {
    assert.equal(key,scoped.key)
    return ++reads === 1 ? null : { kind:'api-key', key:'fixture-only' }
  } }
  const worker = createCredentialResearchWorker(store, scoped, async (pipeline, mode) => {
    queries++
    return { pipeline, mode, symbol:'700.HK', state:'closed', orderAuthority:false }
  })
  const pin = await fixturePin(scoped)
  const pinned = { ...request, runtimePin: pin }
  for (const symbols of [['2801.HK'], ['700.HK','2801.HK']]) {
    await assert.rejects(worker.runResearch({ ...pinned, context:{ ...context, symbols } }), unavailable)
  }
  assert.equal(reads,0)
  await assert.rejects(worker.runResearch(pinned), unavailable)
  assert.equal(queries,0)
  await assert.rejects(worker.runResearch(pinned), {code:'RESEARCH_TAPE_UNAVAILABLE'})
  assert.equal(queries,1)
  assert.equal(reads,2)
})

test('a rule expiring during credential I/O prevents tape reads and process launch for both versions', async t => {
  let clock, reads = 0, queries = 0
  t.mock.method(Date,'now',()=>clock)
  const input = { ...context, rules:[{ id:'K-00000000-0000-0000-0000-000000000001', version:1,
    effect:'deny', symbol:null,conditions:[{key:'fixture',equals:true,maxAgeMs:100}], expiresAt:2000 }] }
  for (const scoped of [scope,researchCredentialScope({...runtime,tapeSymbol:'700.HK'},target)]) {
    clock = 1999
    const pin = await fixturePin(scoped)
    const worker = createCredentialResearchWorker({ async readRecord() {
      reads++; clock = 2000
      return {kind:'api-key',key:'fixture-only'}
    } },scoped,()=>{ queries++ })
    await assert.rejects(worker.runResearch({...request,runtimePin:pin,context:input}),{code:'RESEARCH_SCOPE_CHANGED'})
  }
  assert.equal(reads,2)
  assert.equal(queries,0)
})

test('revocation while reading a credential prevents release startup', async () => {
  const controller = new AbortController()
  const reason = Error('withdrawn')
  const pin = await fixturePin(scope)
  const worker = createCredentialResearchWorker({ async readRecord() {
    controller.abort(reason)
    return { kind: 'api-key', key: 'fixture-only' }
  } }, scope)
  await assert.rejects(worker.runResearch({ ...request, runtimePin: pin, signal: controller.signal }), error => error === reason)
})

test('worker awaits the pre-launch pinned release revalidation before starting a process', async () => {
  probe.failAt = 2 // call 1 issues the pin; call 2 is the worker's pre-launch recheck
  let reads = 0
  const worker = createCredentialResearchWorker({ async readRecord() {
    reads++
    return { kind: 'api-key', key: 'fixture-only' }
  } }, scope)
  const pin = await fixturePin(scope)
  await assert.rejects(worker.runResearch({ ...request, runtimePin: pin }), { code: 'RESEARCH_RELEASE_UNAVAILABLE' })
  assert.equal(reads, 1)
})

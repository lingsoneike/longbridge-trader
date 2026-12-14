import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCredentialResearchWorker, pinResearchCredentials, researchCredentialScope } from '../../lib/team/research-credential-worker.js'

const runtime = { endpoint: 'https://no-network.invalid/v1/chat/completions', model: 'offline', sha256: 'a'.repeat(64), release: 'b'.repeat(32) }
const target = { mode: 'paper', pipeline: 'PL000001' }
const scope = researchCredentialScope(runtime, target)
const context = { schema:'longbridge-research-input-v1', symbols:['700.HK'], factsAvailable:false, rules:[], orderAuthority:false }
const request = { ...target, context, ensureCurrent() {}, signal: new AbortController().signal }
const unavailable = { code: 'RESEARCH_CREDENTIAL_UNAVAILABLE', message: 'RESEARCH_CREDENTIAL_UNAVAILABLE' }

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

test('reject wrong scope before credential I/O, and never resolve an environment variable or return store errors', async () => {
  let reads = 0, accesses = 0
  const accessor = { kind: 'api-key', get key() { accesses++; return 'no' } }
  const bad = [undefined, { kind: 'grant', payload: 'private-store-data' }, { kind: 'api-key' }, { kind: 'api-key', key: '' },
    { kind: 'api-key', key: 'no', env: {} }, accessor, new Proxy({}, { ownKeys() { accesses++; return [] } })]
  const worker = createCredentialResearchWorker({
    resolve() { accesses++ },
    async readRecord(key) { assert.equal(key, scope.key); return bad[reads++] },
  }, scope)
  for (const override of [{ mode: 'broker-paper' }, { pipeline: 'PL999999' }, { context: { orderAuthority: true } }]) {
    await assert.rejects(worker.runResearch({ ...request, ...override }), unavailable)
  }
  assert.equal(reads, 0)
  for (const _ of bad) await assert.rejects(worker.runResearch(request), unavailable)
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
  const pin = tapeSymbol => researchCredentialScope({ ...runtime, tapeSymbol }, target)
  const scoped = pin('700.HK')
  assert.equal(new Set([scope.key, scoped.key, pin('2801.HK').key]).size, 3)
  for (const bad of [undefined, null, 'AAPL.US', '700.HK\n', '700.HK --help', ['700.HK']]) assert.throws(() => pin(bad))
  let reads = 0, queries = 0
  const store = { async readRecord(key) {
    assert.equal(key,scoped.key)
    return ++reads === 1 ? null : { kind:'api-key', key:'fixture-only' }
  } }
  const worker = createCredentialResearchWorker(store, scoped, async (pipeline, mode) => {
    queries++
    return { pipeline, mode, symbol:'700.HK', state:'closed', orderAuthority:false }
  })
  for (const symbols of [['2801.HK'], ['700.HK','2801.HK']]) {
    await assert.rejects(worker.runResearch({ ...request, context:{ ...context, symbols } }), unavailable)
  }
  assert.equal(reads,0)
  await assert.rejects(worker.runResearch(request), unavailable)
  assert.equal(queries,0)
  await assert.rejects(worker.runResearch(request), {code:'RESEARCH_TAPE_UNAVAILABLE'})
  assert.equal(queries,1)
  assert.equal(reads,2)
})

test('a rule expiring during credential I/O prevents tape reads and process launch for both versions', async t => {
  let clock, reads = 0, queries = 0
  t.mock.method(Date,'now',()=>clock)
  const input = { ...context, rules:[{ id:'K-00000000-0000-0000-0000-000000000001', version:1,
    effect:'deny', symbol:null,conditions:[{key:'fixture',equals:true,maxAgeMs:100}], expiresAt:2000 }] }
  for (const pin of [scope,researchCredentialScope({...runtime,tapeSymbol:'700.HK'},target)]) {
    clock = 1999
    const worker = createCredentialResearchWorker({ async readRecord() {
      reads++; clock = 2000
      return {kind:'api-key',key:'fixture-only'}
    } },pin,()=>{ queries++ })
    await assert.rejects(worker.runResearch({...request,context:input}),{code:'RESEARCH_SCOPE_CHANGED'})
  }
  assert.equal(reads,2)
  assert.equal(queries,0)
})

test('revocation while reading a credential prevents release startup', async () => {
  const controller = new AbortController()
  const reason = Error('withdrawn')
  const worker = createCredentialResearchWorker({ async readRecord() {
    controller.abort(reason)
    return { kind: 'api-key', key: 'fixture-only' }
  } }, scope)
  await assert.rejects(worker.runResearch({ ...request, signal: controller.signal }), error => error === reason)
})

import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { registerHooks } from 'node:module'
import { prepareFakeResearchSource } from './research-fake-release.mjs'
import { researchCredentialScope } from '../longbridge-trader/lib/team/research-credential-worker.js'
import { offlineConfig } from './research-native-production-fetch-fixture.mjs'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { createNativeResearchWorkerFixture, decodeFixtureFrames } from './native-research-worker-fixture.mjs'
import { createOfflineNativeWorker } from './research-native-offline-launch.mjs'
import { fakeToken, installFakeBroker } from './longbridge-trader/test/blackbox/_fake.mjs'

const route = process.argv[3]
const lifecycle = route === '--simulator-lifecycle'
const credentialRoute = route === '--credential-route' || lifecycle
// The production Host rejects test-only SDK entries. Pair the synthetic
// release with its own Host in the blackbox temporary home. All broker and
// HTTP imports retain their original instance. No hook enters the SDK child.
let paired
const hooks = credentialRoute && registerHooks({ resolve(name,ctx,next) {
  if (name !== './lib/team/timed-research-host.js' || !ctx.parentURL?.endsWith('/longbridge-trader/index.js')) return next(name,ctx)
  assert.equal(dirname(homedir()),tmpdir())
  assert.ok(basename(homedir()).startsWith(`lbt-blackbox-${process.pid}-`))
  paired ??= prepareFakeResearchSource(homedir())
  return { shortCircuit:true, url:paired.host }
} })
const { boot, cleanup, gate, home } = await import('./longbridge-trader/test/blackbox/_env.mjs').finally(()=>hooks && hooks.deregister())
let researchRuntime, stage
const credentialKeys = new Set()
const nativeRoute = credentialRoute || route === '--native-route' || route === '--windows-route'
const routeLabel = credentialRoute ? 'scoped credential record -> release Job -> native SDK/fetch substitute'
  : route === '--windows-route' ? 'C# Windows Job -> native Worker/fetch substitute'
  : nativeRoute ? 'native Worker/fetch substitute' : 'isolated native fixture'
let worker, windowsFixture
const fake = installFakeBroker({ now: () => Date.now() })
let simulator
const credentials = join(home(), 'native-worker-fixture-paper.json')
const prefix = '/api/longbridge-trader'
const expectedDraft = nativeRoute
  ? { symbol: '700.HK', thesis: 'Native offline bridge lacks market evidence.', confidence: 0.2 }
  : { symbol: '700.HK', thesis: 'Offline fixture evidence only; corroboration required.', confidence: 0.25 }
const action = (app, body) => app.call(`${prefix}/action`, { method: 'POST', body, headers: { 'x-longbridge-operator': '1' } })
async function data(promise) {
  const response = await promise
  assert.equal(response.status, 200, response.text)
  return response.json.data
}
async function dispose(app) { await app.stop(); await app.close() }

async function scenario(mode, rotated = false) {
  const tag = rotated ? `${mode}-rotated` : mode
  const config = { paperOnly: true, toolExposure: 'read-only', allowBrokerPaperReadOnly: true,
    paperCredentialsFile: credentials, stateFile: join(home(), `${tag}-native-state.json`),
    pipelinesFile: join(home(), `${tag}-native-pipelines.json`), crewsFile: join(home(), `${tag}-native-crews.json`),
    paperFile: join(home(), `${tag}-native-paper.json`) }
  let pipeline, sharedId
  const seed = await boot(config)
  try {
    const saved = await data(action(seed, { action: 'pipeline-create', pipeline: {
      name: mode, theme: 'offline research', pool: 'short', currency: 'HKD', capital: simulator?.capital ?? 60000, caps: simulator?.caps,
      symbols: [expectedDraft.symbol], markets: ['HK'],
    } }))
    pipeline = saved.pipeline.id
    await data(action(seed, { action: 'crew-open', pipeline }))
    const source = ['private source prose', '@title Private rule title', '@symbol 700.HK',
      '@effect allow-proposal', '@if fixture true 120000'].join('\n')
    const add = { action: 'knowledge-shared-add', source, confirm: 'ADD_SHARED_KNOWLEDGE' }
    const first = await data(action(seed, add))
    sharedId = first.id
    await data(action(seed, { action: 'knowledge-reference-pin', pipeline, id: sharedId,
      version: 1, confirm: 'CHANGE_KNOWLEDGE_REFERENCE' }))
    const latest = await data(action(seed, { ...add, id: sharedId, version: 1, source: source.replace('allow-proposal', 'deny') }))
    assert.equal(latest.version, 2)
    await data(action(seed, { ...add, source: source.replace('700.HK', '939.HK') })) // unrelated shared card
  } finally { await dispose(seed) }
  simulator?.configure(config, pipeline, mode)
  const taskId = 'native-worker-fixture'
  const slotMs = Date.now() + 750
  const claimFile = `${config.stateFile}.research-claims.sqlite`
  let completed = 0
  const services = new Map([['longbridgeIsolatedResearchWorker', Object.freeze({ async runResearch(request) {
    const db = new DatabaseSync(claimFile, { readOnly: true })
    try {
      const row = db.prepare('SELECT task_id, slot_ms FROM one_shot_claim').get()
      assert.deepEqual({ ...row }, { task_id: taskId, slot_ms: slotMs })
    } finally { db.close() }
    assert.equal(request.mode, mode)
    assert.deepEqual(request.context, { schema: 'longbridge-research-input-v1', symbols: ['700.HK'],
      rules: [{ id: sharedId, version: 2, symbol: '700.HK', effect: 'deny',
        conditions: [{ key: 'fixture', equals: true, maxAgeMs: 120000 }], expiresAt: null }],
      factsAvailable: false, orderAuthority: false })
    assert.equal(Object.isFrozen(request.context.rules[0].conditions[0]), true)
    try {
      const dto = await worker.runResearch(request) // native SDK process has closed before this returns
      completed++
      return dto
    } catch (error) {
      console.error('Native fixture worker failed:', error)
      throw error
    }
  } })]])
  if (credentialRoute) {
    config.researchRuntime = researchRuntime
    const scope = researchCredentialScope(researchRuntime, { pipeline, mode })
    assert.equal(dirname(scope.executable), stage)
    if (!rotated) assert(!credentialKeys.has(scope.key))
    credentialKeys.add(scope.key)
    services.set('longbridgeIsolatedResearchWorker', { runResearch() { assert.fail('untrusted worker fallback') } })
    services.set('credentials', { async readRecord(key) {
      assert.equal(key, scope.key)
      assert(++completed <= 2, 'unexpected credential read')
      const db = new DatabaseSync(claimFile, { readOnly: true })
      try { assert.equal(db.prepare('SELECT slot_ms FROM one_shot_claim WHERE task_id = ?').get(taskId).slot_ms, slotMs) }
      finally { db.close() }
      return { kind: 'api-key', key: rotated && completed === 2 ? 'rotated-fixture' : offlineConfig.apiKey }
    } })
  }
  const plan = { ...config, timedResearch: { pipeline, mode, taskId, slotMs, maxLagMs: 5000 } }
  const app = await boot(plan, { services })
  try {
    if (mode === 'broker-paper') await data(app.call(`${prefix}/mode`, { method: 'POST', body: { mode } }))
    const list = { action: 'research-draft-list', pipeline, mode }
    let state
    const until = Date.now() + (nativeRoute ? 25_000 : 14_000)
    do {
      state = await data(action(app, list))
      if (!['armed', 'dispatching'].includes(state.schedule?.state)) break
      await delay(30)
    } while (Date.now() < until)
    if (rotated) {
      assert.equal(completed, 2)
      assert.equal(state.schedule?.state, 'denied')
      assert.equal(state.schedule?.code, 'RESEARCH_CREDENTIAL_UNAVAILABLE')
      assert.deepEqual(state.drafts, [])
      assert.equal(state.feedback.total, 1)
      assert.equal(state.feedback.failed, 1)
      assert.equal(state.feedback.insufficientData, 0)
      assert.deepEqual(readdirSync(join(stage, 'homes')), [])
      assert.deepEqual((await data(app.call(`${prefix}/snapshot`))).orders.rows, [])
      console.log('PASS: record rotation detected after verified SDK exit; no draft, order or retry')
      return
    }
    assert.equal(state.schedule?.state, 'draft-recorded', JSON.stringify(state.schedule))
    assert.equal(completed, credentialRoute ? 2 : 1)
    if (credentialRoute) {
      assert.deepEqual(readdirSync(join(stage, 'homes')), [])
      assert(!JSON.stringify(state).includes(offlineConfig.apiKey))
    }
    assert.equal(state.drafts.length, 1)
    assert.equal(state.feedback.total, 1)
    assert.equal(state.feedback[credentialRoute ? 'insufficientData' : 'unclassified'], 1)
    const { runId, ...draft } = state.drafts[0]
    assert.deepEqual(draft, expectedDraft)
    const review = { action: 'research-draft-review', pipeline, mode, runId, review: 'acknowledge', confirm: 'REVIEW_RESEARCH_DRAFT' }
    gate.browser = false
    try { assert.equal((await action(app, review)).status, 403) } finally { gate.browser = true }
    assert.deepEqual(await data(action(app, review)), { runId, status: 'acknowledged' })
    assert.equal((await action(app, review)).status, 409)
    assert.deepEqual((await data(app.call(`${prefix}/snapshot`))).orders.rows, [])
    const reviewed = await data(action(app, list))
    assert.deepEqual(reviewed.drafts, [])
    assert.deepEqual(reviewed.feedback, state.feedback)
    console.log(`PASS: ${mode} plugin timer -> ${routeLabel} -> browser-operator acknowledgement; no order`)
    await simulator?.afterReview({ app, mode, config, pipeline, draft, runId, action, data, prefix })
  } finally { await dispose(app) }
  if (simulator) {
    // Fork the stopped fixture before the in-process restart can reconcile it.
    simulator.coldRestart({ mode, pipeline })
    const restarted = await boot(plan, { services })
    try {
      await simulator.afterRestart({ app: restarted, mode, config, pipeline, action, data, prefix })
      assert.equal(completed, 2, 'stale slot reread the model credential')
    } finally { await dispose(restarted) }
  }
}

async function decode(...chunks) {
  const frames = []
  for await (const frame of decodeFixtureFrames(Readable.from(chunks.map(chunk => Buffer.from(chunk))))) frames.push(frame)
  return frames
}

async function verifyWorkerProtocol() {
  if (route === '--windows-route') {
    const { createOfflineWindowsWorker } = await import('./research-windows-native-offline-launch.mjs')
    windowsFixture = createOfflineWindowsWorker(process.argv[2])
    worker = windowsFixture.worker
  } else worker = (nativeRoute ? createOfflineNativeWorker : createNativeResearchWorkerFixture)(process.argv[2])
  assert.deepEqual(await decode('{"jsonrpc":"2.0",', '"id":1}\n'), [{ jsonrpc: '2.0', id: 1 }])
  for (const chunks of [[Buffer.alloc(65537, 32)], ['{"jsonrpc":"2.0"}'], [Buffer.from([0xff, 10])], ['[]\n']]) {
    await assert.rejects(decode(...chunks), { code: 'RESEARCH_WORKER_PROTOCOL' })
  }
  const frame = JSON.stringify({ jsonrpc: '2.0', filler: 'x'.repeat(60000) }) + '\n'
  await assert.rejects(decode(...Array(5).fill(frame)), { code: 'RESEARCH_WORKER_PROTOCOL' })
  const reason = new Error('pre-aborted fixture')
  await assert.rejects(worker.runResearch({ signal: AbortSignal.abort(reason), ensureCurrent() { assert.fail('already aborted') } }), error => error === reason)
  const active = new AbortController()
  const revoke = new Error('SDK fixture cancelled before native role dispatch')
  let checkpoints = 0
  await assert.rejects(worker.runResearch({ signal: active.signal,
    context: { schema: 'longbridge-research-input-v1', symbols: ['700.HK'], rules: [], factsAvailable: false, orderAuthority: false },
    ensureCurrent() { if (++checkpoints === 3) { active.abort(revoke); throw revoke } },
  }), error => error === revoke)
  assert.equal(checkpoints, 3)
}

try {
  assert([undefined, '--native-route', '--windows-route', '--credential-route', '--simulator-lifecycle'].includes(route), `Unknown fixture route: ${route}`)
  if (credentialRoute) {
    assert.equal(homedir(), home())
    assert.ok(paired)
    const release = randomUUID().replaceAll('-', '')
    stage = join(home(), 'AppData', 'Local', 'LongbridgeResearch', release)
    mkdirSync(dirname(stage), { recursive: true })
    const { sha256 } = (await import(paired.builder)).buildResearchWindows(stage)
    researchRuntime = { release, sha256, endpoint: offlineConfig.endpoint, model: offlineConfig.model }
  } else await verifyWorkerProtocol()
  writeFileSync(credentials, JSON.stringify({ appKey: 'fixture-paper', appSecret: 'fixture-secret', accessToken: fakeToken('paper') }))
  if (lifecycle) simulator = (await import('./native-simulator-lifecycle.mjs')).simulatorHarness(fake)
  for (const mode of ['paper', 'broker-paper']) await scenario(mode)
  if (lifecycle) {
    assert.equal(fake.state.submitted.length, 2)
    assert.deepEqual(fake.state.cancelled, [fake.state.submitted[0].orderId])
  } else {
    if (credentialRoute) await scenario('broker-paper', true)
    assert.deepEqual(fake.state.submitted, [])
    assert.deepEqual(fake.state.cancelled, [])
  }
} finally {
  try { await windowsFixture?.close() } finally {
    simulator?.restore()
    fake.restore()
    if (!stage || (researchRuntime && !readdirSync(join(stage, 'homes')).length)) cleanup()
    else console.warn('Retained incomplete or uncertain test release:', stage)
  }
}

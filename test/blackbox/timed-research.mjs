import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { boot, cleanup, gate, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { suite } from '../unit/_harness.mjs'

const s = suite('blackbox-timed-research')
const prefix = '/api/longbridge-trader'
const key = 'longbridgeIsolatedResearchWorker'
const fake = installFakeBroker()
const creds = join(home(), 'research-paper.json')
writeFileSync(creds, JSON.stringify({ appKey: 'fixture-paper', appSecret: 'fixture-secret', accessToken: fakeToken('paper') }))
const dto = { symbol: '2801.HK', thesis: 'Synthetic draft only; this is not trade authorization.', confidence: 0.2 }
const headers = { origin: undefined, 'x-longbridge-operator': '1' }
const action = (app, body) => app.call(`${prefix}/action`, { method: 'POST', headers, body })
async function ok(response) {
  const res = await response
  assert.equal(res.status, 200, res.text)
  return res.json.data
}
async function dispose(app) { await app.stop(); await app.close() }

async function seed(name) {
  const config = { paperOnly: true, toolExposure: 'read-only', allowBrokerPaperReadOnly: true, paperCredentialsFile: creds,
    stateFile: join(home(), `${name}-state.json`), pipelinesFile: join(home(), `${name}-pipelines.json`),
    crewsFile: join(home(), `${name}-crews.json`), paperFile: join(home(), `${name}-paper.json`) }
  const app = await boot(config)
  try {
    const { pipeline } = await ok(action(app, { action: 'pipeline-create', pipeline: {
      name, theme: 'offline research', pool: 'short', currency: 'HKD', capital: 60000, symbols: [dto.symbol], markets: ['HK'],
    } }))
    await ok(action(app, { action: 'crew-open', pipeline: pipeline.id }))
    return { config, pipeline: pipeline.id, claims: `${config.stateFile}.research-claims.sqlite` }
  } finally { await dispose(app) }
}
function plan(pipeline, mode, delayMs = 700) {
  return { pipeline, mode, taskId: 'host-research-test', slotMs: Date.now() + delayMs, maxLagMs: 5000 }
}
const draftList = (pipeline, mode) => ({ action: 'research-draft-list', pipeline, mode })
async function activity(app, mode, pipeline, state) {
  const observe = format => app.tools.get('lb_observe').execute({ view:'teams',format },{})
  const { data } = JSON.parse(await observe('json'))
  assert.equal(data.mode,mode)
  assert.equal(data.manualHost,false)
  assert.equal(data.rows.length,1)
  const [row]=data.rows
  assert.equal(row.pipeline,pipeline)
  assert.equal(row.schedule.state,state)
  assert.equal(row.pilot,mode==='paper'?'absent':undefined)
  assert.doesNotMatch(JSON.stringify(data),/fixture|thesis|token|host-research-test|runId|2801|timed:/)
  assert.match(await observe('text'),/定时研究仅运行一次，不下单/)
  return data
}
async function waitFor(app, list, state) {
  const deadline = Date.now() + 5000
  do {
    const data = await ok(action(app, list))
    if (data.schedule?.state === state) return data
    await delay(20)
  } while (Date.now() < deadline)
  assert.fail(`timed research did not reach ${state}`)
}

for (const mode of ['paper', 'broker-paper']) s.test(`${mode}: the Host timer reaches authenticated draft review only`, async () => {
  const { config, pipeline, claims } = await seed(mode)
  const timedResearch = plan(pipeline, mode)
  let calls = 0
  const services = new Map([[key, { async runResearch(request) {
    calls++
    assert.deepEqual(Object.keys(request).sort(), ['context', 'ensureCurrent', 'mode', 'pipeline', 'runId', 'signal'])
    assert.equal(request.context.orderAuthority, false)
    assert.deepEqual(request.context.rules, [])
    assert.equal(Object.isFrozen(request), true)
    assert.equal(request.mode, mode)
    assert.equal(request.pipeline, pipeline)
    assert.equal(request.signal.aborted, false)
    request.ensureCurrent()
    return JSON.stringify(dto)
  } }]])
  const app = await boot({ ...config, timedResearch }, { services })
  const list = draftList(pipeline, mode)
  try {
    if (mode === 'broker-paper') {
      assert.equal(existsSync(claims), false)
      assert.equal(calls, 0)
      await activity(app,'paper',pipeline,'absent')
      await ok(app.call(`${prefix}/mode`, { method: 'POST', body: { mode } }))
    }
    await activity(app,mode,pipeline,'armed')
    const premature = await action(app, { action: 'timed-research-run', pipeline, mode, slotMs: timedResearch.slotMs })
    assert.equal(premature.json?.ok, false)
    assert.equal(calls, 0)
    assert.deepEqual(await ok(action(app, list)), { pipeline, mode, drafts: [], more: false, feedback: null,
      schedule: { slotMs: timedResearch.slotMs, state: 'armed' } })
    const data = await waitFor(app, list, 'draft-recorded')
    assert.equal(data.drafts.length, 1)
    assert.equal(data.feedback.total, 1)
    assert.equal(data.feedback.unclassified, 1)
    assert.equal(calls, 1)
    const { runId, ...record } = data.drafts[0]
    assert.deepEqual(record, dto)
    const review = { ...list, action: 'research-draft-review', runId, review: 'acknowledge', confirm: 'REVIEW_RESEARCH_DRAFT' }
    gate.browser = false
    try {
      assert.equal((await action(app, list)).status, 403)
      assert.equal((await action(app, review)).status, 403)
    } finally { gate.browser = true }
    assert.deepEqual(await ok(action(app, review)), { runId, status: 'acknowledged' })
    assert.deepEqual((await ok(action(app, list))).drafts, [])
    assert.equal((await action(app, review)).status, 409)
    assert.equal(app.tools.has('lb_execute_ticket'), false)
    const claim = new DatabaseSync(claims, { readOnly: true })
    try { assert.equal(claim.prepare('SELECT count(*) AS n FROM one_shot_claim').get().n, 1) } finally { claim.close() }
    const snap = await ok(app.call(`${prefix}/snapshot`))
    assert.deepEqual(snap.orders.rows, [])
    assert.deepEqual(snap.teamActivity, await activity(app,mode,pipeline,'draft-recorded'))
  } finally { await dispose(app) }
  const restarted = await boot({ ...config, timedResearch }, { services })
  try {
    if (mode === 'broker-paper') await ok(restarted.call(`${prefix}/mode`, { method: 'POST', body: { mode } }))
    assert.deepEqual((await ok(action(restarted, list))).schedule, { slotMs: timedResearch.slotMs, state: 'stale' })
    await activity(restarted,mode,pipeline,'stale')
    assert.equal(calls, 1)
  } finally { await dispose(restarted) }
})

s.test('missing worker, unreviewed plan fields, and unload never claim a slot', async () => {
  const { config, pipeline, claims } = await seed('unavailable')
  const list = draftList(pipeline, 'paper')
  const timedResearch = plan(pipeline, 'paper', 1000)
  const app = await boot({ ...config, timedResearch })
  try {
    assert.equal((await ok(action(app, list))).schedule?.state, 'worker-unavailable')
    await activity(app,'paper',pipeline,'unavailable')
  } finally { await dispose(app) }
  let calls = 0
  const services = new Map([[key, { runResearch() { calls++; return JSON.stringify(dto) } }]])
  const invalid = await boot({ ...config, timedResearch: { ...timedResearch, command: 'not a plan field' } }, { services })
  try {
    assert.equal((await ok(action(invalid, list))).schedule, undefined)
    await activity(invalid,'paper',pipeline,'invalid')
  } finally { await dispose(invalid) }
  const next = await boot({ ...config, timedResearch }, { services })
  try { assert.equal((await ok(action(next, list))).schedule?.state, 'armed') } finally { await dispose(next) }
  await delay(Math.max(0, timedResearch.slotMs - Date.now()) + 60)
  assert.equal(calls, 0)
  assert.equal(existsSync(claims), false)
})

s.test('a replaced worker cannot persist the output of the old worker', async () => {
  const { config, pipeline } = await seed('replacement')
  const list = draftList(pipeline, 'paper')
  const timedResearch = plan(pipeline, 'paper', 250)
  let finish
  const services = new Map([[key, { runResearch() { return new Promise(resolve => { finish = resolve }) } }]])
  const app = await boot({ ...config, timedResearch }, { services })
  try {
    await waitFor(app, list, 'dispatching')
    await activity(app,'paper',pipeline,'dispatching')
    assert.equal(typeof finish, 'function')
    services.set(key, { runResearch() { assert.fail('a replacement worker must not run') } })
    finish(JSON.stringify(dto))
    const data = await waitFor(app, list, 'denied')
    assert.equal(data.schedule.code, 'RESEARCH_SCOPE_UNAVAILABLE')
    await activity(app,'paper',pipeline,'denied')
    assert.deepEqual(data.drafts, [])
  } finally { await dispose(app) }
})

const runtime = { endpoint: 'https://no-network.invalid/chat/completions', model: 'fixture-model',
  release: 'a'.repeat(32), sha256: 'b'.repeat(64) }

s.test('a dedicated release never falls back to an ambient worker or environment reference', async () => {
  const { config, pipeline, claims } = await seed('private-worker')
  const list = draftList(pipeline, 'paper')
  let calls = 0
  const services = new Map([[key, { runResearch() { calls++; return JSON.stringify(dto) } }]])
  for (const [researchRuntime, expected] of [[runtime, 'worker-unavailable'],
    [{ ...runtime, command: 'not allowed' }, 'runtime-invalid'], [null, 'runtime-invalid']]) {
    const app = await boot({ ...config, researchRuntime, timedResearch: plan(pipeline, 'paper') }, { services })
    try { assert.equal((await ok(action(app, list))).schedule.state, expected) } finally { await dispose(app) }
  }
  assert.equal(existsSync(claims), false)
  assert.equal(calls, 0)
})

for (const failure of ['missing', 'revoke', 'store-error']) s.test(`dedicated record ${failure} denies after claim without leaking details`, async () => {
  const { config, pipeline, claims } = await seed(`private-${failure}`)
  const list = draftList(pipeline, 'paper')
  const events = new EventEmitter()
  let reads = 0, other = 0, observed
  const services = new Map([[key, { runResearch() { other++ } }], ['credentials', {
    resolve() { other++ },
    async readRecord(address) {
      reads++
      observed = address
      if (failure === 'store-error') throw Error('private-store-error')
      if (failure === 'revoke') {
        events.emit('credentials/record-updated', address)
        return { kind: 'api-key', key: 'fixture-only' }
      }
    },
  }]])
  const timedResearch = plan(pipeline, 'paper', 300)
  const app = await boot({ ...config, researchRuntime: runtime, timedResearch }, { services, events })
  try {
    events.emit('credentials/record-updated', 'unrelated/plugin')
    const result = await waitFor(app, list, 'denied')
    assert.deepEqual(result.drafts, [])
    assert.equal(result.feedback.total, 1)
    assert.equal(result.feedback[failure === 'revoke' ? 'stopped' : 'failed'], 1)
    assert(!JSON.stringify(result).includes('private-store-error'))
    assert.equal(result.schedule.code, failure === 'revoke' ? 'RESEARCH_STOPPED' : 'RESEARCH_CREDENTIAL_UNAVAILABLE')
    assert.equal(reads, 1)
    assert.equal(other, 0)
    assert.match(observed, /^longbridge-trader\/research-paper-pl\d{6,32}-[a-f0-9]{64}$/u)
    assert(!JSON.stringify(result).includes(observed))
    const db = new DatabaseSync(claims, { readOnly: true })
    try { assert.equal(db.prepare('SELECT count(*) AS n FROM one_shot_claim').get().n, 1) } finally { db.close() }
  } finally { await dispose(app) }
  assert.equal(events.listenerCount('credentials/record-updated'), 0)
})

try {
  await s.run()
  assert.deepEqual(fake.state.submitted, [])
  assert.deepEqual(fake.state.cancelled, [])
} finally { fake.restore(); cleanup() }

import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { boot, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'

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
async function activity(app, mode, pipeline, state, diagnostic = state) {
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
  const inspect = await app.tools.get('lb_observe').execute({view:'teams',pipeline,format:'json'},{})
  const {data:single} = JSON.parse(inspect)
  assert.deepEqual(single.rows,[row])
  assert.equal(single.diagnosis.code,diagnostic)
  assert.equal(single.diagnosis.orderAuthority,false)
  assert.doesNotMatch(inspect,/fixture|thesis|token|host-research-test|runId|2801|timed:/)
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

const runtime = { endpoint: 'https://no-network.invalid/chat/completions', model: 'fixture-model',
  release: 'a'.repeat(32), sha256: 'b'.repeat(64) }

export { prefix, key, fake, dto, action, ok, dispose, seed, plan, draftList, activity, waitFor, runtime }

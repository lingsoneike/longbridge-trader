// Real route and SQLite persistence against a temporary profile; no broker.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { boot, cleanup, gate, home } from './_env.mjs'
import { suite } from '../unit/_harness.mjs'

const now = Date.parse('2026-12-01T10:00:00+08:00')
const stateFile = join(home(), 'workspace-state.json')
const paperFile = join(home(), 'workspace-paper.json')
const dbFile = `${stateFile}.teams.sqlite`
const config = { paperOnly: true, testNow: now, stateFile, paperFile, watchdogEnabled: false }
const path = '/api/longbridge-trader'
const desktop = { origin: undefined, 'x-longbridge-operator': '1' }
let app = await boot(config)
const call = (body, headers = desktop) => app.call(`${path}/action`, { method: 'POST', body, headers })
async function action(body) {
  const res = await call(body)
  assert.equal(res.status, 200, res.text)
  return res.json.data
}
async function refusal(body, code, headers) {
  const res = await call(body, headers)
  assert.equal(res.json?.error?.code, code, res.text)
}
async function snapshot() {
  const res = await app.call(`${path}/snapshot`)
  assert.equal(res.status, 200, res.text)
  return res.json.data
}
async function pipeline(name, symbols) {
  const payload = { name, theme: name, pool: 'short', capital: 60000, currency: 'HKD', symbols, markets: ['HK'] }
  return (await action({ action: 'pipeline-create', pipeline: payload })).pipeline.id
}
const stop = async () => { await app.stop(); await app.close() }
const s = suite('blackbox-team-workspace-draft')
let id, digest
s.test('team workspace drafts appear without writing spec and flag missing or overlapping lists', async () => {
  id = await pipeline('workspace', ['9988.HK'])
  const missing = await pipeline('missing whitelist', [])
  const overlap = await pipeline('overlap', ['9988.HK'])
  assert.deepEqual((await snapshot()).teamPilotDrafts, [])
  const team = await action({ action: 'crew-open', pipeline: id })
  const secret = team.brief.match(/crew="([A-F0-9]+)"/)?.[1]
  assert.ok(secret)
  await action({ action: 'crew-open', pipeline: missing })
  let view = await snapshot()
  const blocked = view.teamPilotDrafts.find(x => x.pipeline === id)
  assert.equal(blocked.status, 'blocked')
  assert.equal(blocked.code, 'TEAM_DRAFT_OVERLAP')
  assert.ok(blocked.message.includes(overlap))
  assert.equal(view.teamPilotDrafts.find(x => x.pipeline === missing).code, 'TEAM_DRAFT_SYMBOLS')
  assert.ok(!JSON.stringify(view).includes(secret))
  assert.equal(existsSync(dbFile), false)
  await action({ action: 'pipeline-toggle', pipeline: overlap, enabled: false })
  view = await snapshot()
  assert.equal(view.teamPilotDrafts.find(x => x.pipeline === id).status, 'ready')
  assert.deepEqual(view.teamPilotDrafts.find(x => x.pipeline === id).draft.symbols, ['9988.HK'])
})

s.test('explicit confirmed same-browser save pins the preview and begins paused', async () => {
  const { draft } = (await snapshot()).teamPilotDrafts.find(x => x.pipeline === id)
  const form = { action: 'team-pilot-draft-preview', pipeline: id, ...draft.defaults }
  const before = readFileSync(paperFile, 'utf8')
  await refusal(form, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  gate.browser = false
  try { await refusal(form, 'BROWSER_OPERATOR_REQUIRED') } finally { gate.browser = true }
  await refusal({ ...form, pilotUntil: '2026-11-30T16:00:00+08:00' }, 'TEAM_DRAFT_EXPIRY')
  const preview = await action(form)
  digest = preview.digest
  assert.equal(preview.spec.maxOrderNotional, draft.defaults.maxOrderNotional)
  assert.equal(existsSync(dbFile), false)
  const save = { ...form, action: 'team-pilot-draft-save', digest }
  await refusal(save, 'CONFIRM_REQUIRED')
  save.confirm = 'SAVE_LOCAL_PAPER_PILOT'
  await refusal({ ...save, maxOrderNotional: save.maxOrderNotional / 2 }, 'TEAM_DRAFT_CHANGED')
  await refusal({ ...save, maxOrderNotional: draft.maxima.maxOrderNotional + 1 }, 'TEAM_SPEC')
  assert.equal(existsSync(dbFile), false)
  const result = await action(save)
  assert.equal(result.status, 'paused')
  assert.equal(result.digest, digest)
  assert.equal(readFileSync(paperFile, 'utf8'), before)
  await refusal(save, 'TEAM_ALREADY_CONFIGURED')
  assert.equal((await snapshot()).teamPilotDrafts.some(x => x.pipeline === id), false)
  const db = new DatabaseSync(dbFile, { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM workspace_team_specs').get().n, 1)
    assert.equal(db.prepare('SELECT count(*) AS n FROM team_cycles').get().n, 0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM execution_intents').get().n, 0)
  } finally { db.close() }
})

s.test('restart loads the saved workspace spec; activation and cycle remain separate browser actions', async () => {
  await stop()
  app = await boot(config)
  const [row] = (await snapshot()).teamPilots
  assert.equal(row.pipeline, id)
  assert.equal(row.spec.digest, digest)
  assert.equal(row.status, 'paused')
  const activation = { action: 'team-pilot-activate', pipeline: id, confirm: 'ACTIVATE_PAPER', digest }
  const start = { action: 'team-cycle-start', pipeline: id, digest }
  gate.browser = false
  try { await refusal(activation, 'BROWSER_OPERATOR_REQUIRED') } finally { gate.browser = true }
  await refusal(start, 'TEAM_NOT_READY')
  await action(activation)
  gate.browser = false
  try { await refusal(start, 'BROWSER_OPERATOR_REQUIRED') } finally { gate.browser = true }
  const { cycle } = await action(start)
  await action({ action: 'team-cycle-finish', pipeline: id, fence: cycle.fence })
  await action({ action: 'team-pilot-pause', pipeline: id })
  const [after] = (await snapshot()).teamPilots
  assert.equal(after.status, 'paused')
  assert.equal(after.cycle.state, 'done')
  assert.equal(after.cycle.reason, 'no-intent')
  assert.equal(after.unresolved, 0)
})

s.test('a workspace pilot cannot rearm on restart or when the paperOnly lock is removed', async () => {
  const activate = { action: 'team-pilot-activate', pipeline: id, confirm: 'ACTIVATE_PAPER', digest }
  await action(activate)
  assert.equal((await snapshot()).teamPilots[0].status, 'active')
  await stop()
  app = await boot({ ...config, paperOnly: false })
  const view = await snapshot()
  assert.equal(view.teamPilots[0].status, 'paused')
  assert.deepEqual(view.teamPilotDrafts, [])
  await refusal(activate, 'TEAM_PAPER_ONLY')
})

s.test('restart never silently recreates a missing ledger after workspace registration', async () => {
  await stop()
  const backup = `${paperFile}.backup`
  renameSync(paperFile, backup)
  app = await boot(config)
  const [row] = (await snapshot()).teamPilots
  assert.equal(row.status, 'paused')
  assert.ok(row.deployment.blockers.includes('TEAM_PAPER_INTEGRITY'))
  assert.equal(existsSync(paperFile), false)
  assert.equal(existsSync(backup), true)
})

try { await s.run() } finally { await stop(); cleanup() }

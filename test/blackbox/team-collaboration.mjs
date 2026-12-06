// Real panel HTTP dispatch in a temporary profile, without a native Agent host.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, cleanup, gate, home } from './_env.mjs'
import { suite } from '../unit/_harness.mjs'

const s = suite('blackbox-team-collaboration')
const prefix = '/api/longbridge-trader'
const stateFile = join(home(), 'collaboration-state.json')
const report = {
  id: 'DEMO-BOUND', source: 'manual-session-demo', pipeline: 'PL000001', crew: 'CR000001',
  observedAt: 1796189271000, scope: 'fixture scope', result: 'fixture summary',
  roles: ['lead', 'researcher', 'trader', 'risk', 'inspector'].map(role => ({ role, sessionAgent: `fixture-${role}`, output: `fixture ${role}` })),
}
writeFileSync(`${stateFile}.collaboration-reports.json`, JSON.stringify({ version: 1, reports: [
  report, { ...report, id: 'DEMO-WRONG-CREW', crew: 'CR000002' },
  { ...report, id: 'DEMO-WRONG-PIPELINE', pipeline: 'PL000002' },
  { ...report, id: 'DEMO-NOT-VALID', roles: report.roles.slice(0, 4) },
] }))
const app = await boot({ stateFile, paperOnly: true, watchdogEnabled: false, toolExposure: 'read-only' })
const marker = { origin: undefined, 'x-longbridge-operator': '1' }
const action = (body, headers = marker) => app.call(`${prefix}/action`, { method: 'POST', body, headers })
async function expectStatus(body, status, code, headers) {
  const result = await action(body, headers)
  assert.equal(result.status, status, result.text)
  if (code) assert.equal(result.json?.error?.code, code, result.text)
  return result.json?.data
}
async function snapshot() {
  const result = await app.call(`${prefix}/snapshot`)
  assert.equal(result.status, 200, result.text)
  return result.json.data
}

s.test('unsupported runtime shows no running roles and rejects every start path', async () => {
  const { pipeline } = await expectStatus({ action: 'pipeline-create', pipeline: {
    name: 'collaboration fixture', theme: 'readonly checks', pool: 'short', currency: 'HKD', capital: 60000, symbols: ['2801.HK'], markets: ['HK'],
  } }, 200)
  assert.deepEqual((await snapshot()).teamCollaboration, {})
  const { brief } = await expectStatus({ action: 'crew-open', pipeline: pipeline.id }, 200)
  const token = brief.match(/crew="([A-F0-9]+)"/)?.[1]
  assert.ok(token)
  const draft = { action: 'team-collaboration-start', pipeline: pipeline.id, mode: 'paper', confirm: 'START_READONLY_COLLABORATION' }
  const response = await snapshot()
  assert.deepEqual(Object.keys(response.teamCollaboration), [pipeline.id])
  const row = response.teamCollaboration[pipeline.id]
  assert.equal(row.available, false)
  assert.equal(row.run, null)
  assert.deepEqual(row.reports.map(x => x.id), [report.id])
  assert.equal(row.reports[0].handoffs.length, 5)
  assert.equal(row.reports[0].handoffs[0].sessionAgent, 'fixture-lead')
  assert.equal(Object.hasOwn(row.reports[0].handoffs[0], 'agentId'), false)
  assert.match(row.reason, /Agent/)
  assert.ok(!JSON.stringify(response).includes(token))
  await expectStatus(draft, 403, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  gate.browser = false
  try { await expectStatus(draft, 403, 'BROWSER_OPERATOR_REQUIRED') } finally { gate.browser = true }
  await expectStatus({ ...draft, confirm: undefined }, 400, 'CONFIRM_REQUIRED')
  await expectStatus({ ...draft, mode: 'broker-paper' }, 409, 'COLLABORATION_SCOPE_CHANGED')
  await expectStatus(draft, 409, 'COLLABORATION_UNAVAILABLE')
  const after = await snapshot()
  assert.equal(after.teamCollaboration[pipeline.id].run, null)
  assert.equal(after.orders.rows.length, 0)
  assert.equal(app.tools.has('lb_execute_ticket'), false)
})

s.test('knowledge panel requires operator and keeps trial separate from orders', async () => {
  const create = (name, symbol) => expectStatus({ action: 'pipeline-create', pipeline: {
    name, theme: 'knowledge fixture', pool: 'short', currency: 'HKD', capital: 60000, symbols: [symbol], markets: ['HK'],
  } }, 200)
  const { pipeline } = await create('Knowledge fixture', '2840.HK')
  const { pipeline: other } = await create('Knowledge other', '939.HK')
  const list = { action: 'knowledge-list', pipeline: pipeline.id }
  await expectStatus(list, 403, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  gate.browser = false
  try { await expectStatus(list, 403, 'BROWSER_OPERATOR_REQUIRED') } finally { gate.browser = true }
  const plain = await expectStatus({ ...list, action: 'knowledge-distill', source: 'Free-form commentary' }, 200)
  assert.equal(plain.readyForReview, false)
  const source = ['Original fixture', '@title Fixture rule', '@symbol 2840.HK', '@effect allow-proposal', '@if fixture true 120000'].join('\n')
  const distilled = await expectStatus({ ...list, action: 'knowledge-distill', source }, 200)
  assert.equal(distilled.readyForReview, true)
  assert.equal(distilled.published, false)
  assert.equal(distilled.candidate.source, source)
  assert.deepEqual((await expectStatus(list, 200)).cards, [])
  const { id, version } = await expectStatus({ ...list, action: 'knowledge-draft', card: distilled.candidate }, 200)
  const preview = { ...list, action: 'knowledge-preview', symbol: '2840.HK', facts: { fixture: { value: true, at: Date.now() - 1 } } }
  assert.equal((await expectStatus(preview, 200)).decision, 'no-trade')
  const publish = { ...list, action: 'knowledge-publish', id, version }
  await expectStatus(publish, 400, 'KNOWLEDGE_CONFIRM')
  await expectStatus({ ...publish, pipeline: other.id, confirm: 'PUBLISH_KNOWLEDGE' }, 409, 'KNOWLEDGE_VERSION')
  await expectStatus({ ...publish, confirm: 'PUBLISH_KNOWLEDGE' }, 200)
  const trial = await expectStatus(preview, 200)
  assert.equal(trial.decision, 'allow-proposal')
  assert.equal(trial.simulatedInputs, true)
  await expectStatus({ ...publish, action: 'knowledge-withdraw', confirm: 'WITHDRAW_KNOWLEDGE' }, 200)
  assert.equal((await expectStatus(preview, 200)).decision, 'no-trade')
  const shared = { action: 'knowledge-shared-preview', source }
  await expectStatus(shared, 200)
  assert.deepEqual((await expectStatus(list, 200)).cards.map(card => card.state), ['withdrawn'])
  const add = { ...shared, action: 'knowledge-shared-add' }
  await expectStatus(add, 400, 'KNOWLEDGE_CONFIRM')
  await expectStatus({ ...add, confirm: 'ADD_SHARED_KNOWLEDGE' }, 403, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  const sharedCard = await expectStatus({ ...add, confirm: 'ADD_SHARED_KNOWLEDGE' }, 200)
  assert.equal((await expectStatus(preview, 200)).decision, 'allow-proposal')
  const ref = { action: 'knowledge-reference-pin', pipeline: pipeline.id, id: sharedCard.id, version: 1, confirm: 'CHANGE_KNOWLEDGE_REFERENCE' }
  await expectStatus(ref, 403, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  await expectStatus({ ...ref, pipeline: other.id }, 409, 'KNOWLEDGE_VERSION')
  await expectStatus(ref, 200)
  const refs = { action: 'knowledge-reference-list', pipeline: pipeline.id }
  assert.equal((await expectStatus(refs, 200)).references[0].version, 1)
  const revision = { ...add, source: source.replace('@effect allow-proposal', '@effect deny'), confirm: 'ADD_SHARED_KNOWLEDGE', id: sharedCard.id, version: sharedCard.version }
  assert.equal((await expectStatus(revision, 200)).version, 2)
  const latestRef = (await expectStatus(refs, 200)).references[0]
  assert.equal(latestRef.id, sharedCard.id)
  assert.equal(latestRef.version, 2)
  assert.equal(latestRef.card.effect, 'deny')
  await expectStatus(ref, 409, 'KNOWLEDGE_VERSION')
  await expectStatus({ ...ref, version: 2 }, 200)
  const remove = { ...ref, action: 'knowledge-reference-remove' }
  await expectStatus(remove, 409, 'KNOWLEDGE_VERSION')
  assert.equal((await expectStatus(refs, 200)).references[0].version, 2)
  await expectStatus({ ...remove, version: 2 }, 200)
  assert.deepEqual((await expectStatus(refs, 200)).references, [])
  assert.equal((await expectStatus(preview, 200)).decision, 'no-trade')
  await expectStatus(revision, 400, 'KNOWLEDGE_DRAFT')
  const historical = await expectStatus({ ...add, source: source.replace('@title Fixture rule', '@title Renamed rule'), confirm: 'ADD_SHARED_KNOWLEDGE' }, 200)
  assert.deepEqual(historical, { id: sharedCard.id, version: 1, state: 'superseded', duplicate: true })
  const current = await expectStatus({ ...revision, id: undefined, version: undefined }, 200)
  assert.deepEqual(current, { id: sharedCard.id, version: 2, state: 'published', duplicate: true })
  assert.equal((await expectStatus(preview, 200)).decision, 'no-trade')
  assert.deepEqual((await expectStatus(list, 200)).cards.filter(card => card.id === sharedCard.id).sort((a, b) => b.version - a.version).map(card => card.state), ['published', 'superseded'])
  assert.deepEqual((await expectStatus({ ...list, pipeline: other.id }, 200)).cards, [])
  assert.equal((await snapshot()).orders.rows.length, 0)
})

try { await s.run() } finally { await app.stop(); await app.close(); cleanup() }

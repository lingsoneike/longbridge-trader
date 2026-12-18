// Real panel HTTP dispatch in a temporary profile, without a native Agent host.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { boot, cleanup, gate, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { suite } from '../unit/_harness.mjs'
import { createKnowledgeReferences } from '../../lib/team/knowledge-references.js'
import { createResearchDrafts, researchDraftBinding } from '../../lib/team/research-drafts.js'

const s = suite('blackbox-team-collaboration')
const prefix = '/api/longbridge-trader'
let stateFile = join(home(), 'collaboration-state.json')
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
let pipelinesFile = join(home(), 'collaboration-pipelines.json')
let crewsFile = join(home(), 'collaboration-crews.json')
const paperCredentialsFile = join(home(), 'collaboration-fixture-paper.json')
writeFileSync(paperCredentialsFile, JSON.stringify({ appKey: 'fixture-paper', appSecret: 'fixture-secret', accessToken: fakeToken('paper') }))
const fake = installFakeBroker()
const config = { stateFile, pipelinesFile, crewsFile, paperCredentialsFile, paperOnly: true,
  allowBrokerPaperReadOnly: true, watchdogEnabled: false, toolExposure: 'read-only' }
let app = await boot(config)
const realDateNow = Date.now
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
  const scopeRevision = id => {
    const db = new DatabaseSync(`${stateFile}.knowledge.sqlite`, { readOnly: true })
    try { return db.prepare('SELECT revision FROM knowledge_scope_revisions WHERE pipeline = ?').get(id)?.revision ?? 0 }
    finally { db.close() }
  }
  await expectStatus(ref, 403, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  await expectStatus({ ...ref, pipeline: other.id }, 409, 'KNOWLEDGE_VERSION')
  assert.equal(scopeRevision(pipeline.id), 0)
  await expectStatus(ref, 200)
  const pinnedRevision = scopeRevision(pipeline.id)
  assert.equal(pinnedRevision, 1)
  await expectStatus(ref, 200)
  assert.equal(scopeRevision(pipeline.id), pinnedRevision)
  const refs = { action: 'knowledge-reference-list', pipeline: pipeline.id }
  assert.equal((await expectStatus(refs, 200)).references[0].version, 1)
  const revision = { ...add, source: source.replace('@effect allow-proposal', '@effect deny'), confirm: 'ADD_SHARED_KNOWLEDGE', id: sharedCard.id, version: sharedCard.version }
  assert.equal((await expectStatus(revision, 200)).version, 2)
  const latestRef = (await expectStatus(refs, 200)).references[0]
  assert.equal(latestRef.id, sharedCard.id)
  assert.equal(latestRef.version, 2)
  assert.equal(latestRef.card.effect, 'deny')
  assert.ok(scopeRevision(pipeline.id) > pinnedRevision)
  await expectStatus(ref, 409, 'KNOWLEDGE_VERSION')
  await expectStatus({ ...ref, version: 2 }, 200)
  const remove = { ...ref, action: 'knowledge-reference-remove' }
  const beforeRemove = scopeRevision(pipeline.id)
  await expectStatus(remove, 409, 'KNOWLEDGE_VERSION')
  assert.equal(scopeRevision(pipeline.id), beforeRemove)
  assert.equal((await expectStatus(refs, 200)).references[0].version, 2)
  await expectStatus({ ...remove, version: 2 }, 200)
  assert.deepEqual((await expectStatus(refs, 200)).references, [])
  assert.equal(scopeRevision(pipeline.id), beforeRemove + 1)
  assert.equal(scopeRevision(other.id), 0)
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

s.test('a partial team save quarantines the pipeline across restart without affecting its peer', async () => {
  const create = name => expectStatus({ action: 'pipeline-create', pipeline: {
    name, theme: 'source fence', pool: 'short', currency: 'HKD', capital: 1000, symbols: ['2801.HK'], markets: ['HK'],
  } }, 200)
  const { pipeline: peer } = await create('Healthy peer')
  const { pipeline } = await create('Interrupted team save')
  const source = id => {
    const db = new DatabaseSync(`${stateFile}.knowledge.sqlite`, { readOnly: true })
    try { return { ...db.prepare('SELECT revision, pending FROM research_source_revisions WHERE pipeline = ?').get(id) } }
    finally { db.close() }
  }
  const opened = await expectStatus({ action: 'crew-open', pipeline: peer.id }, 200)
  assert.deepEqual(source(peer.id), { revision: 1, pending: 0 })
  const backup = `${crewsFile}.fixture-backup`
  renameSync(crewsFile, backup)
  try {
    mkdirSync(crewsFile)
    const open = { action: 'crew-open', pipeline: pipeline.id }
    await expectStatus(open, 500, 'PERSIST_FAILED')
    const durablePipeline = JSON.parse(readFileSync(pipelinesFile, 'utf8')).items.find(row => row.id === pipeline.id)
    assert.equal(durablePipeline.crewRequired, true, 'first file rename must already have taken effect')
    assert.deepEqual(source(pipeline.id), { revision: 1, pending: 1 })
    await expectStatus(open, 409, 'RESEARCH_SOURCE_PENDING')
  } finally {
    rmdirSync(crewsFile)
    renameSync(backup, crewsFile)
  }
  await app.stop()
  await app.close()
  app = await boot(config)
  const before = readFileSync(crewsFile)
  await expectStatus({ action: 'crew-open', pipeline: pipeline.id }, 409, 'RESEARCH_SOURCE_PENDING')
  assert.deepEqual(readFileSync(crewsFile), before)
  assert.deepEqual(source(pipeline.id), { revision: 1, pending: 1 })
  assert.deepEqual(source(peer.id), { revision: 1, pending: 0 })
  await expectStatus({ action: 'crew-rotate', crew: opened.crew.id }, 200)
  assert.deepEqual(source(peer.id), { revision: 2, pending: 0 })
  assert.deepEqual(source(pipeline.id), { revision: 1, pending: 1 })
  assert.equal((await snapshot()).orders.rows.length, 0)
})

const researchFixtureDraft = Object.freeze({ symbol: '2801.HK', thesis: 'Synthetic research handoff, not a trade', confidence: 0.4 })
function seedHostResearch(pipeline, mode, runId) {
  // This disposable direct connection stands in for the trusted worker's write.
  // The actual HTTP surface has no authority to authorize or record.
  const saved = path => JSON.parse(readFileSync(path, 'utf8')).items
  const row = saved(pipelinesFile).find(row => row.id === pipeline)
  const crew = saved(crewsFile).find(row => row.pipeline === pipeline && row.enabled)
  const db = new DatabaseSync(`${stateFile}.knowledge.sqlite`)
  try {
    const refs = createKnowledgeReferences(db)
    const drafts = createResearchDrafts(db, { resolve: () => researchDraftBinding(row, crew, refs.scopeSnapshot(pipeline).references) })
    const expected = drafts.capture(pipeline, mode)
    const grant = drafts.authorize(expected, runId, Date.now() + 30_000)
    drafts.record(expected, runId, grant, researchFixtureDraft)
  } finally { db.close() }
}

const RESEARCH_MONDAYS_DEC18 = Object.freeze([
  '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16',
  '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14',
])
const RESEARCH_CATEGORIES = Object.freeze(['noTrade', 'insufficientData', 'unclassified', 'failed', 'stopped', 'timeout'])
const RESEARCH_TOTALS = Object.freeze(['total', ...RESEARCH_CATEGORIES])
const RESEARCH_FEEDBACK_KEYS = Object.freeze([...RESEARCH_TOTALS, 'more', 'awaiting', 'unknown'])
const RESEARCH_FEEDBACK_MARKER = 'SYNTHETIC-PRIVATE-FEEDBACK-MARKER-7f3a'
const RESEARCH_WALL_CLOCK = Date.parse('2026-12-18T23:50:00+08:00')
const researchFeedbackDraft = Object.freeze({ symbol: '2801.HK', thesis: RESEARCH_FEEDBACK_MARKER, confidence: 0.4 })
let researchPipelineSerial = 0

function researchBucket(changes = {}) {
  const row = Object.fromEntries(RESEARCH_TOTALS.map(key => [key, 0]))
  for (const key of RESEARCH_CATEGORIES) if (Object.hasOwn(changes, key)) row[key] = changes[key]
  row.total = Object.hasOwn(changes, 'total')
    ? changes.total
    : RESEARCH_CATEGORIES.reduce((sum, key) => sum + row[key], 0)
  return row
}

function expectedResearchWeeks({ weeks = {}, prior = {}, undated = {} } = {}) {
  return {
    weeks: RESEARCH_MONDAYS_DEC18.map((monday, index) => (
      { monday, current: index === 7, ...researchBucket(weeks[index]) }
    )),
    prior: researchBucket(prior),
    undated: researchBucket(undated),
  }
}

function assertResearchListShape(list) {
  const topKeys = ['pipeline', 'mode', 'drafts', 'more', 'feedback']
  assert.deepEqual(Object.keys(list).sort(), [...topKeys, ...(list.feedback === null ? [] : ['feedbackWeeks'])].sort())
  assert.equal(typeof list.pipeline, 'string')
  assert.ok(list.pipeline.length > 0)
  assert.ok(list.mode === 'paper' || list.mode === 'broker-paper')
  assert.ok(Array.isArray(list.drafts) && list.drafts.length <= 50)
  assert.equal(typeof list.more, 'boolean')
  for (const draft of list.drafts) {
    assert.deepEqual(Object.keys(draft).sort(), ['confidence', 'runId', 'symbol', 'thesis'])
    assert.equal(typeof draft.runId, 'string')
    assert.equal(typeof draft.symbol, 'string')
    assert.equal(typeof draft.thesis, 'string')
    assert.equal(typeof draft.confidence, 'number')
  }
  if (list.feedback === null) return
  assert.deepEqual(Object.keys(list.feedback).sort(), [...RESEARCH_FEEDBACK_KEYS].sort())
  for (const key of RESEARCH_TOTALS) assert.ok(Number.isInteger(list.feedback[key]) && list.feedback[key] >= 0)
  assert.equal(typeof list.feedback.more, 'boolean')
  for (const key of ['awaiting', 'unknown']) assert.ok(Number.isInteger(list.feedback[key]) && list.feedback[key] >= 0)
  assert.equal(list.feedback.total,
    RESEARCH_CATEGORIES.reduce((sum, key) => sum + list.feedback[key], 0) + list.feedback.awaiting + list.feedback.unknown)
  const weeks = list.feedbackWeeks
  assert.deepEqual(Object.keys(weeks).sort(), ['prior', 'undated', 'weeks'])
  assert.ok(Array.isArray(weeks.weeks) && weeks.weeks.length === 8)
  for (const [index, row] of weeks.weeks.entries()) {
    assert.deepEqual(Object.keys(row).sort(), ['current', 'monday', ...RESEARCH_TOTALS].sort())
    assert.match(row.monday, /^\d{4}-\d{2}-\d{2}$/u)
    assert.equal(typeof row.current, 'boolean')
    assert.equal(row.current, index === 7)
    for (const key of RESEARCH_TOTALS) assert.ok(Number.isInteger(row[key]) && row[key] >= 0)
    assert.equal(row.total, RESEARCH_CATEGORIES.reduce((sum, key) => sum + row[key], 0))
  }
  for (const group of [weeks.prior, weeks.undated]) {
    assert.deepEqual(Object.keys(group).sort(), [...RESEARCH_TOTALS].sort())
    for (const key of RESEARCH_TOTALS) assert.ok(Number.isInteger(group[key]) && group[key] >= 0)
    assert.equal(group.total, RESEARCH_CATEGORIES.reduce((sum, key) => sum + group[key], 0))
  }
  for (const key of RESEARCH_CATEGORIES) {
    const bucketed = weeks.weeks.reduce((sum, row) => sum + row[key], 0) + weeks.prior[key] + weeks.undated[key]
    assert.equal(bucketed, list.feedback[key], `category ${key} must reconcile with feedback`)
  }
  const bucketedTotal = weeks.weeks.reduce((sum, row) => sum + row.total, 0) + weeks.prior.total + weeks.undated.total
  assert.equal(bucketedTotal + list.feedback.awaiting + list.feedback.unknown, list.feedback.total,
    'every bounded row must be either categorised, awaiting, or unknown')
}

function researchStorage(runIds) {
  const db = new DatabaseSync(`${stateFile}.knowledge.sqlite`, { readOnly: true })
  try {
    const marks = runIds.map(() => '?').join(', ')
    return {
      runs: db.prepare(`SELECT run_id, pipeline, mode, scope_hash, grant_hash, expires_at, status, symbol, thesis, confidence
        FROM research_draft_runs WHERE run_id IN (${marks}) ORDER BY run_id`).all(...runIds).map(row => ({ ...row })),
      feedback: db.prepare(`SELECT run_id, outcome, recorded_at FROM research_feedback
        WHERE run_id IN (${marks}) ORDER BY run_id`).all(...runIds).map(row => ({ ...row })),
    }
  } finally { db.close() }
}

function objectKeys(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return new Set()
  seen.add(value)
  const keys = new Set()
  for (const [key, child] of Object.entries(value)) {
    keys.add(key)
    for (const nested of objectKeys(child, seen)) keys.add(nested)
  }
  return keys
}

function assertNoResearchLeak(value, forbidden, { allowDraftFields = false } = {}) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value)
  const keys = typeof value === 'string' ? new Set() : objectKeys(value)
  for (const key of ['feedbackWeeks', 'noTrade', 'insufficientData', 'unclassified', 'awaiting', 'undated']) {
    assert.equal(keys.has(key), false, `non-browser surface exposed key ${key}`)
  }
  for (const key of ['feedbackWeeks', 'noTrade', 'insufficientData', 'unclassified']) {
    assert.equal(serialized.includes(key), false, `non-browser surface exposed literal ${key}`)
  }
  if (!allowDraftFields) for (const key of ['feedback', 'runId', 'recordedAt', 'recorded_at']) {
    assert.equal(keys.has(key), false, `non-browser surface exposed key ${key}`)
  }
  for (const text of forbidden) assert.equal(serialized.includes(text), false, `non-browser surface exposed ${text}`)
}

async function freshResearchPipeline(label, symbol = '2801.HK') {
  const { pipeline } = await expectStatus({ action: 'pipeline-create', pipeline: {
    name: `feedback-${label}-${++researchPipelineSerial}`, theme: 'feedback week fixture',
    pool: 'short', currency: 'HKD', capital: 60000, symbols: [symbol], markets: ['HK'],
  } }, 200)
  const { crew } = await expectStatus({ action: 'crew-open', pipeline: pipeline.id }, 200)
  assert.ok(crew?.id)
  return pipeline.id
}

async function withResearchHarness(pipeline, mode, at, fn) {
  // A disposable direct connection stands in for the trusted worker. The HTTP
  // surface can only list and review; it cannot authorize or record feedback.
  const saved = path => JSON.parse(readFileSync(path, 'utf8')).items
  const row = saved(pipelinesFile).find(item => item.id === pipeline)
  const crew = saved(crewsFile).find(item => item.pipeline === pipeline && item.enabled)
  assert.ok(row, `missing pipeline ${pipeline}`)
  assert.ok(crew, `missing enabled crew for ${pipeline}`)
  const db = new DatabaseSync(`${stateFile}.knowledge.sqlite`)
  let now = at
  try {
    const refs = createKnowledgeReferences(db)
    const drafts = createResearchDrafts(db, {
      now: () => now,
      resolve: (id, requestedMode, time) => id === pipeline && requestedMode === mode
        ? researchDraftBinding(row, crew, refs.scopeSnapshot(pipeline).references, time)
        : null,
    })
    const scope = drafts.capture(pipeline, mode)
    return await fn({ drafts, scope, setTime: value => { now = value } })
  } finally { db.close() }
}

async function seedRecordedResearch(pipeline, mode, entries) {
  await withResearchHarness(pipeline, mode, entries[0].at, async ({ drafts, scope, setTime }) => {
    for (const entry of entries) {
      setTime(entry.at)
      const grant = drafts.authorize(scope, entry.runId, entry.deadline ?? entry.at + 60_000)
      drafts.record(scope, entry.runId, grant, entry.draft ?? researchFeedbackDraft,
        Object.hasOwn(entry, 'decision') ? entry.decision : 'no-trade')
    }
  })
}

async function seedFailedResearch(pipeline, mode, baseAt, deadline, failures, winner) {
  await withResearchHarness(pipeline, mode, baseAt, async ({ drafts, scope, setTime }) => {
    const grants = new Map([[winner.runId, drafts.authorize(scope, winner.runId, deadline)]])
    for (const runId of failures) grants.set(runId, drafts.authorize(scope, runId, deadline))
    setTime(baseAt + 1)
    for (const runId of failures) drafts.abandon(scope, runId, grants.get(runId), 'RESEARCH_FAILED')
    setTime(winner.at)
    drafts.record(scope, winner.runId, grants.get(winner.runId), winner.draft ?? researchFeedbackDraft,
      Object.hasOwn(winner, 'decision') ? winner.decision : 'no-trade')
  })
}

async function switchResearchMode(mode) {
  const result = await app.call(`${prefix}/mode`, { method: 'POST', body: { mode } })
  assert.equal(result.status, 200, result.text)
  assert.equal(result.json?.data?.mode, mode)
  return result.json.data
}

async function withFixedResearchWallClock(fn) {
  const realNow = Date.now
  Date.now = () => RESEARCH_WALL_CLOCK
  try { return await fn() } finally { Date.now = realNow }
}

function researchListRequest(pipeline, mode = 'paper') {
  return { action: 'research-draft-list', pipeline, mode }
}

function researchReviewRequest(pipeline, runId, review, mode = 'paper') {
  return { ...researchListRequest(pipeline, mode), action: 'research-draft-review', runId, review, confirm: 'REVIEW_RESEARCH_DRAFT' }
}

function toolSurface(appInstance) {
  return [...appInstance.tools.entries()].map(([name, definition]) => JSON.stringify({
    name, description: definition.description, parameters: definition.parameters, output: definition.output,
  })).join('\n')
}

s.test('research drafts are scoped browser-only data, review is not a trading action', async () => {
  const list = { action: 'research-draft-list', pipeline: report.pipeline, mode: 'paper' }
  const runId = 'fixture-paper-first'
  const review = { ...list, action: 'research-draft-review', runId, review: 'acknowledge', confirm: 'REVIEW_RESEARCH_DRAFT' }
  await expectStatus(list, 403, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  gate.browser = false
  try { await expectStatus(list, 403, 'BROWSER_OPERATOR_REQUIRED') } finally { gate.browser = true }
  assert.ok((await snapshot()).researchDraftPipelines.includes(list.pipeline))
  assert.deepEqual(await expectStatus(list, 200), { pipeline: list.pipeline, mode: 'paper', drafts: [], more: false, feedback: null })
  seedHostResearch(list.pipeline, 'paper', runId)
  seedHostResearch(list.pipeline, 'paper', 'fixture-paper-stale')
  await app.stop()
  await app.close()
  app = await boot(config)
  const current = await expectStatus(list, 200)
  assert.equal(current.drafts.length, 2)
  assert.equal(current.feedback.unclassified, 2)
  assert.deepEqual(current.drafts.find(row => row.runId === runId), { runId, ...researchFixtureDraft })
  await expectStatus({ ...review, mode: 'broker-paper' }, 409, 'RESEARCH_MODE_CHANGED')
  await expectStatus({ ...review, confirm: undefined }, 400, 'CONFIRM_REQUIRED')
  await expectStatus({ ...review, review: 'execute' }, 400, 'RESEARCH_REVIEW_INVALID')
  await expectStatus(review, 403, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  assert.deepEqual(await expectStatus(review, 200), { runId, status: 'acknowledged' })
  await expectStatus(review, 409, 'RESEARCH_DRAFT_UNAVAILABLE')
  const { crew } = await expectStatus({ action: 'crew-open', pipeline: list.pipeline }, 200)
  await expectStatus({ action: 'crew-rotate', crew: crew.id }, 200)
  assert.deepEqual((await expectStatus(list, 200)).drafts, [])
  await expectStatus({ ...review, runId: 'fixture-paper-stale' }, 409, 'RESEARCH_DRAFT_UNAVAILABLE')
  assert.equal(app.tools.has('lb_execute_ticket'), false)
  assert.equal((await snapshot()).orders.rows.length, 0)
})

s.test('mode switch fences research durably, and a later successful switch cannot clear quarantine', async () => {
  const switchMode = async (mode, status, code) => {
    const result = await app.call(`${prefix}/mode`, { method: 'POST', body: { mode } })
    assert.equal(result.status, status, result.text)
    if (code) assert.equal(result.json?.error?.code, code, result.text)
    return result.json?.data
  }
  const source = () => {
    const db = new DatabaseSync(`${stateFile}.knowledge.sqlite`, { readOnly: true })
    try {
      const row = db.prepare('SELECT revision, pending FROM research_source_revisions WHERE pipeline = ?').get('@account-mode')
      return row ? { ...row } : null
    } finally { db.close() }
  }
  const scope = async () => (await snapshot()).teamCollaboration[report.pipeline]
  assert.equal(source(), null)
  assert.equal((await switchMode('paper', 200)).changed, false)
  await switchMode('live', 409, 'PAPER_ONLY')
  assert.equal(source(), null)
  assert.equal((await switchMode('broker-paper', 200)).mode, 'broker-paper')
  assert.deepEqual(source(), { revision: 1, pending: 0 })
  const list = { action: 'research-draft-list', pipeline: report.pipeline, mode: 'broker-paper' }
  assert.ok((await snapshot()).researchDraftPipelines.includes(list.pipeline))
  const runId = 'fixture-broker-paper-first'
  seedHostResearch(list.pipeline, list.mode, runId)
  assert.deepEqual((await expectStatus(list, 200)).drafts, [{ runId, ...researchFixtureDraft }])
  assert.deepEqual(await expectStatus({ ...list, action: 'research-draft-review', runId, review: 'dismiss',
    confirm: 'REVIEW_RESEARCH_DRAFT' }, 200), { runId, status: 'dismissed' })
  assert.deepEqual((await expectStatus(list, 200)).drafts, [])
  assert.equal((await switchMode('paper', 200)).mode, 'paper')
  assert.deepEqual(source(), { revision: 2, pending: 0 })

  const backup = `${stateFile}.fixture-backup`
  renameSync(stateFile, backup)
  try {
    mkdirSync(stateFile)
    await switchMode('broker-paper', 500, 'PERSIST_FAILED')
    assert.deepEqual(source(), { revision: 3, pending: 1 })
  } finally {
    rmdirSync(stateFile)
    renameSync(backup, stateFile)
  }
  assert.equal((await snapshot()).mode, 'paper')
  assert.match((await scope()).reason, /账户模式写入状态未确认/)
  await app.stop()
  await app.close()
  app = await boot(config)
  assert.equal((await snapshot()).mode, 'paper')
  assert.match((await scope()).reason, /账户模式写入状态未确认/)
  assert.equal((await switchMode('broker-paper', 200)).mode, 'broker-paper')
  assert.deepEqual(source(), { revision: 3, pending: 1 })
  assert.match((await scope()).reason, /账户模式写入状态未确认/)
  assert.equal((await switchMode('paper', 200)).mode, 'paper')
  assert.deepEqual(fake.state.submitted, [])
  assert.deepEqual(fake.state.cancelled, [])
  assert.equal((await snapshot()).orders.rows.length, 0)
})

s.test('research feedback weeks are positive in both modes and fenced by mode, plan, team, and scope version', async () => withFixedResearchWallClock(async () => {
  await app.stop()
  await app.close()
  const dir = join(home(), 'feedback-weeks-fixture')
  mkdirSync(dir, { recursive: true })
  stateFile = join(dir, 'collaboration-state.json')
  pipelinesFile = join(dir, 'collaboration-pipelines.json')
  crewsFile = join(dir, 'collaboration-crews.json')
  config.stateFile = stateFile
  config.pipelinesFile = pipelinesFile
  config.crewsFile = crewsFile
  Date.now = () => RESEARCH_WALL_CLOCK
  app = await boot(config)
  assert.equal((await snapshot()).mode, 'paper')
  const main = await freshResearchPipeline('both-modes')
  const other = await freshResearchPipeline('other-plan')
  const now = Date.now()
  assert.equal(now, RESEARCH_WALL_CLOCK)
  const paperRun = 'feedback-mode-paper-seed'
  const paperStaleRun = 'feedback-mode-paper-stale'
  const brokerRun = 'feedback-mode-broker-seed'
  const paperFreshRun = 'feedback-mode-paper-fresh'
  const otherRun = 'feedback-other-plan-seed'
  const mainList = researchListRequest(main, 'paper')
  const otherList = researchListRequest(other, 'paper')

  const mainEmpty = await expectStatus(mainList, 200)
  assert.deepEqual(mainEmpty, { pipeline: main, mode: 'paper', drafts: [], more: false, feedback: null })
  assert.equal(Object.hasOwn(mainEmpty, 'feedbackWeeks'), false)
  assertResearchListShape(mainEmpty)
  const otherEmpty = await expectStatus(otherList, 200)
  assert.deepEqual(otherEmpty, { pipeline: other, mode: 'paper', drafts: [], more: false, feedback: null })
  assertResearchListShape(otherEmpty)

  await seedRecordedResearch(main, 'paper', [
    { runId: paperRun, at: now, decision: 'no-trade' },
    { runId: paperStaleRun, at: now, decision: 'insufficient-data' },
  ])
  const paperList = await expectStatus(mainList, 200)
  assertResearchListShape(paperList)
  assert.deepEqual(paperList.drafts.map(draft => draft.runId).sort(), [paperRun, paperStaleRun].sort())
  assert.equal(paperList.feedback.total, 2)
  assert.equal(paperList.feedback.noTrade, 1)
  assert.equal(paperList.feedback.insufficientData, 1)
  assert.deepEqual(paperList.feedbackWeeks, expectedResearchWeeks({ weeks: { 7: { noTrade: 1, insufficientData: 1 } } }))
  assert.deepEqual(await expectStatus(otherList, 200), otherEmpty, 'another plan must stay empty')

  await seedRecordedResearch(other, 'paper', [{ runId: otherRun, at: now, decision: 'no-trade' }])
  const otherVisible = await expectStatus(otherList, 200)
  assertResearchListShape(otherVisible)
  assert.equal(otherVisible.feedback.total, 1)
  assert.deepEqual(otherVisible.drafts.map(draft => draft.runId), [otherRun])
  assert.deepEqual(otherVisible.feedbackWeeks, expectedResearchWeeks({ weeks: { 7: { noTrade: 1 } } }))
  assert.deepEqual(await expectStatus(mainList, 200), paperList, 'seeding another plan must not alter this plan')

  const saved = path => JSON.parse(readFileSync(path, 'utf8')).items
  const crew = saved(crewsFile).find(row => row.pipeline === other && row.enabled)
  assert.ok(crew?.id)
  await expectStatus({ action: 'crew-rotate', crew: crew.id }, 200)
  const otherStale = await expectStatus(otherList, 200)
  assert.deepEqual(otherStale, { pipeline: other, mode: 'paper', drafts: [], more: false, feedback: null })
  assert.equal(Object.hasOwn(otherStale, 'feedbackWeeks'), false)
  assertResearchListShape(otherStale)
  await expectStatus(researchReviewRequest(other, otherRun, 'acknowledge'), 409, 'RESEARCH_DRAFT_UNAVAILABLE')
  assert.equal(researchStorage([otherRun]).runs[0].status, 'pending')
  assert.deepEqual(researchStorage([otherRun]).feedback, [{ run_id: otherRun, outcome: 'no-trade', recorded_at: now }])
  assert.deepEqual(await expectStatus(mainList, 200), paperList, 'rotating another team must not alter this plan')

  await switchResearchMode('broker-paper')
  const wrongPaper = await action(researchListRequest(main, 'paper'))
  assert.equal(wrongPaper.status, 409, wrongPaper.text)
  assert.equal(wrongPaper.json?.error?.code, 'RESEARCH_MODE_CHANGED')
  const brokerEmpty = await expectStatus(researchListRequest(main, 'broker-paper'), 200)
  assert.deepEqual(brokerEmpty, { pipeline: main, mode: 'broker-paper', drafts: [], more: false, feedback: null })
  assertResearchListShape(brokerEmpty)
  await seedRecordedResearch(main, 'broker-paper', [{ runId: brokerRun, at: now, decision: 'insufficient-data' }])
  const brokerList = await expectStatus(researchListRequest(main, 'broker-paper'), 200)
  assertResearchListShape(brokerList)
  assert.equal(brokerList.feedback.total, 1)
  assert.equal(brokerList.feedback.noTrade, 0)
  assert.equal(brokerList.feedback.insufficientData, 1)
  assert.deepEqual(brokerList.drafts.map(draft => draft.runId), [brokerRun])
  assert.deepEqual(brokerList.feedbackWeeks, expectedResearchWeeks({ weeks: { 7: { insufficientData: 1 } } }))

  await switchResearchMode('paper')
  const wrongBroker = await action(researchListRequest(main, 'broker-paper'))
  assert.equal(wrongBroker.status, 409, wrongBroker.text)
  assert.equal(wrongBroker.json?.error?.code, 'RESEARCH_MODE_CHANGED')
  const stalePaper = await expectStatus(mainList, 200)
  assert.deepEqual(stalePaper, { pipeline: main, mode: 'paper', drafts: [], more: false, feedback: null })
  assertResearchListShape(stalePaper)
  await seedRecordedResearch(main, 'paper', [{ runId: paperFreshRun, at: now, decision: 'no-trade' }])
  const freshPaper = await expectStatus(mainList, 200)
  assertResearchListShape(freshPaper)
  assert.equal(freshPaper.feedback.total, 1)
  assert.equal(freshPaper.feedback.noTrade, 1)
  assert.equal(freshPaper.feedback.insufficientData, 0)
  assert.deepEqual(freshPaper.drafts.map(draft => draft.runId), [paperFreshRun])
  assert.deepEqual(freshPaper.feedbackWeeks, expectedResearchWeeks({ weeks: { 7: { noTrade: 1 } } }))
}))

s.test('research feedback weeks follow recorded time across Sunday/Monday and survive review and reopen', async () => withFixedResearchWallClock(async () => {
  const sunday = Date.parse('2026-12-13T23:59:59.999+08:00')
  const monday = Date.parse('2026-12-14T00:00:00.000+08:00')
  const deadline = Date.parse('2026-12-14T00:00:10+08:00')
  const planA = await freshResearchPipeline('boundary-a')
  const planB = await freshResearchPipeline('boundary-b')
  const aSunday = 'feedback-boundary-a-sunday'
  const aMonday = 'feedback-boundary-a-monday'
  const bSunday = 'feedback-boundary-b-sunday'
  const bMonday = 'feedback-boundary-b-monday'
  await seedRecordedResearch(planA, 'paper', [
    { runId: aSunday, at: sunday, deadline, decision: 'no-trade' },
    { runId: aMonday, at: monday, deadline, decision: 'insufficient-data' },
  ])
  await seedRecordedResearch(planB, 'paper', [
    { runId: bSunday, at: sunday, deadline, decision: 'insufficient-data' },
    { runId: bMonday, at: monday, deadline, decision: 'no-trade' },
  ])
  const listA = researchListRequest(planA, 'paper')
  const listB = researchListRequest(planB, 'paper')
  const aBefore = await expectStatus(listA, 200)
  const bBefore = await expectStatus(listB, 200)
  assertResearchListShape(aBefore)
  assertResearchListShape(bBefore)
  assert.deepEqual(aBefore.feedbackWeeks, expectedResearchWeeks({
    weeks: { 6: { noTrade: 1 }, 7: { insufficientData: 1 } },
  }))
  assert.deepEqual(bBefore.feedbackWeeks, expectedResearchWeeks({
    weeks: { 6: { insufficientData: 1 }, 7: { noTrade: 1 } },
  }))
  assert.equal(aBefore.feedback.total, 2)
  assert.equal(bBefore.feedback.total, 2)
  assert.equal(aBefore.feedback.noTrade, 1)
  assert.equal(aBefore.feedback.insufficientData, 1)
  assert.deepEqual(aBefore.feedback.noTrade, bBefore.feedback.noTrade)
  assert.deepEqual(aBefore.feedback.insufficientData, bBefore.feedback.insufficientData)
  assert.equal(aBefore.drafts.length, 2)
  assert.equal(bBefore.drafts.length, 2)
  const beforeReviewA = researchStorage([aSunday, aMonday])
  const beforeReviewB = researchStorage([bSunday, bMonday])
  assert.ok(beforeReviewA.runs.every(row => row.status === 'pending' && row.grant_hash === null))
  assert.ok(beforeReviewB.runs.every(row => row.status === 'pending' && row.grant_hash === null))
  assert.equal(beforeReviewA.feedback.length, 2)
  assert.equal(beforeReviewB.feedback.length, 2)

  for (const runId of [aSunday, aMonday]) {
    assert.deepEqual(await expectStatus(researchReviewRequest(planA, runId, 'acknowledge'), 200), {
      runId, status: 'acknowledged',
    })
  }
  for (const runId of [bSunday, bMonday]) {
    assert.deepEqual(await expectStatus(researchReviewRequest(planB, runId, 'dismiss'), 200), {
      runId, status: 'dismissed',
    })
  }
  const aAfter = await expectStatus(listA, 200)
  const bAfter = await expectStatus(listB, 200)
  assert.deepEqual(aAfter.drafts, [])
  assert.deepEqual(bAfter.drafts, [])
  assert.equal(aAfter.more, false)
  assert.equal(bAfter.more, false)
  assert.deepEqual(aAfter.feedback, aBefore.feedback)
  assert.deepEqual(aAfter.feedbackWeeks, aBefore.feedbackWeeks)
  assert.deepEqual(bAfter.feedback, bBefore.feedback)
  assert.deepEqual(bAfter.feedbackWeeks, bBefore.feedbackWeeks)
  const storedA = researchStorage([aSunday, aMonday])
  const storedB = researchStorage([bSunday, bMonday])
  assert.deepEqual(storedA.feedback.map(row => [row.run_id, row.outcome, row.recorded_at]), [
    [aMonday, 'insufficient-data', monday],
    [aSunday, 'no-trade', sunday],
  ])
  assert.deepEqual(storedB.feedback.map(row => [row.run_id, row.outcome, row.recorded_at]), [
    [bMonday, 'no-trade', monday],
    [bSunday, 'insufficient-data', sunday],
  ])
  assert.ok(storedA.runs.every(row => row.status === 'acknowledged' && row.grant_hash === null))
  assert.ok(storedB.runs.every(row => row.status === 'dismissed' && row.grant_hash === null))
  assert.deepEqual(storedA.feedback, beforeReviewA.feedback)
  assert.deepEqual(storedB.feedback, beforeReviewB.feedback)

  await app.stop()
  await app.close()
  app = await boot(config)
  const aReopened = await expectStatus(listA, 200)
  const bReopened = await expectStatus(listB, 200)
  assert.deepEqual(aReopened, aAfter)
  assert.deepEqual(bReopened, bAfter)
  assert.deepEqual(aReopened.feedbackWeeks.weeks[6], expectedResearchWeeks({
    weeks: { 6: { noTrade: 1 }, 7: { insufficientData: 1 } },
  }).weeks[6])
  assert.deepEqual(bReopened.feedbackWeeks.weeks[6], expectedResearchWeeks({
    weeks: { 6: { insufficientData: 1 }, 7: { noTrade: 1 } },
  }).weeks[6])
  assert.equal(aReopened.feedback.total, bReopened.feedback.total)
  assert.equal(aReopened.feedbackWeeks.weeks[6].noTrade, bReopened.feedbackWeeks.weeks[6].insufficientData)
  assert.equal(aReopened.feedbackWeeks.weeks[7].insufficientData, bReopened.feedbackWeeks.weeks[7].noTrade)
}))

s.test('research feedback top-100 selection is independent of the 50-draft page', async () => withFixedResearchWallClock(async () => {
  const plan = await freshResearchPipeline('caps-across-modes')
  const base = Date.parse('2026-12-15T04:00:00Z')
  const deadline = base + 180000
  const winnerAt = base + 179999
  const run101 = index => `feedback-cap101-${String(index).padStart(3, '0')}`
  const run100 = index => `feedback-cap100-${String(index).padStart(3, '0')}`
  const run51 = index => `feedback-page51-${String(index).padStart(2, '0')}`
  const run50 = index => `feedback-page50-${String(index).padStart(2, '0')}`
  try {
    await seedFailedResearch(plan, 'paper', base, deadline,
      Array.from({ length: 100 }, (_, index) => run101(index + 1)),
      { runId: run101(0), at: winnerAt, decision: 'no-trade' })
    const list101 = await expectStatus(researchListRequest(plan, 'paper'), 200)
    assertResearchListShape(list101)
    assert.deepEqual(list101.drafts.map(draft => draft.runId), [run101(0)])
    assert.equal(list101.more, false)
    assert.equal(list101.feedback.total, 100)
    assert.equal(list101.feedback.more, true)
    assert.equal(list101.feedback.failed, 100)
    assert.equal(list101.feedback.noTrade, 0)
    assert.deepEqual(list101.feedbackWeeks, expectedResearchWeeks({ weeks: { 7: { failed: 100 } } }))
    const ids101 = Array.from({ length: 101 }, (_, index) => run101(index))
    const stored101 = researchStorage(ids101)
    assert.equal(stored101.runs.length, 101)
    assert.equal(stored101.feedback.length, 101)
    assert.equal(stored101.feedback.find(row => row.run_id === run101(0)).outcome, 'no-trade')
    assert.equal(stored101.feedback.find(row => row.run_id === run101(0)).recorded_at, winnerAt)
    assert.ok(stored101.feedback.filter(row => row.run_id !== run101(0)).every(row => (
      row.outcome === 'failed' && row.recorded_at === base + 1
    )))

    await switchResearchMode('broker-paper')
    await seedFailedResearch(plan, 'broker-paper', base, deadline,
      Array.from({ length: 99 }, (_, index) => run100(index + 1)),
      { runId: run100(0), at: winnerAt, decision: 'no-trade' })
    const list100 = await expectStatus(researchListRequest(plan, 'broker-paper'), 200)
    assertResearchListShape(list100)
    assert.deepEqual(list100.drafts.map(draft => draft.runId), [run100(0)])
    assert.equal(list100.more, false)
    assert.equal(list100.feedback.total, 100)
    assert.equal(list100.feedback.more, false)
    assert.equal(list100.feedback.failed, 99)
    assert.equal(list100.feedback.noTrade, 1)
    assert.deepEqual(list100.feedbackWeeks, expectedResearchWeeks({ weeks: { 7: { failed: 99, noTrade: 1 } } }))
    assert.deepEqual(researchStorage(ids101), stored101, 'another mode must not alter the first mode history')

    await switchResearchMode('paper')
    const stalePaper = await expectStatus(researchListRequest(plan, 'paper'), 200)
    assert.deepEqual(stalePaper, { pipeline: plan, mode: 'paper', drafts: [], more: false, feedback: null })
    assertResearchListShape(stalePaper)
    await seedRecordedResearch(plan, 'paper', Array.from({ length: 51 }, (_, index) => ({
      runId: run51(index), at: base, deadline,
    })))
    const list51 = await expectStatus(researchListRequest(plan, 'paper'), 200)
    assertResearchListShape(list51)
    assert.equal(list51.drafts.length, 50)
    assert.deepEqual(list51.drafts.map(draft => draft.runId),
      Array.from({ length: 50 }, (_, index) => run51(index)))
    assert.equal(list51.more, true)
    assert.equal(list51.feedback.total, 51)
    assert.equal(list51.feedback.more, false)
    assert.equal(list51.feedback.noTrade, 51)
    assert.deepEqual(list51.feedbackWeeks, expectedResearchWeeks({ weeks: { 7: { noTrade: 51 } } }))

    await switchResearchMode('broker-paper')
    await seedRecordedResearch(plan, 'broker-paper', Array.from({ length: 50 }, (_, index) => ({
      runId: run50(index), at: base, deadline,
    })))
    const list50 = await expectStatus(researchListRequest(plan, 'broker-paper'), 200)
    assertResearchListShape(list50)
    assert.equal(list50.drafts.length, 50)
    assert.equal(list50.drafts[0].runId, run50(0))
    assert.equal(list50.drafts[49].runId, run50(49))
    assert.equal(list50.more, false)
    assert.equal(list50.feedback.total, 50)
    assert.equal(list50.feedback.more, false)
    assert.equal(list50.feedback.noTrade, 50)
    assert.deepEqual(list50.feedbackWeeks, expectedResearchWeeks({ weeks: { 7: { noTrade: 50 } } }))
  } finally {
    if ((await snapshot()).mode !== 'paper') await switchResearchMode('paper')
  }
}))

s.test('research feedback expiry is unknown, not timeout, until recovery and feedback stays off other surfaces', async () => withFixedResearchWallClock(async () => {
  const plan = await freshResearchPipeline('timeout-and-surfaces')
  const runId = 'feedback-timeout-authorized'
  const deadline = Date.parse('2026-12-13T12:00:00+08:00')
  const readAt = Date.parse('2026-12-18T12:00:00+08:00')
  await withResearchHarness(plan, 'paper', deadline - 120000, async ({ drafts, scope, setTime }) => {
    const grant = drafts.authorize(scope, runId, deadline)
    const toolKeysBefore = [...app.tools.keys()].sort()
    const toolSurfaceBefore = toolSurface(app)
    const snapshotBefore = await snapshot()
    assertNoResearchLeak(snapshotBefore, [runId, RESEARCH_FEEDBACK_MARKER])
    const storedBefore = researchStorage([runId])
    assert.equal(storedBefore.runs[0].status, 'authorized')
    assert.equal(storedBefore.feedback.length, 0)

    const before = await expectStatus(researchListRequest(plan, 'paper'), 200)
    assertResearchListShape(before)
    assert.deepEqual(before.drafts, [])
    assert.equal(before.feedback.total, 1)
    assert.equal(before.feedback.unknown, 1)
    assert.equal(before.feedback.awaiting, 0)
    assert.equal(before.feedback.timeout, 0)
    assert.equal(before.feedback.more, false)
    assert.deepEqual(before.feedbackWeeks, expectedResearchWeeks())

    const missingMarker = await action(researchListRequest(plan, 'paper'), { origin: undefined })
    assert.equal(missingMarker.status, 403, missingMarker.text)
    assert.equal(missingMarker.json?.error?.code, 'BROWSER_OPERATOR_REQUIRED')
    assertNoResearchLeak(missingMarker.text, [runId, RESEARCH_FEEDBACK_MARKER, 'feedbackWeeks'])
    gate.browser = false
    let missingBrowser
    try { missingBrowser = await action(researchListRequest(plan, 'paper')) } finally { gate.browser = true }
    assert.equal(missingBrowser.status, 403, missingBrowser.text)
    assert.equal(missingBrowser.json?.error?.code, 'BROWSER_OPERATOR_REQUIRED')
    assertNoResearchLeak(missingBrowser.text, [runId, RESEARCH_FEEDBACK_MARKER, 'feedbackWeeks'])
    const wrongMode = await action({ ...researchListRequest(plan, 'paper'), mode: 'broker-paper' })
    assert.equal(wrongMode.status, 409, wrongMode.text)
    assert.equal(wrongMode.json?.error?.code, 'RESEARCH_MODE_CHANGED')
    assertNoResearchLeak(wrongMode.text, [runId, RESEARCH_FEEDBACK_MARKER, 'feedbackWeeks'])
    assert.deepEqual(await expectStatus(researchListRequest(plan, 'paper'), 200), before)
    assert.deepEqual(researchStorage([runId]), storedBefore, 'reads and rejected requests must not mutate stored rows')

    setTime(readAt)
    drafts.abandon(scope, runId, grant, 'RESEARCH_DEADLINE')
    const after = await expectStatus(researchListRequest(plan, 'paper'), 200)
    assertResearchListShape(after)
    assert.deepEqual(after.drafts, [])
    assert.equal(after.feedback.total, 1)
    assert.equal(after.feedback.timeout, 1)
    assert.equal(after.feedback.unknown, 0)
    assert.equal(after.feedback.awaiting, 0)
    assert.equal(after.feedback.failed, 0)
    assert.deepEqual(after.feedbackWeeks, expectedResearchWeeks({ weeks: { 7: { timeout: 1 } } }))
    const storedAfter = researchStorage([runId])
    assert.deepEqual(storedAfter.feedback, [{ run_id: runId, outcome: 'timeout', recorded_at: readAt }])

    assert.deepEqual([...app.tools.keys()].sort(), toolKeysBefore)
    assert.equal(toolSurface(app), toolSurfaceBefore)
    assert.ok(toolKeysBefore.every(name => !/feedback|research.?draft/iu.test(name)))
    assertNoResearchLeak(toolSurfaceBefore, [runId, RESEARCH_FEEDBACK_MARKER])
    const snapshotAfter = await snapshot()
    assertNoResearchLeak(snapshotAfter, [runId, RESEARCH_FEEDBACK_MARKER])
    assert.deepEqual(snapshotAfter.orders.rows, snapshotBefore.orders.rows)
    assert.equal(snapshotAfter.orders.rows.length, 0)
    for (const [name, args] of [
      ['lb_observe', { view: 'teams', format: 'json' }],
      ['lb_observe', {}],
      ['lb_status', {}],
    ]) {
      const definition = app.tools.get(name)
      assert.ok(definition)
      const output = await definition.execute(args, { signal: AbortSignal.timeout(5000) })
      assertNoResearchLeak(typeof output === 'string' ? output : JSON.stringify(output),
        [runId, RESEARCH_FEEDBACK_MARKER])
    }
    assert.equal(app.tools.has('lb_execute_ticket'), false)
    assert.deepEqual(fake.state.submitted, [])
    assert.deepEqual(fake.state.cancelled, [])
    assert.deepEqual(researchStorage([runId]), storedAfter, 'listing and read tools must not mutate stored rows')
  })
}))

s.test('research feedback weeks classify history, legacy, explicit, and future rows without rewriting them', async () => withFixedResearchWallClock(async () => {
  const plan = await freshResearchPipeline('history-legacy')
  const firstStart = Date.parse('2026-10-26T00:00:00+08:00')
  const explicitAt = Date.parse('2026-12-16T10:00:00+08:00')
  const futureAt = RESEARCH_WALL_CLOCK + 3600000
  const early = 'feedback-weeks-early'
  const edge = 'feedback-weeks-edge'
  const explicit = 'feedback-weeks-explicit'
  const future = 'feedback-weeks-future'
  const legacy = 'feedback-weeks-legacy'
  const runIds = [early, edge, explicit, future, legacy]
  await seedRecordedResearch(plan, 'paper', [
    { runId: early, at: firstStart - 1, deadline: firstStart + 10000, decision: 'no-trade' },
    { runId: edge, at: firstStart, deadline: firstStart + 10000, decision: 'insufficient-data' },
    { runId: explicit, at: explicitAt, decision: undefined },
    { runId: future, at: futureAt, decision: 'no-trade' },
  ])
  await seedRecordedResearch(plan, 'paper', [{ runId: legacy, at: RESEARCH_WALL_CLOCK, decision: 'no-trade' }])
  const fixtureDb = new DatabaseSync(`${stateFile}.knowledge.sqlite`)
  try {
    assert.equal(fixtureDb.prepare('DELETE FROM research_feedback WHERE run_id = ?').run(legacy).changes, 1)
  } finally { fixtureDb.close() }
  const storedBefore = researchStorage(runIds)
  assert.equal(storedBefore.feedback.length, 4)
  assert.deepEqual(Object.fromEntries(storedBefore.feedback.map(row => [row.run_id, row.recorded_at])), {
    [early]: firstStart - 1, [edge]: firstStart, [explicit]: explicitAt, [future]: futureAt,
  })
  assert.equal(storedBefore.runs.find(row => row.run_id === legacy).status, 'pending')

  const first = await expectStatus(researchListRequest(plan, 'paper'), 200)
  assertResearchListShape(first)
  assert.deepEqual(first.drafts.map(row => row.runId), [early, edge, explicit, legacy, future])
  for (const draft of first.drafts) assert.deepEqual(draft, { runId: draft.runId, ...researchFeedbackDraft })
  assert.equal(first.more, false)
  assert.deepEqual(first.feedback, {
    total: 5, more: false, noTrade: 2, insufficientData: 1, unclassified: 2,
    failed: 0, stopped: 0, timeout: 0, awaiting: 0, unknown: 0,
  })
  assert.deepEqual(first.feedbackWeeks, expectedResearchWeeks({
    weeks: { 0: { insufficientData: 1 }, 7: { unclassified: 1 } },
    prior: { noTrade: 1 },
    undated: { noTrade: 1, unclassified: 1 },
  }))
  assert.deepEqual(researchStorage(runIds), storedBefore, 'listing history must not rewrite draft or feedback rows')
  assertNoResearchLeak(await snapshot(), [RESEARCH_FEEDBACK_MARKER, ...runIds])
  assertNoResearchLeak(JSON.stringify(await app.tools.get('lb_observe').execute(
    { view: 'teams', format: 'json' }, { signal: AbortSignal.timeout(5000) })),
  [RESEARCH_FEEDBACK_MARKER, ...runIds])

  const reviews = [
    [early, 'acknowledge'], [edge, 'dismiss'], [explicit, 'acknowledge'],
    [legacy, 'acknowledge'], [future, 'dismiss'],
  ]
  for (const [runId, review] of reviews) {
    const status = review === 'dismiss' ? 'dismissed' : 'acknowledged'
    assert.deepEqual(await expectStatus(researchReviewRequest(plan, runId, review), 200), { runId, status })
  }
  const afterReview = researchStorage(runIds)
  assert.deepEqual(afterReview.feedback, storedBefore.feedback)
  assert.deepEqual(afterReview.runs.map(({ status, ...rest }) => rest),
    storedBefore.runs.map(({ status, ...rest }) => rest))
  for (const row of storedBefore.runs) {
    const [, review] = reviews.find(([runId]) => runId === row.run_id)
    assert.equal(afterReview.runs.find(candidate => candidate.run_id === row.run_id).status,
      review === 'dismiss' ? 'dismissed' : 'acknowledged')
  }

  const after = await expectStatus(researchListRequest(plan, 'paper'), 200)
  assertResearchListShape(after)
  assert.deepEqual(after.drafts, [])
  assert.equal(after.more, false)
  assert.deepEqual(after.feedback, first.feedback)
  assert.deepEqual(after.feedbackWeeks, first.feedbackWeeks)
  assert.deepEqual(researchStorage(runIds), afterReview, 'review and re-read must not move recorded rows between weeks')
}))

try { await s.run() } finally {
  Date.now = realDateNow
  await app.stop()
  await app.close()
  fake.restore()
  cleanup()
}

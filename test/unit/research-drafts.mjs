import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createKnowledgeStore } from '../../lib/team/knowledge-store.js'
import { createKnowledgeReferences } from '../../lib/team/knowledge-references.js'
import { createResearchDrafts, researchDraftBinding } from '../../lib/team/research-drafts.js'

const pipeline = 'PL000005'
const peer = 'PL000006'
const dto = { symbol: '2801.HK', thesis: 'Fixture: no order authority.', confidence: 0.6 }
const card = { title: 'Fixture', source: 'Example only', effect: 'deny', conditions: [{ key: 'fixture', equals: true, maxAgeMs: 100 }] }
const row = (db, id) => db.prepare('SELECT status, symbol, grant_hash AS grantHash FROM research_draft_runs WHERE run_id = ?').get(id)

function fixture(run) {
  const dir = mkdtempSync(join(tmpdir(), 'lb-fenced-research-'))
  const a = new DatabaseSync(join(dir, 'knowledge.sqlite'))
  const b = new DatabaseSync(join(dir, 'knowledge.sqlite'))
  try {
    createKnowledgeStore(a)
    createKnowledgeReferences(a)
    const store = createKnowledgeStore(b)
    const refs = createKnowledgeReferences(b)
    let time = 1000
    let symbols = ['2801.HK', '2840.HK']
    let scopeVersion = 'eligible-simulator-fixture-v1'
    const options = { resolve: (id, mode) => [pipeline, peer].includes(id) && {
      team: mode === 'paper' ? 'CR000005' : 'CR000006', scopeVersion, symbols,
    }, now: () => time }
    run({ a, b, store, refs, options, setTime: at => { time = at },
      setScope: (version, next) => { scopeVersion = version; symbols = next }, drafts: createResearchDrafts(a, options) })
  } finally { b.close(); a.close(); rmSync(dir, { recursive: true, force: true }) }
}

test('does not create a standalone authority without the knowledge and source schemas', () => {
  const db = new DatabaseSync(':memory:')
  try {
    assert.throws(() => createResearchDrafts(db, { resolve: () => null }), /no such table/)
    assert.deepEqual(db.prepare('SELECT name FROM sqlite_schema').all(), [])
  } finally { db.close() }
})

test('two modes use exact one-shot grants and only acknowledge or dismiss', () => fixture(({ drafts, b, options }) => {
  const local = drafts.capture(pipeline, 'paper')
  const broker = drafts.capture(pipeline, 'broker-paper')
  assert.equal(Object.isFrozen(local), true)
  assert.throws(() => drafts.capture(pipeline, 'live'), { code: 'RESEARCH_SCOPE_INVALID' })
  const grant = drafts.authorize(local, 'local', 2000)
  const brokerGrant = drafts.authorize(broker, 'broker', 2000)
  assert.notEqual(row(b, 'local').grantHash, grant)
  assert.throws(() => drafts.authorize(local, 'local', 2000), { code: 'RESEARCH_RUN_EXISTS' })
  assert.throws(() => drafts.record(broker, 'local', grant, dto), { code: 'RESEARCH_GRANT_UNAVAILABLE' })
  assert.throws(() => drafts.record(local, 'local', brokerGrant, dto), { code: 'RESEARCH_GRANT_UNAVAILABLE' })
  assert.throws(() => drafts.record(local, 'local', grant, { ...dto, side: 'Buy' }), { code: 'RESEARCH_DRAFT_INVALID' })
  assert.throws(() => drafts.record(local, 'local', grant, { ...dto, symbol: '939.HK' }), { code: 'RESEARCH_SYMBOL_UNAVAILABLE' })
  assert.throws(() => drafts.review(local, 'local', 'acknowledge'), { code: 'RESEARCH_DRAFT_UNAVAILABLE' })
  assert.deepEqual(drafts.record(local, 'local', grant, dto), { runId: 'local', status: 'pending' })
  assert.equal(row(b, 'local').grantHash, null)
  assert.throws(() => drafts.record(local, 'local', grant, dto), { code: 'RESEARCH_GRANT_UNAVAILABLE' })
  const reopened = createResearchDrafts(b, options)
  assert.throws(() => reopened.record(broker, 'broker', brokerGrant, dto), { code: 'RESEARCH_GRANT_UNAVAILABLE' })
  assert.throws(() => reopened.review(local, 'local', 'execute'), { code: 'RESEARCH_REVIEW_INVALID' })
  assert.throws(() => reopened.review(broker, 'local', 'acknowledge'), { code: 'RESEARCH_DRAFT_UNAVAILABLE' })
  assert.deepEqual(reopened.review(local, 'local', 'acknowledge'), { runId: 'local', status: 'acknowledged' })
  assert.throws(() => drafts.review(local, 'local', 'dismiss'), { code: 'RESEARCH_DRAFT_UNAVAILABLE' })
  assert.deepEqual(drafts.record(broker, 'broker', brokerGrant, dto), { runId: 'broker', status: 'pending' })
  assert.deepEqual(reopened.review(broker, 'broker', 'dismiss'), { runId: 'broker', status: 'dismissed' })
}))

test('legacy save reservation and linked knowledge mutations revoke without affecting peers', () => fixture(({ drafts, store, refs, b }) => {
  const local = drafts.capture(pipeline, 'paper')
  const broker = drafts.capture(pipeline, 'broker-paper')
  const other = drafts.capture(peer, 'paper')
  const queued = drafts.authorize(local, 'queued', 2000)
  const saved = drafts.authorize(broker, 'saved', 2000)
  const untouched = drafts.authorize(other, 'untouched', 2000)
  drafts.record(broker, 'saved', saved, dto)
  const { id } = store.addShared(card)
  assert.equal(refs.pin(pipeline, id, 1), true)
  assert.equal(refs.remove(pipeline, id, 1), true)
  assert.throws(() => drafts.record(local, 'queued', queued, dto), { code: 'RESEARCH_SCOPE_CHANGED' })
  assert.throws(() => drafts.review(broker, 'saved', 'acknowledge'), { code: 'RESEARCH_SCOPE_CHANGED' })
  const next = drafts.capture(pipeline, 'paper')
  assert.throws(() => drafts.record(next, 'queued', queued, dto), { code: 'RESEARCH_GRANT_UNAVAILABLE' })
  const nextGrant = drafts.authorize(next, 'next', 2000)
  assert.equal(refs.withSourceChange(pipeline, () => {
    assert.throws(() => drafts.record(next, 'next', nextGrant, dto), { code: 'RESEARCH_SOURCE_UNAVAILABLE' })
    assert.throws(() => drafts.capture(pipeline, 'broker-paper'), { code: 'RESEARCH_SOURCE_UNAVAILABLE' })
    return false
  }), false)
  assert.throws(() => drafts.capture(pipeline, 'paper'), { code: 'RESEARCH_SOURCE_UNAVAILABLE' })
  assert.equal(row(b, 'queued').status, 'authorized')
  assert.equal(row(b, 'saved').status, 'pending')
  assert.deepEqual(drafts.record(other, 'untouched', untouched, dto), { runId: 'untouched', status: 'pending' })
}))

test('committed mode revisions fence both venues and an interrupted switch remains fail-closed', () => fixture(({ drafts, refs, b, options }) => {
  const local = drafts.capture(pipeline, 'paper')
  const broker = drafts.capture(peer, 'broker-paper')
  const inFlight = drafts.authorize(local, 'localModeFlight', 2000)
  const brokerGrant = drafts.authorize(broker, 'brokerModeDraft', 2000)
  drafts.record(broker, 'brokerModeDraft', brokerGrant, dto)
  assert.equal(refs.withModeChange(() => {
    assert.equal(refs.scopeSnapshot(pipeline).modePending, true)
    assert.throws(() => drafts.record(local, 'localModeFlight', inFlight, dto), { code: 'RESEARCH_SOURCE_UNAVAILABLE' })
    assert.throws(() => drafts.review(broker, 'brokerModeDraft', 'acknowledge'), { code: 'RESEARCH_SOURCE_UNAVAILABLE' })
    return true
  }), true)
  assert.equal(refs.withModeChange(() => true), true) // Same config and mode after the round trip.
  const reopened = createResearchDrafts(b, options)
  const current = reopened.capture(peer, 'broker-paper')
  assert.equal(current.modeRevision, 2)
  assert.throws(() => drafts.record(local, 'localModeFlight', inFlight, dto), { code: 'RESEARCH_SCOPE_CHANGED' })
  assert.throws(() => reopened.review(broker, 'brokerModeDraft', 'acknowledge'), { code: 'RESEARCH_SCOPE_CHANGED' })
  assert.throws(() => reopened.review(current, 'brokerModeDraft', 'acknowledge'), { code: 'RESEARCH_DRAFT_UNAVAILABLE' })
  assert.equal(refs.withModeChange(() => false), false)
  assert.equal(refs.withModeChange(() => true), true) // Allow an operator switch, but no automatic recovery of research.
  assert.equal(refs.scopeSnapshot(peer).modeRevision, 3)
  assert.equal(refs.scopeSnapshot(peer).modePending, true)
  assert.throws(() => reopened.capture(peer, 'broker-paper'), { code: 'RESEARCH_SOURCE_UNAVAILABLE' })
  assert.equal(row(b, 'brokerModeDraft').status, 'pending')
}))

test('projects only current applicable rules and rejects stale or oversized worker inputs', () => fixture(({ a, store, refs, options, setTime }) => {
  const current = { id: pipeline, enabled: true, crewRequired: true, symbols: [dto.symbol] }
  const crew = { id: 'CR000005', enabled: true, pipeline }
  const local = createKnowledgeReferences(a)
  const rule = store.addShared({ ...card, expiresAt: Date.now() + 60_000 })
  assert.equal(refs.pin(pipeline, rule.id, rule.version), true)
  const expiresAt = local.resolveLatest(pipeline)[0].card.expiresAt
  let transform = rows => rows
  const scoped = createResearchDrafts(a, { ...options, resolve: (id, mode, at) =>
    researchDraftBinding(current, crew, transform(local.resolveLatest(id)), at) })
  const before = scoped.capture(pipeline, 'paper')
  const input = scoped.workerContext(before)
  assert.equal(input.rules[0].version, 1)
  assert.equal(input.rules[0].symbol, null)
  assert.equal(Object.isFrozen(input.symbols), true)
  assert.equal(Object.isFrozen(input.rules[0].conditions), true)
  assert.equal(JSON.stringify(input).includes(card.source), false)
  setTime(expiresAt)
  assert.throws(() => scoped.workerContext(before), { code: 'RESEARCH_SCOPE_CHANGED' })
  const expired = scoped.capture(pipeline, 'paper')
  assert.deepEqual(scoped.workerContext(expired).rules, [])
  assert.equal(store.withdraw('shared', rule.id, rule.version), true)
  assert.throws(() => scoped.workerContext(expired), { code: 'RESEARCH_SCOPE_CHANGED' })
  assert.deepEqual(scoped.workerContext(scoped.capture(pipeline, 'paper')).rules, [])
  transform = () => Array.from({ length: 33 }, (_, i) => ({
    id: `K-00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, version: 1, state: 'published',
    card: { ...card, symbol: null, expiresAt: null },
  }))
  assert.throws(() => scoped.workerContext(scoped.capture(pipeline, 'paper')), { code: 'RESEARCH_CONTEXT_INVALID' })
}))

for (const mode of ['paper','broker-paper']) test(`${mode}: observing knowledge expiry burns reception even if the clock rolls back`, () => fixture(({a,b,options,setTime})=>{
  let mono = 0
  const plan = { id:pipeline,enabled:true,crewRequired:true,symbols:[dto.symbol] }
  const crew = { id:'CR000005',enabled:true,pipeline }
  const rules = [null,1800,1500,900].map((expiresAt,i)=>({ id:`K-00000000-0000-0000-0000-00000000000${i}`,
    state:'published',version:1,card:{...card,symbol:null,expiresAt} }))
  const drafts = createResearchDrafts(a,{ ...options,monotonicNow:()=>mono,
    resolve:(_id,_mode,at)=>researchDraftBinding(plan,crew,rules,at) })
  const snapshot = drafts.capture(pipeline,mode)
  const grant = drafts.authorize(snapshot,'expired',2000)
  assert.equal(b.prepare('SELECT expires_at AS deadline FROM research_draft_runs WHERE run_id=?').get('expired').deadline,1500)
  assert.equal(drafts.workerContext(snapshot).rules.length,3)
  setTime(1500)
  assert.throws(()=>drafts.workerContext(snapshot),{code:'RESEARCH_SCOPE_CHANGED'})
  setTime(1499)
  assert.throws(()=>drafts.record(snapshot,'expired',grant,dto),{code:'RESEARCH_GRANT_UNAVAILABLE'})
  assert.equal(row(b,'expired').symbol,null)
  setTime(1000)
  const delayed = drafts.authorize(snapshot,'delayed',2000)
  const timely = drafts.authorize(snapshot,'timely',2000)
  mono = 499
  assert.equal(drafts.record(snapshot,'timely',timely,dto).status,'pending')
  mono = 500
  assert.throws(()=>drafts.record(snapshot,'delayed',delayed,dto),{code:'RESEARCH_GRANT_UNAVAILABLE'})
  assert.equal(row(b,'delayed').symbol,null)
}))

test('uses a serialized write snapshot, rolls back a failed write and denies expiry or config drift', () => fixture(({ drafts, b, setScope, setTime }) => {
  const local = drafts.capture(pipeline, 'paper')
  const grant = drafts.authorize(local, 'rollback', 2000)
  b.exec(`CREATE TRIGGER fixture_abort AFTER UPDATE ON research_draft_runs
    BEGIN SELECT RAISE(ABORT, 'fixture draft rollback'); END`)
  assert.throws(() => drafts.record(local, 'rollback', grant, dto), /fixture draft rollback/)
  assert.equal(row(b, 'rollback').status, 'authorized')
  b.exec('DROP TRIGGER fixture_abort')
  b.exec('BEGIN IMMEDIATE')
  try {
    assert.throws(() => drafts.record(local, 'rollback', grant, dto), /database is locked/)
    assert.equal(row(b, 'rollback').status, 'authorized')
  } finally { b.exec('ROLLBACK') }
  setScope('eligible-simulator-fixture-v1', ['2801.HK'])
  assert.throws(() => drafts.record(local, 'rollback', grant, dto), { code: 'RESEARCH_SCOPE_CHANGED' })
  assert.throws(() => drafts.record(drafts.capture(pipeline, 'paper'), 'rollback', grant, dto), { code: 'RESEARCH_GRANT_UNAVAILABLE' })
  setScope('eligible-simulator-fixture-v2', ['2801.HK', '2840.HK'])
  assert.throws(() => drafts.record(local, 'rollback', grant, dto), { code: 'RESEARCH_SCOPE_CHANGED' })
  const next = drafts.capture(pipeline, 'paper')
  const expiring = drafts.authorize(next, 'expiring', 2000)
  setTime(2000)
  assert.throws(() => drafts.record(next, 'expiring', expiring, dto), { code: 'RESEARCH_GRANT_UNAVAILABLE' })
  assert.throws(() => drafts.authorize(next, 'expiringAgain', { valueOf: () => assert.fail('coerces expiry') }), { code: 'RESEARCH_EXPIRY_INVALID' })
  assert.equal(row(b, 'expiring').symbol, null)
}))

import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKnowledgeStore } from '../../lib/team/knowledge-store.js'
import { createKnowledgeReferences } from '../../lib/team/knowledge-references.js'
import { createResearchDrafts } from '../../lib/team/research-drafts.js'

const id = 'PL000005'
const dto = { symbol: '700.HK', thesis: 'no-trade PRIVATE', confidence: 0.2 }
const empty = { total: 0, more: false, noTrade: 0, insufficientData: 0, unclassified: 0, failed: 0,
  stopped: 0, timeout: 0, awaiting: 0, unknown: 0 }
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'lb-feedback-'))
  let db, drafts, time = 1000, version = 'v1'
  t.after(() => { db?.close(); rmSync(root, { recursive: true, force: true }) })
  function open() {
    db?.close()
    db = new DatabaseSync(join(root, 'test.sqlite'))
    createKnowledgeStore(db)
    createKnowledgeReferences(db)
    drafts = createResearchDrafts(db, { now: () => time, resolve: () => ({ team: 'CR000005', symbols: ['700.HK'], scopeVersion: version }) })
  }
  open()
  const scope = drafts.capture(id, 'paper')
  return { get drafts() { return drafts }, get db() { return db }, scope, open,
    grant: (run, at = 2000) => drafts.authorize(scope, run, at),
    read: () => drafts.list(id, 'paper').feedback,
    tick: n => { time = n }, change: () => { version = 'v2' } }
}

test('terminal feedback survives review and reopen; a missing decision is never inferred from draft text', t => {
  const f = fixture(t)
  for (const [i, decision] of ['no-trade', 'insufficient-data', undefined].entries()) {
    const run = 'r' + i, grant = f.grant(run)
    f.drafts.record(f.scope, run, grant, dto, decision)
    f.drafts.review(f.scope, run, i === 0 ? 'dismiss' : 'acknowledge')
    assert.throws(() => f.drafts.abandon(f.scope, run, grant, 'RESEARCH_STOPPED'), /GRANT_UNAVAILABLE/)
  }
  f.open()
  assert.deepEqual(f.drafts.list(id, 'paper').drafts, [])
  assert.deepEqual(f.read(), { ...empty, total: 3, noTrade: 1, insufficientData: 1, unclassified: 1 })
  assert.equal(f.drafts.list(id, 'broker-paper').feedback, null)
  assert.equal(f.drafts.list('PL000004', 'paper').feedback, null)
  f.change()
  assert.equal(f.read(), null)
})

test('expired missing results remain unknown, failures tombstone the grant, revocation prevents stale recording', t => {
  const f = fixture(t)
  const waiting = f.grant('waiting')
  for (const code of ['RESEARCH_DEADLINE', 'RESEARCH_STOPPED', 'PRIVATE_ERROR']) {
    const grant = f.grant(code)
    assert.throws(() => f.drafts.abandon(f.scope, code, waiting, code), /GRANT_UNAVAILABLE/)
    f.drafts.abandon(f.scope, code, grant, code)
    assert.throws(() => f.drafts.record(f.scope, code, grant, dto, 'no-trade'), /GRANT_UNAVAILABLE/)
    assert.throws(() => f.drafts.abandon(f.scope, code, grant, code), /GRANT_UNAVAILABLE/)
    assert.throws(() => f.grant(code), /RUN_EXISTS/)
  }
  const base = { ...empty, total: 4, stopped: 1, timeout: 1, failed: 1 }
  assert.deepEqual(f.read(), { ...base, awaiting: 1 })
  f.tick(2000)
  f.open()
  assert.deepEqual(f.read(), { ...base, unknown: 1 })
  assert.throws(() => f.drafts.record(f.scope, 'waiting', waiting, dto), /GRANT_UNAVAILABLE/)
  const late = f.grant('late', 3000)
  f.change()
  assert.throws(() => f.drafts.abandon(f.scope, 'late', late, 'private'), /SCOPE_CHANGED/)
  assert.equal(f.read(), null)
})

test('invalid decisions and failed persistence roll back both the draft and the burn', t => {
  const f = fixture(t), grant = f.grant('atomic')
  assert.throws(() => f.drafts.record(f.scope, 'atomic', grant, dto, 'buy'), /DECISION_INVALID/)
  f.db.exec(`CREATE TRIGGER no_log BEFORE INSERT ON research_feedback BEGIN SELECT RAISE(ABORT, 'fixture refusal'); END;`)
  assert.throws(() => f.drafts.record(f.scope, 'atomic', grant, dto, 'no-trade'), /fixture refusal/)
  assert.throws(() => f.drafts.abandon(f.scope, 'atomic', grant, 'private'), /fixture refusal/)
  assert.deepEqual(f.drafts.list(id, 'paper').drafts, [])
  assert.deepEqual(f.read(), { ...empty, total: 1, awaiting: 1 })
  f.db.exec('DROP TRIGGER no_log')
  f.drafts.record(f.scope, 'atomic', grant, dto, 'no-trade')
  assert.deepEqual(f.read(), { ...empty, total: 1, noTrade: 1 })
})

test('pre-upgrade drafts stay unclassified and a 101st row truncates only the summary', t => {
  const f = fixture(t)
  f.drafts.record(f.scope, 'old', f.grant('old'), dto, 'no-trade')
  f.db.exec('DROP TABLE research_feedback')
  f.open()
  assert.deepEqual(f.read(), { ...empty, total: 1, unclassified: 1 })
  for (let i = 1; i <= 100; i++) f.drafts.abandon(f.scope, 'run' + i, f.grant('run' + i, 2000 + i), 'error')
  assert.deepEqual(f.read(), { ...empty, total: 100, more: true, failed: 100 })
  assert.equal(f.drafts.list(id, 'paper').drafts[0].runId, 'old')
})

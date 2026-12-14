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
  let db, drafts, time = 1000, elapsed = 0, version = 'v1'
  const options = { now: () => time, monotonicNow: () => elapsed,
    resolve: () => ({ team: 'CR000005', symbols: ['700.HK'], scopeVersion: version }) }
  t.after(() => { db?.close(); rmSync(root, { recursive: true, force: true }) })
  function open() {
    db?.close()
    db = new DatabaseSync(join(root, 'test.sqlite'))
    createKnowledgeStore(db)
    createKnowledgeReferences(db)
    drafts = createResearchDrafts(db, options)
  }
  open()
  const scope = drafts.capture(id, 'paper')
  return { get drafts() { return drafts }, get db() { return db }, scope, open, options, elapse: n => { elapsed = n },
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

test('another authority cannot assume a response is pending or affect the actual recipient in either simulator', t => {
  const f = fixture(t), peer = createResearchDrafts(f.db, f.options)
  for (const mode of ['paper','broker-paper']) {
    const scope = f.drafts.capture(id,mode), grant = f.drafts.authorize(scope,mode,2000)
    const read = d => d.list(id,mode).feedback
    const before = f.db.prepare('SELECT total_changes() AS n').get().n
    assert.deepEqual(read(peer), { ...empty, total:1, unknown:1 })
    assert.throws(() => peer.record(scope,mode,grant,dto), /GRANT_UNAVAILABLE/)
    assert.deepEqual(read(f.drafts), { ...empty, total:1, awaiting:1 })
    assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n,before)
    f.drafts.record(scope,mode,grant,dto,'insufficient-data')
    assert.deepEqual(read(peer), { ...empty, total:1, insufficientData:1 })
  }
})

test('wrong scope cannot end a live receiver; altered deadlines are not accepted as the original grant', t => {
  const f = fixture(t), grant = f.grant('local')
  const foreign = f.drafts.capture(id,'broker-paper')
  assert.throws(() => f.drafts.abandon(foreign,'local',grant,'RESEARCH_STOPPED'), /GRANT_UNAVAILABLE/)
  assert.deepEqual(f.read(), { ...empty, total:1, awaiting:1 })
  f.db.exec('UPDATE research_draft_runs SET expires_at=5000')
  assert.deepEqual(f.read(), { ...empty, total:1, unknown:1 })
  assert.throws(() => f.drafts.record(f.scope,'local',grant,dto,'no-trade'), /GRANT_UNAVAILABLE/)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM research_feedback').get().n,0)
})

test('observed expiry, reversed time or elapsed budget cannot be undone to accept a late response', t => {
  for (const change of [f=>f.tick(2000), f=>f.tick(999), f=>f.elapse(1000)]) {
    const f = fixture(t), g = f.grant('late')
    change(f)
    assert.deepEqual(f.read(), { ...empty, total:1, unknown:1 })
    f.tick(1500)
    assert.throws(() => f.drafts.record(f.scope,'late',g,dto,'no-trade'), /GRANT_UNAVAILABLE/)
    assert.deepEqual(f.read(), { ...empty, total:1, unknown:1 })
    f.drafts.abandon(f.scope,'late',g,'RESEARCH_DEADLINE')
    assert.deepEqual(f.read(), { ...empty, total:1, timeout:1 })
  }
})

test('invalid decisions and failed persistence roll back, but explicit abandonment ends local acceptance', t => {
  const f = fixture(t), grant = f.grant('atomic')
  assert.throws(() => f.drafts.record(f.scope, 'atomic', grant, dto, 'buy'), /DECISION_INVALID/)
  f.db.exec(`CREATE TRIGGER no_log BEFORE INSERT ON research_feedback BEGIN SELECT RAISE(ABORT, 'fixture refusal'); END;`)
  assert.throws(() => f.drafts.record(f.scope, 'atomic', grant, dto, 'no-trade'), /fixture refusal/)
  assert.deepEqual(f.read(), { ...empty, total: 1, awaiting: 1 })
  assert.throws(() => f.drafts.abandon(f.scope, 'atomic', grant, 'private'), /fixture refusal/)
  assert.deepEqual(f.drafts.list(id, 'paper').drafts, [])
  assert.deepEqual(f.read(), { ...empty, total: 1, unknown: 1 })
  f.db.exec('DROP TRIGGER no_log')
  assert.throws(() => f.drafts.record(f.scope, 'atomic', grant, dto, 'no-trade'), /GRANT_UNAVAILABLE/)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM research_feedback').get().n,0)
  f.open()
  assert.deepEqual(f.read(), { ...empty, total: 1, unknown: 1 })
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

test('a tape is checked again at commit, scoped, atomic and historical on reopen', t => {
  const f = fixture(t), at = Date.parse('2026-12-11T02:10:00Z')
  f.tick(at)
  const tape = { source:'longbridge-cli-trades',symbol:dto.symbol,fetchedAt:at,validUntil:at+1000,
    ticks:[at-2000,at-1000].map(at => ({at,price:'20.000',volume:100,regular:true})) }
  const grant = f.grant('tape',at+30000)
  const write = (proof,decision='no-trade') => f.drafts.record(f.scope,'tape',grant,dto,decision,proof)
  assert.throws(() => write({...tape,validUntil:at-1}), /TAPE_UNAVAILABLE/)
  assert.throws(() => write({...tape,symbol:'2801.HK'}), /TAPE_UNAVAILABLE/)
  assert.throws(() => write({...tape,secret:'private'}), /TAPE_UNAVAILABLE/)
  assert.equal(f.read().awaiting,1)
  assert.equal(f.read().noTrade,0)
  write(tape)
  f.tick(at+7200000)
  f.open()
  assert.equal(f.read().noTrade,1)
  assert.deepEqual(f.drafts.list(id,'paper').drafts[0].historicalTape,tape)
  assert.deepEqual(f.drafts.list(id,'broker-paper').drafts,[])
  f.change()
  assert.deepEqual(f.drafts.list(id,'paper').drafts,[])
})

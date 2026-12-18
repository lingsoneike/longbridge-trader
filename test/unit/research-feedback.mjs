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
const COUNT_KEYS = ['total', 'noTrade', 'insufficientData', 'unclassified', 'failed', 'stopped', 'timeout']
const CATEGORY_KEYS = COUNT_KEYS.slice(1)
const MONDAYS_DEC18 = ['2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']
const MONDAYS_DEC25 = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21']
const MONDAYS_1970 = ['1969-11-10', '1969-11-17', '1969-11-24', '1969-12-01', '1969-12-08', '1969-12-15', '1969-12-22', '1969-12-29']

function bucket(changes = {}) {
  const result = Object.fromEntries(COUNT_KEYS.map(key => [key, 0]))
  Object.assign(result, changes)
  if (!Object.hasOwn(changes, 'total')) result.total = CATEGORY_KEYS.reduce((sum, key) => sum + result[key], 0)
  return result
}

function weekly(mondays, { weeks = {}, prior = {}, undated = {} } = {}) {
  return {
    weeks: mondays.map((monday, index) => ({ monday, current: index === 7, ...bucket(weeks[index]) })),
    prior: bucket(prior),
    undated: bucket(undated),
  }
}

function assertConserved(feedback, feedbackWeeks) {
  assert.deepEqual(Object.keys(feedbackWeeks).sort(), ['prior', 'undated', 'weeks'])
  assert.equal(feedbackWeeks.weeks.length, 8)
  for (const [index, row] of feedbackWeeks.weeks.entries()) {
    assert.deepEqual(Object.keys(row).sort(), ['current', 'monday', ...COUNT_KEYS].sort())
    assert.match(row.monday, /^\d{4}-\d{2}-\d{2}$/u)
    assert.equal(row.current, index === 7)
    assert.equal(row.total, CATEGORY_KEYS.reduce((sum, key) => sum + row[key], 0))
  }
  for (const group of [feedbackWeeks.prior, feedbackWeeks.undated]) {
    assert.deepEqual(Object.keys(group).sort(), [...COUNT_KEYS].sort())
    assert.equal(group.total, CATEGORY_KEYS.reduce((sum, key) => sum + group[key], 0))
  }
  for (const key of CATEGORY_KEYS) {
    assert.equal(feedbackWeeks.weeks.reduce((sum, row) => sum + row[key], 0) + feedbackWeeks.prior[key] + feedbackWeeks.undated[key], feedback[key])
  }
  assert.equal(feedbackWeeks.weeks.reduce((sum, row) => sum + row.total, 0) + feedbackWeeks.prior.total + feedbackWeeks.undated.total + feedback.awaiting + feedback.unknown, feedback.total)
}

function assertFeedbackWeeks(list, expected) {
  assert.deepEqual(list.feedbackWeeks, expected)
  assertConserved(list.feedback, list.feedbackWeeks)
}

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
  const afterFailedAbandon = f.drafts.list(id, 'paper')
  assert.deepEqual(afterFailedAbandon.drafts, [])
  assert.deepEqual(afterFailedAbandon.feedback, { ...empty, total: 1, unknown: 1 })
  assertFeedbackWeeks(afterFailedAbandon, weekly(MONDAYS_1970))
  f.db.exec('DROP TRIGGER no_log')
  assert.throws(() => f.drafts.record(f.scope, 'atomic', grant, dto, 'no-trade'), /GRANT_UNAVAILABLE/)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM research_feedback').get().n,0)
  f.open()
  const afterReopen = f.drafts.list(id, 'paper')
  assert.deepEqual(afterReopen.feedback, { ...empty, total: 1, unknown: 1 })
  assertFeedbackWeeks(afterReopen, weekly(MONDAYS_1970))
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

test('H1: empty, other mode, other plan or stale scope keep feedback null without weekly zeros', t => {
  const f = fixture(t), other = 'PL000004'
  const noFeedback = { drafts: [], more: false, feedback: null }
  assert.deepEqual(f.drafts.list(id, 'paper'), noFeedback)
  assert.deepEqual(f.drafts.list(id, 'broker-paper'), noFeedback)
  assert.deepEqual(f.drafts.list(other, 'paper'), noFeedback)
  const paperScope = f.drafts.capture(id, 'paper')
  const brokerScope = f.drafts.capture(id, 'broker-paper')
  const otherScope = f.drafts.capture(other, 'paper')
  f.tick(2000)
  f.drafts.record(otherScope, 'otherRun', f.drafts.authorize(otherScope, 'otherRun', 5000), dto, 'no-trade')
  assert.deepEqual(f.drafts.list(id, 'paper'), noFeedback)
  assert.deepEqual(f.drafts.list(id, 'broker-paper'), noFeedback)
  f.drafts.record(brokerScope, 'brokerRun', f.drafts.authorize(brokerScope, 'brokerRun', 5000), dto, 'no-trade')
  assert.deepEqual(f.drafts.list(id, 'paper'), noFeedback)
  const brokerList = f.drafts.list(id, 'broker-paper')
  assert.deepEqual(brokerList.feedback, { ...empty, total: 1, noTrade: 1 })
  assertFeedbackWeeks(brokerList, weekly(MONDAYS_1970, { weeks: { 7: { noTrade: 1 } } }))
  f.drafts.record(paperScope, 'paperRun', f.drafts.authorize(paperScope, 'paperRun', 5000), dto, 'no-trade')
  const paperList = f.drafts.list(id, 'paper')
  assert.deepEqual(paperList.feedback, { ...empty, total: 1, noTrade: 1 })
  assertFeedbackWeeks(paperList, weekly(MONDAYS_1970, { weeks: { 7: { noTrade: 1 } } }))
  f.change()
  assert.deepEqual(f.drafts.list(id, 'paper'), noFeedback)
  assert.deepEqual(f.drafts.list(id, 'broker-paper'), noFeedback)
  assert.deepEqual(f.drafts.list(other, 'paper'), noFeedback)
  f.drafts.capture(id, 'paper')
  assert.deepEqual(f.drafts.list(id, 'paper'), noFeedback)
})

test('H4: two real databases swap outcomes across Beijing weeks while their original totals remain identical', t => {
  const before = 1797177599999, after = before + 1, deadline = after + 9999
  const readAt = Date.parse('2026-12-18T13:08:00+08:00')
  function scenario(swap) {
    const f = fixture(t), scope = f.drafts.capture(id, 'paper')
    const rows = swap
      ? [[before, 'sunday', 'insufficient-data'], [after, 'monday', 'no-trade']]
      : [[before, 'sunday', 'no-trade'], [after, 'monday', 'insufficient-data']]
    for (const [at, runId, decision] of rows) {
      f.tick(at)
      f.drafts.record(scope, runId, f.drafts.authorize(scope, runId, deadline), dto, decision)
    }
    f.tick(readAt)
    const expectedFeedback = { ...empty, total: 2, noTrade: 1, insufficientData: 1 }
    const expectedWeeks = weekly(MONDAYS_DEC18, {
      weeks: swap ? { 6: { insufficientData: 1 }, 7: { noTrade: 1 } } : { 6: { noTrade: 1 }, 7: { insufficientData: 1 } },
    })
    const firstChanges = f.db.prepare('SELECT total_changes() AS n').get().n
    const beforeReview = f.drafts.list(id, 'paper')
    assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n, firstChanges)
    assert.deepEqual(beforeReview.drafts.map(row => row.runId).sort(), ['monday', 'sunday'])
    assert.deepEqual(beforeReview.feedback, expectedFeedback)
    assertFeedbackWeeks(beforeReview, expectedWeeks)
    f.drafts.review(scope, 'sunday', 'dismiss')
    f.drafts.review(scope, 'monday', 'acknowledge')
    f.open()
    const secondChanges = f.db.prepare('SELECT total_changes() AS n').get().n
    const list = f.drafts.list(id, 'paper')
    assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n, secondChanges)
    assert.deepEqual(list.drafts, [])
    assert.equal(list.more, false)
    assert.deepEqual(list.feedback, beforeReview.feedback)
    assertFeedbackWeeks(list, expectedWeeks)
    assert.deepEqual(list.feedbackWeeks, beforeReview.feedbackWeeks)
    assert.deepEqual(f.db.prepare('SELECT run_id, status, grant_hash FROM research_draft_runs ORDER BY run_id').all().map(row => ({ ...row })), [
      { run_id: 'monday', status: 'acknowledged', grant_hash: null },
      { run_id: 'sunday', status: 'dismissed', grant_hash: null },
    ])
    return { feedback: list.feedback, feedbackWeeks: list.feedbackWeeks }
  }
  const first = scenario(false), second = scenario(true)
  assert.deepEqual(first.feedback, second.feedback)
  assert.deepEqual(first.feedbackWeeks.weeks[6], { ...bucket({ noTrade: 1 }), monday: '2026-12-07', current: false })
  assert.deepEqual(second.feedbackWeeks.weeks[6], { ...bucket({ insufficientData: 1 }), monday: '2026-12-07', current: false })
  assert.notDeepEqual(first.feedbackWeeks, second.feedbackWeeks)
})

test('H2: same-deadline selection keeps the first 100 by run id, so a newer recorded_at never replaces a failure', t => {
  const base = Date.parse('2026-12-15T04:00:00Z'), deadline = base + 180000
  for (const mode of ['paper', 'broker-paper']) {
    const f = fixture(t)
    f.tick(base)
    const scope = f.drafts.capture(id, mode), grants = []
    for (let i = 0; i <= 100; i++) grants.push(f.drafts.authorize(scope, `r${String(i).padStart(3, '0')}`, deadline))
    f.tick(base + 1)
    for (let i = 1; i <= 100; i++) f.drafts.abandon(scope, `r${String(i).padStart(3, '0')}`, grants[i], 'error')
    f.tick(base + 179999)
    assert.deepEqual(f.drafts.record(scope, 'r000', grants[0], dto, 'no-trade'), { runId: 'r000', status: 'pending' })
    f.tick(base + 200000)
    const changes = f.db.prepare('SELECT total_changes() AS n').get().n
    const list = f.drafts.list(id, mode)
    assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n, changes)
    assert.deepEqual(list.feedback, { ...empty, total: 100, more: true, failed: 100 })
    assert.equal(list.drafts.length, 1)
    assert.deepEqual({ ...list.drafts[0] }, { runId: 'r000', symbol: '700.HK', thesis: 'no-trade PRIVATE', confidence: 0.2 })
    assert.equal(list.more, false)
    assertFeedbackWeeks(list, weekly(MONDAYS_DEC18, { weeks: { 7: { failed: 100 } } }))
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM research_feedback').get().n, 101)
  }
})

test('H2: exactly 100 rows clear feedback.more and include the newest-recorded row', t => {
  const f = fixture(t), base = Date.parse('2026-12-15T04:00:00Z'), deadline = base + 180000
  f.tick(base)
  const scope = f.drafts.capture(id, 'paper'), grants = []
  for (let i = 0; i < 100; i++) grants.push(f.drafts.authorize(scope, `r${String(i).padStart(3, '0')}`, deadline))
  f.tick(base + 1)
  for (let i = 1; i < 100; i++) f.drafts.abandon(scope, `r${String(i).padStart(3, '0')}`, grants[i], 'error')
  f.tick(base + 179999)
  f.drafts.record(scope, 'r000', grants[0], dto, 'no-trade')
  f.tick(base + 200000)
  const list = f.drafts.list(id, 'paper')
  assert.deepEqual(list.feedback, { ...empty, total: 100, failed: 99, noTrade: 1 })
  assert.equal(list.drafts.length, 1)
  assert.deepEqual({ ...list.drafts[0] }, { runId: 'r000', symbol: '700.HK', thesis: 'no-trade PRIVATE', confidence: 0.2 })
  assert.equal(list.more, false)
  assertFeedbackWeeks(list, weekly(MONDAYS_DEC18, { weeks: { 7: { failed: 99, noTrade: 1 } } }))
})

test('H5: a timeout written this week is not moved to last week by its deadline and expiry alone is not timeout', t => {
  const readAt = Date.parse('2026-12-18T12:00:00+08:00'), deadline = Date.parse('2026-12-13T12:00:00+08:00')
  const f = fixture(t)
  f.tick(deadline - 120000)
  const scope = f.drafts.capture(id, 'paper')
  const grant = f.drafts.authorize(scope, 'deadlineRun', deadline)
  f.tick(readAt)
  const waiting = f.drafts.list(id, 'paper')
  assert.deepEqual(waiting.feedback, { ...empty, total: 1, unknown: 1 })
  assertFeedbackWeeks(waiting, weekly(MONDAYS_DEC18))
  f.drafts.abandon(scope, 'deadlineRun', grant, 'RESEARCH_DEADLINE')
  const changes = f.db.prepare('SELECT total_changes() AS n').get().n
  const closed = f.drafts.list(id, 'paper')
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n, changes)
  assert.deepEqual(closed.feedback, { ...empty, total: 1, timeout: 1 })
  assertFeedbackWeeks(closed, weekly(MONDAYS_DEC18, { weeks: { 7: { timeout: 1 } } }))
  assert.deepEqual({ ...f.db.prepare("SELECT run_id, outcome, recorded_at FROM research_feedback").get() }, { run_id: 'deadlineRun', outcome: 'timeout', recorded_at: readAt })
})

test('H8: an explicit stopped outcome is counted in the Beijing week when it was recorded', t => {
  const at = Date.parse('2026-12-16T10:00:00+08:00'), f = fixture(t)
  f.tick(at)
  const scope = f.drafts.capture(id, 'paper')
  f.drafts.abandon(scope, 'stoppedRun', f.drafts.authorize(scope, 'stoppedRun', at + 10000), 'RESEARCH_STOPPED')
  const list = f.drafts.list(id, 'paper')
  assert.deepEqual(list.feedback, { ...empty, total: 1, stopped: 1 })
  assertFeedbackWeeks(list, weekly(MONDAYS_DEC18, { weeks: { 7: { stopped: 1 } } }))
})

test('H6: eight rolling weeks split prior, boundary, dated unclassified, legacy undated and future rows without rewriting storage', t => {
  const f = fixture(t)
  f.tick(2000)
  f.drafts.record(f.scope, 'legacy', f.grant('legacy', 5000), dto, 'no-trade')
  f.db.exec('DROP TABLE research_feedback')
  f.open()
  const at0 = Date.parse('2026-12-18T12:00:00+08:00')
  const firstStart = Date.parse('2026-10-26T00:00:00+08:00')
  const explicitAt = Date.parse('2026-12-16T10:00:00+08:00')
  const write = (runId, at, decision, deadline) => {
    f.tick(at)
    return f.drafts.record(f.scope, runId, f.grant(runId, deadline), dto, decision)
  }
  write('early', firstStart - 1, 'no-trade', firstStart + 10000)
  write('edge', firstStart, 'insufficient-data', firstStart + 10000)
  write('explicit', explicitAt, undefined, explicitAt + 10000)
  write('future', at0 + 1, 'no-trade', at0 + 60001)
  f.tick(at0)
  const snapshot = () => f.db.prepare('SELECT run_id, outcome, recorded_at FROM research_feedback ORDER BY run_id').all().map(row => ({ ...row }))
  const stored = snapshot()
  const changes = f.db.prepare('SELECT total_changes() AS n').get().n
  const first = f.drafts.list(id, 'paper')
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n, changes)
  assert.deepEqual(snapshot(), stored)
  assert.deepEqual(first.feedback, { ...empty, total: 5, noTrade: 2, insufficientData: 1, unclassified: 2 })
  assertFeedbackWeeks(first, weekly(MONDAYS_DEC18, {
    weeks: { 0: { insufficientData: 1 }, 7: { unclassified: 1 } },
    prior: { noTrade: 1 },
    undated: { noTrade: 1, unclassified: 1 },
  }))
  f.tick(at0 + 7 * 24 * 60 * 60 * 1000)
  const changesBeforeSecond = f.db.prepare('SELECT total_changes() AS n').get().n
  const second = f.drafts.list(id, 'paper')
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n, changesBeforeSecond)
  assert.deepEqual(snapshot(), stored)
  assert.deepEqual(second.feedback, first.feedback)
  assertFeedbackWeeks(second, weekly(MONDAYS_DEC25, {
    weeks: { 6: { noTrade: 1, unclassified: 1 } },
    prior: { noTrade: 1, insufficientData: 1 },
    undated: { unclassified: 1 },
  }))
})

test('H7: two authorities on one database see awaiting versus unknown, and only the recipient records one dated result', t => {
  const at = Date.parse('2026-12-16T10:00:00+08:00'), f = fixture(t)
  f.tick(at)
  const peer = createResearchDrafts(f.db, f.options)
  for (const mode of ['paper', 'broker-paper']) {
    const scope = f.drafts.capture(id, mode), runId = `waiting-${mode}`
    const grant = f.drafts.authorize(scope, runId, at + 10000)
    const changes = f.db.prepare('SELECT total_changes() AS n').get().n
    const owner = f.drafts.list(id, mode), other = peer.list(id, mode)
    assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n, changes)
    assert.deepEqual(owner.feedback, { ...empty, total: 1, awaiting: 1 })
    assertFeedbackWeeks(owner, weekly(MONDAYS_DEC18))
    assert.deepEqual(other.feedback, { ...empty, total: 1, unknown: 1 })
    assertFeedbackWeeks(other, weekly(MONDAYS_DEC18))
    f.drafts.record(scope, runId, grant, dto, 'insufficient-data')
    const expected = weekly(MONDAYS_DEC18, { weeks: { 7: { insufficientData: 1 } } })
    for (const list of [f.drafts.list(id, mode), peer.list(id, mode)]) {
      assert.deepEqual(list.feedback, { ...empty, total: 1, insufficientData: 1 })
      assertFeedbackWeeks(list, expected)
    }
    assert.deepEqual({ ...f.db.prepare('SELECT outcome, recorded_at FROM research_feedback WHERE run_id = ?').get(runId) }, { outcome: 'insufficient-data', recorded_at: at })
  }
})

test('H8: dated feedback that contradicts status remains unknown and never enters a weekly or undated group', t => {
  const at = Date.parse('2026-12-16T10:00:00+08:00'), f = fixture(t)
  f.tick(at)
  const scope = f.drafts.capture(id, 'paper')
  f.drafts.authorize(scope, 'authorized-conflict', at + 10000)
  f.db.prepare('INSERT INTO research_feedback (run_id, outcome, recorded_at) VALUES (?, ?, ?)').run('authorized-conflict', 'no-trade', at - 1000)
  f.drafts.record(scope, 'pending-conflict', f.drafts.authorize(scope, 'pending-conflict', at + 10000), dto, 'no-trade')
  f.db.prepare("UPDATE research_feedback SET outcome = 'failed' WHERE run_id = ?").run('pending-conflict')
  const snapshot = () => ({
    feedback: f.db.prepare('SELECT run_id, outcome, recorded_at FROM research_feedback ORDER BY run_id').all().map(row => ({ ...row })),
    run: { ...f.db.prepare('SELECT status, grant_hash FROM research_draft_runs WHERE run_id = ?').get('authorized-conflict') },
  })
  const stored = snapshot()
  const check = list => {
    assert.deepEqual(list.feedback, { ...empty, total: 2, unknown: 2 })
    assertFeedbackWeeks(list, weekly(MONDAYS_DEC18))
  }
  const changes = f.db.prepare('SELECT total_changes() AS n').get().n
  check(f.drafts.list(id, 'paper'))
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n, changes)
  assert.deepEqual(snapshot(), stored)
  f.open()
  check(f.drafts.list(id, 'paper'))
  assert.deepEqual(snapshot(), stored)
})

test('H8: observed expiry and clock rollback keep a receiver unknown until an explicit timeout is written', t => {
  const at = Date.parse('2026-12-16T10:00:00+08:00'), f = fixture(t)
  f.tick(at)
  const scope = f.drafts.capture(id, 'paper'), grant = f.drafts.authorize(scope, 'expired', at + 1000)
  f.tick(at + 1000)
  const observed = f.drafts.list(id, 'paper')
  assert.deepEqual(observed.feedback, { ...empty, total: 1, unknown: 1 })
  assertFeedbackWeeks(observed, weekly(MONDAYS_DEC18))
  f.tick(at + 500)
  const changes = f.db.prepare('SELECT total_changes() AS n').get().n
  const rolledBack = f.drafts.list(id, 'paper')
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n, changes)
  assert.deepEqual(rolledBack.feedback, { ...empty, total: 1, unknown: 1 })
  assertFeedbackWeeks(rolledBack, weekly(MONDAYS_DEC18))
  assert.throws(() => f.drafts.record(scope, 'expired', grant, dto, 'no-trade'), { code: 'RESEARCH_GRANT_UNAVAILABLE' })
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM research_feedback').get().n, 0)
  assert.equal(f.db.prepare('SELECT status FROM research_draft_runs WHERE run_id = ?').get('expired').status, 'authorized')
  f.drafts.abandon(scope, 'expired', grant, 'RESEARCH_DEADLINE')
  f.open()
  const closed = f.drafts.list(id, 'paper')
  assert.deepEqual(closed.feedback, { ...empty, total: 1, timeout: 1 })
  assertFeedbackWeeks(closed, weekly(MONDAYS_DEC18, { weeks: { 7: { timeout: 1 } } }))
  assert.deepEqual({ ...f.db.prepare('SELECT outcome, recorded_at FROM research_feedback').get() }, { outcome: 'timeout', recorded_at: at + 500 })
  assert.equal(f.db.prepare('SELECT status, grant_hash FROM research_draft_runs WHERE run_id = ?').get('expired').grant_hash, '')
  assert.throws(() => f.drafts.record(scope, 'expired', grant, dto, 'no-trade'), { code: 'RESEARCH_GRANT_UNAVAILABLE' })
})

test('SQLite integer overflows in feedback times stay undated, preserve rows and reject four-digit year overflow', t => {
  const at = Date.parse('2026-12-18T12:00:00+08:00'), f = fixture(t)
  f.tick(at)
  const scope = f.drafts.capture(id, 'paper')
  for (const [runId, decision] of [['max-int', 'no-trade'], ['above-safe', 'insufficient-data'], ['max-safe', undefined]]) {
    f.drafts.record(scope, runId, f.drafts.authorize(scope, runId, at + 10000), dto, decision)
  }
  f.db.exec("UPDATE research_feedback SET recorded_at = 9223372036854775807 WHERE run_id = 'max-int'")
  f.db.exec("UPDATE research_feedback SET recorded_at = 9007199254740992 WHERE run_id = 'above-safe'")
  f.db.exec("UPDATE research_feedback SET recorded_at = 9007199254740991 WHERE run_id = 'max-safe'")
  const stored = () => f.db.prepare('SELECT run_id, CAST(recorded_at AS TEXT) AS recorded_at FROM research_feedback ORDER BY run_id').all().map(row => ({ ...row }))
  assert.deepEqual(stored(), [
    { run_id: 'above-safe', recorded_at: '9007199254740992' },
    { run_id: 'max-int', recorded_at: '9223372036854775807' },
    { run_id: 'max-safe', recorded_at: '9007199254740991' },
  ])
  const changes = f.db.prepare('SELECT total_changes() AS n').get().n
  const list = f.drafts.list(id, 'paper')
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n, changes)
  assert.deepEqual(stored(), [
    { run_id: 'above-safe', recorded_at: '9007199254740992' },
    { run_id: 'max-int', recorded_at: '9223372036854775807' },
    { run_id: 'max-safe', recorded_at: '9007199254740991' },
  ])
  assert.deepEqual(list.feedback, { ...empty, total: 3, noTrade: 1, insufficientData: 1, unclassified: 1 })
  assertFeedbackWeeks(list, weekly(MONDAYS_DEC18, { undated: { noTrade: 1, insufficientData: 1, unclassified: 1 } }))
  f.tick(253402271999999)
  const lastBeijingMoment = f.drafts.list(id, 'paper')
  assertFeedbackWeeks(lastBeijingMoment, weekly([
    '9999-11-08', '9999-11-15', '9999-11-22', '9999-11-29',
    '9999-12-06', '9999-12-13', '9999-12-20', '9999-12-27',
  ], { undated: { noTrade: 1, insufficientData: 1, unclassified: 1 } }))
  assert.deepEqual(lastBeijingMoment.feedback, { ...empty, total: 3, noTrade: 1, insufficientData: 1, unclassified: 1 })
  f.tick(253402272000000)
  assert.throws(() => f.drafts.list(id, 'paper'), { code: 'RESEARCH_TIME_INVALID' })
  f.tick(Number.MAX_SAFE_INTEGER)
  assert.throws(() => f.drafts.list(id, 'paper'), { code: 'RESEARCH_TIME_INVALID' })
})

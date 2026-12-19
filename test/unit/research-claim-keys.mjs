import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as settle } from 'node:timers/promises'
import test from 'node:test'
import { TrustedOneShotTimer } from '../../lib/team/trusted-one-shot-timer.js'
import { recordResearchStop, researchSlotRecord } from '../../lib/team/research-stop.js'

// serialize-first-research-claim 1.2/1.3 — real local SQLite, controlled clocks,
// in-process schedule capture. No Host, model, market, credential, network,
// real service, install or git write. Each test owns a fresh temp database.
// The trigger-IGNORE case is the expected RED light on the unmodified baseline
// (create+insert are separate implicit transactions; changes=0 is read as
// duplicate without verifying the key). It must turn green only once the claim
// is serialized and duplicate requires positive same-key evidence.

const claimTable = db => db.exec(`CREATE TABLE IF NOT EXISTS one_shot_claim (
  task_id TEXT NOT NULL, slot_ms INTEGER NOT NULL, claimed_at_ms INTEGER NOT NULL,
  PRIMARY KEY (task_id, slot_ms)) STRICT`)
const insert = (db, task, slot, at) => db.prepare('INSERT INTO one_shot_claim VALUES (?,?,?)').run(task, slot, at)

function harness(t, { taskId = 'T1', slotMs = 1000, maxLagMs = 200, seed, dispatch } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lb-claim-keys-'))
  const dbPath = join(dir, 'claims.sqlite')
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  if (seed) { const db = new DatabaseSync(dbPath); try { seed(db) } finally { db.close() } }
  let wall = 900, mono = 0, wake = null, calls = 0
  const timer = new TrustedOneShotTimer({
    dbPath, taskId, slotMs, maxLagMs,
    now: () => wall, monotonicNow: () => mono,
    schedule: (after, cb) => { wake = cb; return () => { wake = null } },
    dispatch: async scope => { calls += 1; if (dispatch) await dispatch(scope, dbPath) },
  })
  const read = fn => { const db = new DatabaseSync(dbPath, { readOnly: true }); try { return fn(db) } finally { db.close() } }
  return {
    dbPath, timer,
    get calls() { return calls },
    arm: () => timer.arm(),
    advance: d => { wall += d; mono += d },
    setWall: v => { wall = v },
    fire: () => { assert.ok(wake, 'callback scheduled'); wake() },
    rows: () => read(db => db.prepare('SELECT task_id, slot_ms, claimed_at_ms FROM one_shot_claim ORDER BY task_id, slot_ms').all().map(r => ({ ...r }))),
    tableExists: () => existsSync(dbPath) && read(db => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='one_shot_claim'").get())),
  }
}

// --- 1.2 laziness: nothing before an eligible claim opens the database ---
test('construct / arm / wait / premature callback create no database', t => {
  const h = harness(t, {})
  assert.equal(existsSync(h.dbPath), false, 'construct must not create the file')
  assert.equal(h.arm(), true)
  assert.equal(h.timer.state, 'armed')
  assert.equal(existsSync(h.dbPath), false, 'armed and waiting must not create the file')
  h.fire() // clocks not advanced -> ineligible -> stale before any DB open
  h.advance(100); h.fire()
  assert.equal(h.timer.state, 'stale')
  assert.equal(existsSync(h.dbPath), false, 'premature callback must not create the file')
  assert.equal(h.calls, 0)
})

test('cancel before claim creates no database', t => {
  const h = harness(t, {})
  h.arm()
  assert.equal(h.timer.cancel(), true)
  assert.equal(h.timer.state, 'cancelled')
  assert.equal(existsSync(h.dbPath), false)
  assert.equal(h.calls, 0)
})

test('stale slot at arm creates no database', t => {
  const h = harness(t, {})
  h.setWall(1100) // slot 1000 already past -> delay < 0
  assert.equal(h.arm(), false)
  assert.equal(h.timer.state, 'stale')
  assert.equal(existsSync(h.dbPath), false)
})

// --- 1.3 dispatch only after the claim is committed and the connection closed ---
test('dispatch reads the committed claim from another connection', async t => {
  let seen
  const h = harness(t, {
    dispatch: async (scope, dbPath) => {
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try { seen = db.prepare('SELECT task_id, slot_ms, claimed_at_ms FROM one_shot_claim').all().map(r => ({ ...r })) } finally { db.close() }
    },
  })
  h.arm(); h.advance(100); h.fire()
  await settle(); await settle()
  assert.equal(h.timer.state, 'dispatched')
  assert.equal(h.calls, 1)
  assert.deepEqual(seen, [{ task_id: 'T1', slot_ms: 1000, claimed_at_ms: 1000 }])
})

// --- 1.3 old-database compatibility: (task_id, slot_ms) is the global key ---
test('same global key is duplicate and preserves the old row', async t => {
  const h = harness(t, { seed: db => { claimTable(db); insert(db, 'T1', 1000, 555) } })
  h.arm(); h.advance(100); h.fire(); await settle()
  assert.equal(h.timer.state, 'duplicate')
  assert.equal(h.calls, 0)
  assert.deepEqual(h.rows(), [{ task_id: 'T1', slot_ms: 1000, claimed_at_ms: 555 }])
})

test('same task different slot is independent', async t => {
  const h = harness(t, { seed: db => { claimTable(db); insert(db, 'T1', 999, 555) } })
  h.arm(); h.advance(100); h.fire(); await settle(); await settle()
  assert.equal(h.timer.state, 'dispatched')
  assert.equal(h.calls, 1)
  assert.deepEqual(h.rows(), [
    { task_id: 'T1', slot_ms: 999, claimed_at_ms: 555 },
    { task_id: 'T1', slot_ms: 1000, claimed_at_ms: 1000 },
  ])
})

test('different task same slot is independent', async t => {
  const h = harness(t, { seed: db => { claimTable(db); insert(db, 'T2', 1000, 555) } })
  h.arm(); h.advance(100); h.fire(); await settle(); await settle()
  assert.equal(h.timer.state, 'dispatched')
  assert.equal(h.calls, 1)
  assert.deepEqual(h.rows(), [
    { task_id: 'T1', slot_ms: 1000, claimed_at_ms: 1000 },
    { task_id: 'T2', slot_ms: 1000, claimed_at_ms: 555 },
  ])
})

test('veto-table-only database claims lazily and keeps the veto row', async t => {
  const h = harness(t)
  const plan = { taskId: 'T1', slotMs: 1000, mode: 'paper', pipeline: 'PL000001' }
  recordResearchStop(h.dbPath, plan, false)
  const veto = () => {
    const db = new DatabaseSync(h.dbPath, { readOnly: true })
    try { return db.prepare('SELECT * FROM research_stop').all() } finally { db.close() }
  }
  const before = veto()
  assert.equal(before.length, 1)
  assert.equal(h.tableExists(), false)
  assert.equal(researchSlotRecord(h.dbPath, plan), 'operator-stopped')
  h.arm(); h.advance(100); h.fire(); await settle(); await settle()
  assert.equal(h.timer.state, 'dispatched')
  assert.equal(h.calls, 1)
  assert.deepEqual(h.rows(), [{ task_id: 'T1', slot_ms: 1000, claimed_at_ms: 1000 }])
  assert.deepEqual(veto(), before)
  assert.equal(researchSlotRecord(h.dbPath, plan), 'operator-stopped')
  assert.equal(researchSlotRecord(h.dbPath, { ...plan, pipeline: 'PL000002' }), 'duplicate')
  assert.equal(researchSlotRecord(h.dbPath, { ...plan, mode: 'broker-paper' }), 'duplicate')
})

// --- 1.3 duplicate judgment: changes=0 alone is NOT evidence of a duplicate ---
// RED on the unmodified baseline: a BEFORE INSERT trigger RAISE(IGNORE) makes the
// insert affect 0 rows while no matching key exists; the old timer reads
// changes===0 as 'duplicate'. The serialized claim must verify the key and reject.
test('changes=0 without the key (trigger IGNORE) must NOT be duplicate', async t => {
  const h = harness(t, {
    seed: db => {
      claimTable(db)
      db.exec('CREATE TRIGGER ignore_claim BEFORE INSERT ON one_shot_claim BEGIN SELECT RAISE(IGNORE); END')
    },
  })
  h.arm(); h.advance(100); h.fire(); await settle()
  assert.equal(h.timer.state, 'failed', 'changes=0 with no matching key must be rejected (failed/unknown), not duplicate')
  assert.equal(h.calls, 0)
  assert.deepEqual(h.rows(), [])
})

for (const mutation of ['DELETE FROM one_shot_claim', 'UPDATE one_shot_claim SET claimed_at_ms=999']) {
  test(`changes=1 without the original claim must roll back: ${mutation}`, async t => {
    const h = harness(t, { seed: db => {
      claimTable(db)
      insert(db, 'T2', 1000, 777)
      db.exec(`CREATE TRIGGER distort AFTER INSERT ON one_shot_claim BEGIN ${mutation}; END`)
    } })
    h.arm(); h.advance(100); h.fire(); h.fire(); await settle()
    assert.equal(h.timer.state, 'failed')
    assert.equal(h.calls, 0)
    assert.deepEqual(h.rows(), [{ task_id: 'T2', slot_ms: 1000, claimed_at_ms: 777 }])
  })
}

// --- D2: a lock conflict is failed/unknown, never translated into duplicate ---
test('external write lock rejects as failed, never duplicate', async t => {
  const h = harness(t, { seed: db => claimTable(db) })
  const holder = new DatabaseSync(h.dbPath)
  holder.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE')
  try {
    h.arm(); h.advance(100); h.fire(); await settle()
    assert.equal(h.timer.state, 'failed')
    assert.equal(h.calls, 0)
    assert.deepEqual(h.rows(), [])
  } finally { holder.exec('ROLLBACK'); holder.close() }
})

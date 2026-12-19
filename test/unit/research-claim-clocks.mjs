// 2.1 / 2.2 of serialize-first-research-claim: clock budget and per-stage
// invalidation of the first claim. Observed only through the real SQLite
// statement boundary (BEGIN / CREATE / INSERT / COMMIT / ROLLBACK / close) of
// the timer's own connection; no timer internals or call ordinals.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { TrustedOneShotTimer } from '../../lib/team/trusted-one-shot-timer.js'

const checks = []
const check = (name, fn) => checks.push([name, fn])
const norm = sql => sql.replace(/\s+/gu, ' ').trim()
const original = { exec: DatabaseSync.prototype.exec, prepare: DatabaseSync.prototype.prepare, close: DatabaseSync.prototype.close }
const restore = () => Object.assign(DatabaseSync.prototype, original)
const count = (log, step) => log.filter(entry => entry.step === step).length

function readClaims(dbPath) {
  if (!existsSync(dbPath)) return { file: false, table: false, rows: [] }
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'one_shot_claim'").get()
    if (!table) return { file: true, table: false, rows: [] }
    const rows = db.prepare('SELECT task_id, slot_ms, claimed_at_ms FROM one_shot_claim ORDER BY task_id, slot_ms').all()
    return { file: true, table: true, rows: rows.map(row => ({ ...row })) }
  } finally { db.close() }
}

// Hooks are keyed by storage boundary, not by timer method:
//   afterCreate  CREATE TABLE returned, INSERT not yet run
//   afterInsert  INSERT returned, COMMIT not yet run
//   afterClose   connection closed, dispatch decision pending
async function probe(dbPath, { taskId = 'task-1', slotMs = 1000, maxLagMs = 200, hooks = {}, entry = { wall: 1000, mono: 100 }, repeat = false } = {}) {
  const clock = { wall: 900, mono: 0 }
  const log = []
  const state = { active: false, db: null, clock }
  const isTimer = db => state.active && (state.db ??= db) === db
  DatabaseSync.prototype.exec = function exec(sql) {
    const text = norm(sql)
    if (!isTimer(this)) return original.exec.call(this, sql)
    const timeout = original.prepare.call(this, 'PRAGMA busy_timeout').get().timeout
    if (/^BEGIN/iu.test(text)) log.push({ step: 'begin', sql: text, busyTimeout: timeout })
    if (/^COMMIT/iu.test(text)) log.push({ step: 'commit', busyTimeout: timeout })
    if (/^ROLLBACK/iu.test(text)) log.push({ step: 'rollback' })
    const result = original.exec.call(this, sql)
    if (/^CREATE TABLE/iu.test(text)) { log.push({ step: 'create' }); hooks.afterCreate?.(clock) }
    return result
  }
  DatabaseSync.prototype.prepare = function prepare(sql) {
    const statement = original.prepare.call(this, sql)
    if (isTimer(this) && /INSERT INTO one_shot_claim/iu.test(norm(sql))) {
      const run = statement.run.bind(statement)
      statement.run = (...args) => {
        const result = run(...args)
        log.push({ step: 'insert', changes: Number(result.changes) })
        hooks.afterInsert?.(clock)
        return result
      }
    }
    return statement
  }
  DatabaseSync.prototype.close = function close() {
    const mine = isTimer(this)
    const result = original.close.call(this)
    if (mine) { log.push({ step: 'close' }); hooks.afterClose?.(clock) }
    return result
  }
  let dispatches = 0
  let callback
  const timer = new TrustedOneShotTimer({ dbPath, taskId, slotMs, maxLagMs,
    now: () => clock.wall, monotonicNow: () => clock.mono,
    schedule: (_delay, fn) => { callback = fn; return () => { callback = null } },
    async dispatch() { dispatches++ } })
  const fire = async () => {
    state.active = true
    try { callback() } finally { state.active = false }
    await new Promise(resolve => setImmediate(resolve))
  }
  try {
    assert.equal(timer.arm(), true, 'timer arms at 900 for slot 1000')
    Object.assign(clock, entry)
    await fire()
    if (repeat) {
      Object.assign(clock, entry)
      await fire()
    }
  } finally { restore() }
  return { timer, log, dispatches }
}

check('success: one write transaction, zero wait at entry, bounded wait only before commit, first observation kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'research-claim-clocks-'))
  const dbPath = join(dir, 'claims.sqlite')
  try {
    // Advance both clocks after CREATE but before INSERT: still eligible, so
    // the insert and the claim time must not adopt the later observation.
    const r = await probe(dbPath, { hooks: { afterCreate(clock) { clock.wall = 1100; clock.mono = 200 } } })
    assert.equal(r.dispatches, 1)
    assert.equal(r.timer.state, 'dispatched')
    assert.deepEqual(r.log.map(entry => entry.step), ['begin', 'create', 'insert', 'commit', 'close'])
    assert.match(r.log[0].sql, /^BEGIN IMMEDIATE\b/iu)
    assert.equal(r.log[0].busyTimeout, 0, 'BEGIN IMMEDIATE must not wait')
    assert.equal(r.log[3].busyTimeout, 25, 'commit wait is min(25, wall remaining 100, mono remaining 100)')
    assert.equal(r.log[2].changes, 1)
    assert.equal(count(r.log, 'begin'), 1); assert.equal(count(r.log, 'insert'), 1); assert.equal(count(r.log, 'commit'), 1)
    assert.equal(count(r.log, 'rollback'), 0)
    assert.deepEqual(readClaims(dbPath), { file: true, table: true, rows: [{ task_id: 'task-1', slot_ms: 1000, claimed_at_ms: 1000 }] })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

check('commit wait budget: wall and mono each cap it, fractions floor, zero remaining is still eligible', async () => {
  const cases = [
    ['wall 200 left', { wall: 1000, mono: 100 }, 25],
    ['wall 7 left', { wall: 1193, mono: 100 }, 7],
    ['mono 7.5 left', { wall: 1000, mono: 292.5 }, 7],
    ['wall 1 left', { wall: 1199, mono: 100 }, 1],
    ['mono 0.9 left', { wall: 1000, mono: 299.1 }, 0],
    ['both 0 left', { wall: 1200, mono: 300 }, 0],
    ['only 2 left after insert', { wall: 1000, mono: 100 }, 2, { mono: 297.2 }],
  ]
  for (const [label, entry, expected, change] of cases) {
    const dir = mkdtempSync(join(tmpdir(), 'research-claim-clocks-'))
    const dbPath = join(dir, 'claims.sqlite')
    try {
      const r = await probe(dbPath, { entry, hooks: { afterInsert(clock) { Object.assign(clock, change) } } })
      assert.equal(r.dispatches, 1, `${label}: dispatches`)
      assert.equal(r.timer.state, 'dispatched', `${label}: state`)
      const commit = r.log.find(entry => entry.step === 'commit')
      assert.ok(commit, `${label}: a COMMIT is observed`)
      assert.equal(commit.busyTimeout, expected, `${label}: commit busy_timeout`)
      assert.equal(r.log[0].busyTimeout, 0, `${label}: entry wait`)
      assert.equal(count(r.log, 'commit'), 1, `${label}: single commit`)
      assert.equal(count(r.log, 'insert'), 1, `${label}: no retry`)
      const stored = readClaims(dbPath)
      assert.equal(stored.rows.length, 1, `${label}: one row`)
      assert.equal(stored.rows[0].claimed_at_ms, entry.wall, `${label}: claimed_at is the first eligible observation`)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
})

check('entry 201 ms late: stale before any storage is opened, no file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'research-claim-clocks-'))
  const dbPath = join(dir, 'claims.sqlite')
  try {
    for (const entry of [{ wall: 1201, mono: 100 }, { wall: 1000, mono: 301 }]) {
      const r = await probe(dbPath, { entry })
      assert.equal(r.dispatches, 0)
      assert.equal(r.timer.state, 'stale')
      assert.deepEqual(r.log, [], 'no statement reaches storage')
      assert.deepEqual(readClaims(dbPath), { file: false, table: false, rows: [] })
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

const invalid = {
  'wall back': clock => { clock.wall = 999 },
  'wall NaN': clock => { clock.wall = Number.NaN },
  'wall over': clock => { clock.wall = 1201 },
  'mono back': clock => { clock.mono = 99 },
  'mono NaN': clock => { clock.mono = Number.NaN },
  'mono over': clock => { clock.mono = 301 },
}

check('before commit (after CREATE, or after INSERT): rollback, no claim row, no table, no dispatch, no revival', async () => {
  for (const boundary of ['afterCreate', 'afterInsert']) {
    for (const [label, invalidate] of Object.entries(invalid)) {
      const dir = mkdtempSync(join(tmpdir(), 'research-claim-clocks-'))
      const dbPath = join(dir, 'claims.sqlite')
      try {
        const r = await probe(dbPath, { hooks: { [boundary]: invalidate }, repeat: true })
        const name = `${boundary} ${label}`
        assert.equal(r.dispatches, 0, `${name}: dispatches`)
        assert.equal(r.timer.state, 'stale', `${name}: state`)
        assert.equal(count(r.log, 'commit'), 0, `${name}: nothing committed`)
        assert.equal(count(r.log, 'rollback'), 1, `${name}: transaction rolled back once`)
        assert.ok(r.log.some(entry => entry.step === 'create'), `${name}: boundary was reached`)
        assert.deepEqual(readClaims(dbPath), { file: true, table: false, rows: [] }, `${name}: empty file is not a claim`)
        assert.equal(count(r.log, 'begin'), 1, `${name}: no retry after clock repair`)
        assert.equal(count(r.log, 'insert'), boundary === 'afterCreate' ? 0 : 1, `${name}: insert never retried`)
      } finally { rmSync(dir, { recursive: true, force: true }) }
    }
  }
})

check('after close: committed key is kept, nothing dispatched, later repair or repeat does not revive', async () => {
  for (const [label, invalidate] of Object.entries(invalid)) {
    const dir = mkdtempSync(join(tmpdir(), 'research-claim-clocks-'))
    const dbPath = join(dir, 'claims.sqlite')
    try {
      const r = await probe(dbPath, { hooks: { afterClose: invalidate }, repeat: true })
      const name = `afterClose ${label}`
      assert.equal(r.dispatches, 0, `${name}: dispatches`)
      assert.equal(r.timer.state, 'stale', `${name}: state`)
      assert.equal(count(r.log, 'commit'), 1, `${name}: commit happened before the invalidation`)
      assert.equal(count(r.log, 'rollback'), 0, `${name}: committed key is not rolled back`)
      assert.deepEqual(readClaims(dbPath), { file: true, table: true, rows: [{ task_id: 'task-1', slot_ms: 1000, claimed_at_ms: 1000 }] }, `${name}: key consumed`)
      const reload = await probe(dbPath)
      assert.equal(reload.timer.state, 'duplicate', `${name}: restart sees consumed key`)
      assert.equal(reload.dispatches, 0, `${name}: restart does not dispatch`)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
})

check('duplicate: same key is not rewritten, not dispatched, and clock repair after close does not revive', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'research-claim-clocks-'))
  const dbPath = join(dir, 'claims.sqlite')
  try {
    const first = await probe(dbPath)
    assert.equal(first.dispatches, 1)
    const second = await probe(dbPath, { hooks: { afterClose(clock) { clock.wall = 1000; clock.mono = 100 } }, repeat: true })
    assert.equal(second.dispatches, 0)
    assert.equal(second.timer.state, 'duplicate')
    assert.equal(count(second.log, 'begin'), 1, 'duplicate is decided inside the same write transaction')
    assert.equal(count(second.log, 'commit') + count(second.log, 'rollback'), 1, 'exactly one transaction ending')
    assert.deepEqual(readClaims(dbPath).rows, [{ task_id: 'task-1', slot_ms: 1000, claimed_at_ms: 1000 }], 'old row untouched')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

let failed = 0
for (const [name, fn] of checks) {
  try { await fn() } catch (error) { failed++; console.error(`FAIL ${name}\n${error?.stack ?? error}`) }
}
restore()
if (failed) { console.error(`${failed}/${checks.length} research-claim-clocks checks failed`); process.exitCode = 1 }
else console.log(`${checks.length} research-claim-clocks checks passed`)

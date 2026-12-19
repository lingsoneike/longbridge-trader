// Standalone process: interrupt a real database at the first claim's write boundary.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { TrustedOneShotTimer } from '../../lib/team/trusted-one-shot-timer.js'

const root = mkdtempSync(join(tmpdir(), 'claim-atomic-'))
const dbPath = join(root, 'claim.sqlite')
const table = db => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='one_shot_claim'").get()
const observed = { hits: 0, calls: 0 }
let clock = 900, fire
const timer = new TrustedOneShotTimer({ dbPath, taskId: 'atomic', slotMs: 1000, maxLagMs: 200,
  now: () => clock, monotonicNow: () => clock, schedule: (_, cb) => { fire = cb },
  dispatch() { observed.calls++ },
})

try {
  assert.equal(timer.arm(), true)
  const prepare = DatabaseSync.prototype.prepare
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    const statement = prepare.call(this, sql, ...args)
    if (!/^\s*INSERT\s+INTO\s+one_shot_claim\b/i.test(sql)) return statement
    observed.hits++
    observed.local = table(this)
    const other = new DatabaseSync(dbPath)
    try {
      observed.visible = table(other)
      try {
        other.exec('BEGIN IMMEDIATE')
        observed.writer = 'acquired'
        other.exec('ROLLBACK')
      } catch (error) { observed.writer = error.errcode }
    } finally { other.close() }
    throw new Error('interrupted before insert')
  }
  try {
    clock = 1000
    fire()
    fire()
  } finally { DatabaseSync.prototype.prepare = prepare }
  await new Promise(resolve => setImmediate(resolve))
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try { observed.after = table(db) } finally { db.close() }
  assert.equal(timer.state, 'failed')
  assert.deepEqual(observed, { hits: 1, calls: 0, local: true, visible: false, writer: 5, after: false })
  // A storage wrapper returning from COMMIT with a still-active transaction
  // must not turn the cleanup rollback into an apparently successful claim.
  let commits = 0
  clock = 900
  const unfinished = new TrustedOneShotTimer({ dbPath, taskId: 'unfinished', slotMs: 1000, maxLagMs: 200,
    now: () => clock, monotonicNow: () => clock, schedule: (_, cb) => { fire = cb },
    dispatch() { observed.calls++ },
  })
  assert(unfinished.arm())
  const exec = DatabaseSync.prototype.exec
  DatabaseSync.prototype.exec = function (sql) {
    if (/^COMMIT\b/i.test(sql)) { commits++; return }
    return exec.call(this, sql)
  }
  try { clock = 1000; fire(); fire() } finally { DatabaseSync.prototype.exec = exec }
  await new Promise(resolve => setImmediate(resolve))
  const read = new DatabaseSync(dbPath, { readOnly: true })
  try { assert.equal(table(read), false) } finally { read.close() }
  assert.deepEqual([commits, unfinished.state, observed.calls], [1, 'failed', 0])
  console.log('PASS atomic claim: private schema, SQLITE_BUSY, rollback, no dispatch')
} finally { rmSync(root, { recursive: true, force: true }) }

// Independent SQLite lock holder. The parent supplies a private working directory.
import assert from 'node:assert/strict'
import { existsSync, writeSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const [mode] = process.argv.slice(2)
assert.ok(['reader', 'writer'].includes(mode))
const db = new DatabaseSync('claims.sqlite')
let started
try {
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'delete')
  if (mode === 'reader') {
    db.exec('BEGIN')
    assert.equal(db.prepare('SELECT count(*) AS n FROM one_shot_claim').get().n, 1)
  } else db.exec('BEGIN IMMEDIATE')
  assert.ok(db.isTransaction)
  started = performance.now()
  writeSync(1, 'locked\n')
  // A synchronous wait permits release even while the parent is inside COMMIT.
  const sleeper = new Int32Array(new SharedArrayBuffer(4))
  while (!existsSync('release')) {
    assert.ok(performance.now() - started < 5000, 'lock release timeout')
    Atomics.wait(sleeper, 0, 0, 1)
  }
  db.exec('ROLLBACK')
} finally { db.close() }
writeSync(1, `released ${(performance.now() - started).toFixed(3)}\n`)

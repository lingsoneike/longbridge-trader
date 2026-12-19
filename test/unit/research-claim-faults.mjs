// Real local SQLite and external locks. Inject storage faults only around the
// synchronous timer callback. Never run a second attempt on an unconfirmed key.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { TrustedOneShotTimer } from '../../lib/team/trusted-one-shot-timer.js'

const old = ['other', 500, 123], existing = ['task', 1000, 777], fresh = ['task', 1000, 1000]
function fixture(t, seed) {
  const root = mkdtempSync(join(tmpdir(), 'claim-faults-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    assert.equal(existsSync(root), false)
  })
  const dbPath = join(root, 'claims.sqlite')
  if (seed) {
    const db = new DatabaseSync(dbPath)
    try {
      db.exec(`CREATE TABLE one_shot_claim (task_id TEXT NOT NULL, slot_ms INTEGER NOT NULL,
        claimed_at_ms INTEGER NOT NULL, PRIMARY KEY(task_id,slot_ms)) STRICT`)
      db.prepare('INSERT INTO one_shot_claim VALUES(?,?,?)').run(...seed)
    } finally { db.close() }
  }
  return { root, dbPath }
}

function rows(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='one_shot_claim'").get()) return null
    return db.prepare('SELECT task_id,slot_ms,claimed_at_ms FROM one_shot_claim ORDER BY task_id').all().map(Object.values)
  } finally { db.close() }
}

async function fire(dbPath, faults = [], atCommit) {
  const hits = [], calls = []
  let now = 900, wake, commits = 0, busy = 0
  const timer = new TrustedOneShotTimer({ dbPath, taskId: 'task', slotMs: 1000, maxLagMs: 200,
    now: () => now, monotonicNow: () => now, schedule: (_, cb) => { wake = cb },
    dispatch: scope => { calls.push(scope) },
  })
  assert.ok(timer.arm())
  const proto = DatabaseSync.prototype
  const { exec, prepare, close } = proto
  const interrupt = name => {
    if (faults.includes(name)) { hits.push(name); throw new Error(`injected ${name}`) }
  }
  proto.prepare = function (sql) {
    if (/^PRAGMA journal_mode/i.test(sql) && faults.includes('journal')) {
      hits.push('journal')
      return { get: () => ({ journal_mode: 'memory' }) }
    }
    if (/^INSERT INTO one_shot_claim/i.test(sql)) interrupt('insert')
    return prepare.call(this, sql)
  }
  proto.exec = function (sql) {
    if (/^ROLLBACK/i.test(sql)) interrupt('rollback')
    if (!/^COMMIT/i.test(sql)) return exec.call(this, sql)
    commits++
    interrupt('before')
    atCommit?.()
    try { exec.call(this, sql) } catch (error) {
      if (error.errcode === 5) busy++
      throw error
    }
    interrupt('after')
  }
  proto.close = function () { close.call(this); interrupt('close') }
  now = 1000
  const started = performance.now()
  try { wake(); wake() } finally { Object.assign(proto, { exec, prepare, close }) }
  const elapsed = performance.now() - started
  await settle()
  assert.deepEqual(hits, faults)
  assert.ok(elapsed < 2000, 'storage operation exceeded test bound')
  assert.deepEqual(calls, timer.state === 'dispatched' ? [{ taskId: 'task', slotMs: 1000 }] : [])
  return { state: timer.state, elapsed, commits, busy }
}

async function verify(dbPath, expected) {
  assert.deepEqual(rows(dbPath), expected)
  if (expected?.some(r => r[0] === 'task')) {
    assert.equal((await fire(dbPath)).state, 'duplicate')
    assert.deepEqual(rows(dbPath), expected)
  }
}

for (const [faults, commits, expected] of [
  [['journal'], 0, null], [['insert'], 0, null], [['before'], 1, null],
  [['before', 'rollback'], 1, null], [['after'], 1, [fresh]], [['close'], 1, [fresh]],
]) test(`storage refusal: ${faults.join('+')}`, async t => {
  const { dbPath } = fixture(t)
  const result = await fire(dbPath, faults)
  assert.equal(result.state, 'failed')
  assert.equal(result.commits, commits)
  await verify(dbPath, expected)
})

async function withLock(root, mode, run) {
  const env = { ELECTRON_RUN_AS_NODE: '1', HOME: root, USERPROFILE: root, TEMP: root, TMP: root }
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot
  const helper = fileURLToPath(new URL('./_claim-lock.mjs', import.meta.url))
  const child = spawn(process.execPath, [helper, mode], { cwd: root, env, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 8000, killSignal: 'SIGKILL' })
  const ready = Promise.withResolvers()
  let output = '', bytes = 0, error
  const fail = reason => { error ??= reason; ready.reject(reason); child.kill('SIGKILL') }
  child.on('error', reason => { error = reason; ready.reject(reason) })
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('error', fail)
    stream.on('data', chunk => {
      bytes += chunk.length
      if (bytes > 4096) return fail(new Error('lock output exceeded limit'))
      if (stream === child.stdout) {
        output += chunk.toString('ascii')
        if (output === 'locked\n') ready.resolve()
      }
    })
  }
  const closed = new Promise(resolve => child.once('close', code => {
    ready.reject(new Error('lock process closed before ready'))
    resolve(code)
  }))
  const release = () => writeFileSync(join(root, 'release'), '1', { flag: 'wx' })
  let result, status
  try { await ready.promise; result = await run(release) } finally {
    if (!result) child.kill('SIGKILL')
    status = await closed
  }
  if (error) throw error
  assert.equal(status, 0)
  assert.match(output, /^locked\nreleased \d+\.\d{3}\n$/)
  return { ...result, heldMs: Number(output.split(' ')[1]) }
}

for (const [name, mode, seed, commits, expected] of [
  ['writer with existing key', 'writer', existing, 0, [existing]],
  ['writer with empty database', 'writer', null, 0, null],
  ['reader blocking COMMIT', 'reader', old, 1, [old]],
  ['reader released at COMMIT', 'reader', old, 1, [old, fresh]],
]) test(name, async t => {
  const { root, dbPath } = fixture(t, seed)
  const short = expected?.length === 2
  const result = await withLock(root, mode, async release => {
    const attempt = await fire(dbPath, [], short ? release : undefined)
    if (!short) release()
    return attempt
  })
  t.diagnostic(`held ${result.heldMs} ms; callback ${result.elapsed.toFixed(3)} ms`)
  assert.equal(result.commits, commits)
  assert.equal(result.busy, mode === 'reader' && !short ? 1 : 0)
  assert.equal(result.state, short ? 'dispatched' : 'failed')
  await verify(dbPath, expected)
})

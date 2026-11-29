// White-box checks for lib/burn-journal.js — the append-only "this ticket is
// dead" journal that must survive a crash between ticket consumption and the
// state write.
//
// The interesting parts are the failure paths: a missing journal, a torn line,
// an unwritable file, and compaction (1 MB threshold) both succeeding and
// failing. The in-memory map must stay authoritative when the disk does not
// cooperate, because that is what stops a second execution in this process.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import { createBurnJournal } from '../../lib/burn-journal.js'

const s = suite('burn-journal')

const readLines = (file) => readFileSync(file, 'utf8').split('\n').filter((line) => line.trim())

s.test('a journal that does not exist yet is empty and readable', () => {
  const file = join(s.dir(), 'state.json.burned')
  const journal = createBurnJournal(file, { now: () => 1_000 })
  assert.equal(journal.size, 0)
  assert.equal(journal.has('T000001'), false)
  assert.equal(journal.get('T000001'), undefined)
})

s.test('burn writes one durable line, is idempotent, and survives a reload', () => {
  const file = join(s.dir(), 'state.json.burned')
  let clock = 1_000
  const journal = createBurnJournal(file, { now: () => clock })
  journal.burn('T000001')
  assert.equal(journal.has('T000001'), true)
  assert.equal(journal.get('T000001'), 1_000)
  assert.equal(journal.size, 1)
  assert.deepEqual(JSON.parse(readLines(file)[0]), { id: 'T000001', at: 1_000 })

  // Burning again must not append a second line or move the timestamp.
  clock = 2_000
  journal.burn('T000001')
  assert.equal(journal.size, 1)
  assert.equal(journal.get('T000001'), 1_000)
  assert.equal(readLines(file).length, 1)

  const reloaded = createBurnJournal(file, { now: () => 9_999 })
  assert.equal(reloaded.has('T000001'), true)
  assert.equal(reloaded.get('T000001'), 1_000)
  assert.equal(reloaded.size, 1)
})

s.test('unburn releases an id, writes a release row, and reload stays released', () => {
  const file = join(s.dir(), 'state.json.burned')
  let clock = 100
  const journal = createBurnJournal(file, { now: () => clock })
  journal.burn('T000001')
  clock = 200
  journal.unburn('T000001')
  assert.equal(journal.has('T000001'), false)
  assert.equal(journal.get('T000001'), undefined)
  assert.equal(journal.size, 0)
  const rows = readLines(file).map((line) => JSON.parse(line))
  assert.deepEqual(rows[1], { id: 'T000001', release: true, at: 200 })

  const reloaded = createBurnJournal(file)
  assert.equal(reloaded.has('T000001'), false)
  assert.equal(reloaded.size, 0)
})

s.test('last write wins: a re-burn after a release blocks again', () => {
  const file = join(s.dir(), 'state.json.burned')
  let clock = 1
  const journal = createBurnJournal(file, { now: () => clock })
  journal.burn('T000001')
  journal.unburn('T000001')
  clock = 3
  journal.burn('T000001')
  assert.equal(journal.has('T000001'), true)
  assert.equal(journal.get('T000001'), 3)
  const reloaded = createBurnJournal(file)
  assert.equal(reloaded.has('T000001'), true)
  assert.equal(reloaded.get('T000001'), 3)
})

s.test('unburn of an id that was never burned is harmless', () => {
  const file = join(s.dir(), 'state.json.burned')
  const journal = createBurnJournal(file, { now: () => 50 })
  journal.unburn('ghost')
  assert.equal(journal.size, 0)
  assert.equal(journal.has('ghost'), false)
  const reloaded = createBurnJournal(file)
  assert.equal(reloaded.size, 0)
})

s.test('torn and id-less lines are skipped, valid neighbours still load', () => {
  const file = join(s.dir(), 'state.json.burned')
  writeFileSync(
    file,
    [
      'this is not json',
      '',
      '{"id":"B","at":42}',
      '{"at":99}', // no id
      '{"id":""}', // empty id is not a ticket id
      '{broken',
      '{"id":"C"}', // no timestamp
      '',
    ].join('\n'),
    'utf8',
  )
  const journal = createBurnJournal(file, { now: () => 777 })
  assert.equal(journal.size, 2)
  assert.equal(journal.has('B'), true)
  assert.equal(journal.get('B'), 42)
  assert.equal(journal.has('C'), true)
  assert.equal(journal.get('C'), 777)
})

s.test('a non-numeric or zero timestamp falls back to the injected clock', () => {
  const file = join(s.dir(), 'state.json.burned')
  writeFileSync(file, '{"id":"A","at":"later"}\n{"id":"B","at":0}\n{"id":"C","at":null}\n', 'utf8')
  const journal = createBurnJournal(file, { now: () => 4_242 })
  assert.equal(journal.get('A'), 4_242)
  assert.equal(journal.get('B'), 4_242)
  assert.equal(journal.get('C'), 4_242)
})

s.test('an unwritable path keeps enforcing in memory and never throws', () => {
  // The parent directory does not exist, so every fs call in burn/unburn fails.
  const file = join(s.dir(), 'missing', 'deeper', 'state.json.burned')
  const journal = createBurnJournal(file, { now: () => 321 })
  journal.burn('T000042')
  assert.equal(journal.has('T000042'), true)
  assert.equal(journal.get('T000042'), 321)
  assert.equal(journal.size, 1)
  // A failed unburn still releases in memory.
  journal.unburn('T000042')
  assert.equal(journal.has('T000042'), false)
  assert.equal(journal.size, 0)
})

s.test('the journal compacts once the file passes 1 MB', () => {
  const file = join(s.dir(), 'state.json.burned')
  // Many lines, one live id: the compacted file should shrink to one row.
  const line = JSON.stringify({ id: 'T000001', at: 1_700_000_000_000 })
  const big = `${Array.from({ length: 35_000 }, () => line).join('\n')}\n`
  writeFileSync(file, big, 'utf8')
  assert.ok(statSync(file).size > 1024 * 1024, 'fixture must exceed the compact threshold')

  const now = 1_700_000_123_456
  const journal = createBurnJournal(file, { now: () => now })
  assert.equal(journal.size, 1)
  journal.burn('T000002')
  assert.equal(journal.has('T000002'), true)
  // Compaction ran synchronously inside burn(): the file is now two short rows.
  assert.ok(statSync(file).size < 1_000, `compacted size was ${statSync(file).size}`)
  const reloaded = createBurnJournal(file)
  assert.equal(reloaded.size, 2)
  assert.equal(reloaded.get('T000001'), 1_700_000_000_000)
  assert.equal(reloaded.get('T000002'), now)
})

s.test('a failed compaction is swallowed and the append is still durable', () => {
  const file = join(s.dir(), 'state.json.burned')
  const line = JSON.stringify({ id: 'T000001', at: 1_700_000_000_000 })
  writeFileSync(file, `${Array.from({ length: 35_000 }, () => line).join('\n')}\n`, 'utf8')
  assert.ok(statSync(file).size > 1024 * 1024)

  const now = 1_700_000_222_333
  // compact() writes to `<file>.tmp-<pid>-<base36(now)>`; a directory at exactly
  // that path makes writeFileSync fail, exercising the best-effort catch.
  const blockedTmp = `${file}.tmp-${process.pid}-${now.toString(36)}`
  mkdirSync(blockedTmp)
  const journal = createBurnJournal(file, { now: () => now })
  journal.burn('T000002') // must not throw
  assert.equal(journal.has('T000002'), true)
  // The append itself happened before compaction, so a reload still sees it.
  const reloaded = createBurnJournal(file)
  assert.equal(reloaded.has('T000002'), true)
  assert.equal(reloaded.get('T000002'), now)
  rmSync(blockedTmp, { recursive: true, force: true })
})

await s.run()

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createKnowledgeStore } from '../../lib/team/knowledge-store.js'
import { createKnowledgeReferences } from '../../lib/team/knowledge-references.js'
const db = new DatabaseSync(':memory:')
try {
  const store = createKnowledgeStore(db)
  const refs = createKnowledgeReferences(db)
  const input = { title: 'Test', source: 'source', effect: 'deny', conditions: [{ key: 'fixture', equals: true, maxAgeMs: 100 }] }
  const { id } = store.addShared(input)
  const pipeline = 'PL000005'
  assert.ok(refs.pin(pipeline, id, 1))
  assert.deepEqual(refs.list('PL000006'), [])
  assert.equal(refs.list(pipeline)[0].card.symbol, null)
  store.addShared({ ...input, effect: 'allow-proposal' }, id, 1)
  assert.deepEqual(refs.list(pipeline), [{ id, version: 1, state: 'superseded', card: null }])
  assert.equal(refs.pin(pipeline, id, 1), false)
  assert.equal(refs.resolveLatest(pipeline)[0].version, 2)
  assert.equal(refs.resolveLatest(pipeline)[0].card.effect, 'allow-proposal')
  assert.deepEqual(refs.resolveLatest('PL000006'), [])
  assert.ok(refs.pin(pipeline, id, 2))
  assert.equal(refs.remove(pipeline, id, 1), false)
  assert.ok(store.withdraw('shared', id, 2))
  assert.deepEqual(refs.resolveLatest(pipeline), [{ id, version: 2, state: 'withdrawn', card: null }])
  assert.deepEqual(createKnowledgeReferences(db).list(pipeline), [{ id, version: 2, state: 'withdrawn', card: null }])
} finally { db.close() }

// Migrate an existing DB with references and no generation table, then test
// committed readback and rollback using a separate connection.
const dir = mkdtempSync(join(tmpdir(), 'lb-knowledge-revision-'))
try {
  const file = join(dir, 'knowledge.sqlite')
  const writer = new DatabaseSync(file)
  const reader = new DatabaseSync(file)
  try {
    const store = createKnowledgeStore(writer)
    const input = { title: 'Fixture', source: 'source', effect: 'deny', conditions: [{ key: 'fixture', equals: true, maxAgeMs: 100 }] }
    const { id } = store.addShared(input)
    const pipeline = 'PL000005'
    const other = 'PL000006'
    writer.exec(`CREATE TABLE knowledge_references (pipeline TEXT NOT NULL, card_id TEXT NOT NULL,
      version INTEGER NOT NULL, PRIMARY KEY (pipeline, card_id))`)
    writer.prepare('INSERT INTO knowledge_references VALUES (?, ?, 1)').run(pipeline, id)
    const mutate = createKnowledgeReferences(writer)
    const observe = createKnowledgeReferences(reader)
    const before = observe.snapshot(pipeline)
    assert.equal(before.revision, 0)
    assert.equal(before.references[0].id, id)
    assert.deepEqual(observe.snapshot(other), { revision: 0, references: [] })
    assert.equal(mutate.pin(pipeline, id, 1), true)
    assert.deepEqual(observe.snapshot(pipeline), before) // exact no-op
    assert.equal(mutate.pin(other, id, 1), true)
    const peer = observe.snapshot(other)
    assert.equal(mutate.remove(pipeline, id, 1), true)
    assert.deepEqual(observe.snapshot(pipeline), { revision: 1, references: [] })
    assert.equal(mutate.pin(pipeline, id, 1), true)
    const after = observe.snapshot(pipeline)
    assert.deepEqual(after, { ...before, revision: 2 })
    assert.deepEqual(observe.snapshot(other), peer)

    writer.exec('BEGIN IMMEDIATE')
    assert.equal(mutate.remove(pipeline, id, 1), true)
    assert.deepEqual(observe.snapshot(pipeline), after)
    writer.exec('ROLLBACK')
    assert.deepEqual(observe.snapshot(pipeline), after)

    // The shared card insert already ran before retiring the previous version.
    // A subsequent failure rolls back the new card and all scope revisions.
    writer.exec(`CREATE TRIGGER fixture_abort BEFORE UPDATE ON knowledge_cards
      WHEN new.state = 'superseded' BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END`)
    const revised = { ...input, effect: 'allow-proposal' }
    assert.throws(() => store.addShared(revised, id, 1), /fixture rollback/)
    assert.deepEqual(observe.snapshot(pipeline), after)
    assert.deepEqual(observe.snapshot(other), peer)
    writer.exec('DROP TRIGGER fixture_abort')
    assert.equal(store.addShared(revised, id, 1).version, 2)
    assert.equal(observe.snapshot(pipeline).references[0].version, 2)
    assert.ok(observe.snapshot(pipeline).revision > after.revision)
    assert.ok(observe.snapshot(other).revision > peer.revision)
    const superseded = observe.snapshot(pipeline)
    assert.equal(store.addShared(revised).duplicate, true)
    assert.deepEqual(observe.snapshot(pipeline), superseded)
    assert.equal(store.withdraw('shared', id, 2), true)
    const withdrawn = observe.snapshot(pipeline)
    assert.ok(withdrawn.revision > superseded.revision)
    assert.equal(withdrawn.references[0].state, 'withdrawn')
    assert.deepEqual(createKnowledgeReferences(reader).snapshot(pipeline), withdrawn)
    assert.deepEqual(observe.snapshot('PL000007'), { revision: 0, references: [] })

    const baseline = { ...withdrawn, sourceRevision: 0, sourcePending: false, modeRevision: 0, modePending: false }
    assert.deepEqual(observe.scopeSnapshot(pipeline), baseline)
    const peerScope = observe.scopeSnapshot(other)
    assert.equal(mutate.withSourceChange(pipeline, () => {
      assert.deepEqual(observe.scopeSnapshot(pipeline), { ...baseline, sourceRevision: 1, sourcePending: true })
      assert.throws(() => observe.withSourceChange(pipeline, () => assert.fail('overlapping writer')), { code: 'RESEARCH_SOURCE_PENDING' })
      return true
    }), true)
    assert.deepEqual(observe.scopeSnapshot(pipeline), { ...baseline, sourceRevision: 1 })
    writer.exec('BEGIN IMMEDIATE')
    try {
      assert.throws(() => mutate.withSourceChange(pipeline, () => assert.fail('nested writer')), /Invalid research source write context/)
    } finally { writer.exec('ROLLBACK') }
    assert.equal(mutate.withSourceChange(pipeline, () => false), false)
    assert.deepEqual(observe.scopeSnapshot(other), peerScope)
    const reopen = new DatabaseSync(file)
    try {
      const refs = createKnowledgeReferences(reopen)
      assert.deepEqual(refs.scopeSnapshot(pipeline), { ...baseline, sourceRevision: 2, sourcePending: true })
      assert.throws(() => refs.withSourceChange(pipeline, () => assert.fail('blind retry')), { code: 'RESEARCH_SOURCE_PENDING' })
      assert.throws(() => refs.withSourceChange(other, () => { throw new Error('injected save exception') }), /injected save exception/)
      assert.deepEqual(observe.scopeSnapshot(other), { ...peerScope, sourceRevision: 1, sourcePending: true })
    } finally { reopen.close() }
  } finally { reader.close(); writer.close() }
} finally { rmSync(dir, { recursive: true, force: true }) }
console.log('Knowledge/source revisions: ABA, rollback, committed reservation, durable quarantine and peer scope verified')

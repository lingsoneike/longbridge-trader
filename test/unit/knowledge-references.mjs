import assert from 'node:assert/strict'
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

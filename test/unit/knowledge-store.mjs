import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createKnowledgeStore } from '../../lib/team/knowledge-store.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = mkdtempSync(join(tmpdir(), 'lb-knowledge-'))
const file = join(dir, 'knowledge.sqlite')
let db = new DatabaseSync(file)
try {
  const store = createKnowledgeStore(db, () => 100)
  const pipeline = 'PL000005'
  const input = { source: 'Original note', title: 'ETF discount', symbol: '2801.HK', effect: 'allow-proposal', conditions: [{ key: 'discount', equals: true, maxAgeMs: 120000 }] }
  const a = store.draft(pipeline, input)
  assert.equal(store.publish('PL000006', a.id, 1), false)
  assert.equal(store.publish(pipeline, a.id, 1), true)
  const b = store.draft(pipeline, { ...input, title: 'New version' }, a.id)
  assert.equal(b.version, 2)
  assert.equal(store.publish(pipeline, a.id, 2), true)
  assert.equal(store.list(pipeline).find(x => x.version === 1).state, 'superseded')
  assert.equal(store.withdraw(pipeline, a.id, 2), true)
  assert.equal(store.list(pipeline).some(x => x.state === 'published'), false)
  assert.equal(store.list(pipeline).every(x => x.source === input.source), true)
  assert.throws(() => store.draft(pipeline, { ...input, conditions: [] }))
  assert.ok(store.enqueue({ id: 'review-1', ...input }))
  db.close()
  db = null
  db = new DatabaseSync(file)
  const reopened = createKnowledgeStore(db, () => 101)
  assert.equal(reopened.pending()[0].id, 'review-1')
  assert.throws(() => reopened.addShared({ ...input, source: 'changed' }, null, null, 'review-1'))
  assert.equal(reopened.pending().length, 1)
  assert.equal(reopened.list('shared').length, 0)
  const saved = reopened.addShared(input, null, null, 'review-1')
  assert.equal(reopened.pending().length, 0)
  assert.throws(() => reopened.addShared(input, null, null, 'review-1'))
  assert.ok(reopened.enqueue({ id: 'review-2', ...input }))
  assert.deepEqual(reopened.addShared(input, null, null, 'review-2'), { ...saved, duplicate: true })
  assert.ok(reopened.enqueue({ id: 'review-3', ...input }))
  assert.ok(reopened.dismiss('review-3'))
  assert.equal(reopened.dismiss('review-3'), false)
  assert.deepEqual(db.prepare('SELECT state FROM knowledge_review ORDER BY id').all().map(row => row.state), ['accepted', 'duplicate', 'dismissed'])
  assert.equal(reopened.list('shared').length, 1)
} finally { db?.close(); rmSync(dir, { recursive: true, force: true }) }
console.log('Knowledge draft, publish, version, and withdrawal checks passed')

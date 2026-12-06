import { randomUUID } from 'node:crypto'

// Rule identity ignores title, source prose and the order of AND conditions.
function ruleIdentity({ symbol = null, effect, conditions, expiresAt = null }) {
  return JSON.stringify([symbol, effect, expiresAt, conditions.map(({ key, equals, maxAgeMs }) => [key, equals, maxAgeMs])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)])
}

// Persistence only. The composition root must authenticate all mutations.
export function createKnowledgeStore(db, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_cards (
    pipeline TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
    state TEXT NOT NULL, payload TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (pipeline, id, version)
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_review (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT NOT NULL, symbol TEXT,
    state TEXT NOT NULL, submitted_at INTEGER NOT NULL, resolved_at INTEGER,
    card_id TEXT, card_version INTEGER
  )`)
  const pending = db.prepare("SELECT id, source, title, symbol FROM knowledge_review WHERE state = 'pending' ORDER BY submitted_at, id")
  const queued = db.prepare("SELECT source FROM knowledge_review WHERE id = ? AND state = 'pending'")
  const resolve = db.prepare("UPDATE knowledge_review SET state = ?, resolved_at = ?, card_id = ?, card_version = ? WHERE id = ? AND state = 'pending'")
  const enqueue = db.prepare("INSERT INTO knowledge_review (id, source, title, symbol, state, submitted_at) SELECT ?, ?, ?, ?, 'pending', ? WHERE (SELECT count(*) FROM knowledge_review WHERE state = 'pending') < 32")
  const list = db.prepare('SELECT * FROM knowledge_cards WHERE pipeline = ? ORDER BY updated_at DESC, version DESC')
  const insert = db.prepare('INSERT INTO knowledge_cards VALUES (?, ?, ?, ?, ?, ?)')
  const latest = db.prepare('SELECT MAX(version) AS version FROM knowledge_cards WHERE pipeline = ? AND id = ?')
  const transition = db.prepare('UPDATE knowledge_cards SET state = ?, updated_at = ? WHERE pipeline = ? AND id = ? AND version = ? AND state = ?')
  const retire = db.prepare("UPDATE knowledge_cards SET state = 'superseded', updated_at = ? WHERE pipeline = ? AND id = ? AND version <> ? AND state = 'published'")
  const scope = pipeline => { if (!/^PL\d{6,}$/.test(pipeline || '')) throw new Error('Invalid knowledge pipeline') }
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  return {
    list(pipeline) {
      if (pipeline !== 'shared') scope(pipeline)
      return list.all(pipeline).map(row => ({ ...JSON.parse(row.payload), pipeline, id: row.id, version: row.version, state: row.state, updatedAt: row.updated_at }))
    },
    draft(pipeline, input, id = null) { return this.save(pipeline, input, id) },
    pending: () => pending.all(),
    enqueue(row) { return enqueue.run(row.id, row.source, row.title, row.symbol, now()).changes === 1 },
    dismiss(id) { return resolve.run('dismissed', now(), null, null, id).changes === 1 },
    addShared(input, id = null, expectedVersion = null, pendingId = null) { return this.save('shared', input, id, 'published', expectedVersion, pendingId) },
    save(pipeline, input, id, state = 'draft', expectedVersion = null, pendingId = null) {
      if (pipeline === 'shared') {
        if (state !== 'published' || (id !== null && !Number.isSafeInteger(expectedVersion))) throw new Error('Shared rules require a specific symbol')
      } else scope(pipeline)
      const { source, title, symbol = null, effect, conditions, expiresAt = null } = input
      if (typeof source !== 'string' || !source.trim() || source.length > 20000 || typeof title !== 'string' || !title.trim() || title.length > 200 ||
          (symbol !== null && !/^[A-Z0-9]{1,12}\.(HK|US)$/.test(symbol)) || !['allow-proposal', 'deny'].includes(effect) ||
          !Array.isArray(conditions) || conditions.length < 1 || conditions.length > 16 ||
          conditions.some(c => !c || typeof c.key !== 'string' || !/^[a-z][a-zA-Z0-9]{0,63}$/.test(c.key) || typeof c.equals !== 'boolean' ||
            !Number.isSafeInteger(c.maxAgeMs) || c.maxAgeMs < 1 || c.maxAgeMs > 86400000) || new Set(conditions.map(c => c.key)).size !== conditions.length ||
          (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= now()))) throw new Error('Invalid knowledge draft')
      return atomic(() => {
        if (pendingId !== null && (pipeline !== 'shared' || queued.get(pendingId)?.source !== source)) throw new Error('Candidate changed')
        const complete = (row, status) => {
          if (pendingId !== null) resolve.run(status, now(), row.id, row.version, pendingId)
          return row
        }
        const version = id ? (latest.get(pipeline, id).version ?? 0) + 1 : 1
        if (id && version === 1) throw new Error('Unknown knowledge card')
        if (pipeline === 'shared' && id) {
          const old = list.all(pipeline).find(row => row.id === id && row.version === expectedVersion && row.state === 'published')
          if (version !== expectedVersion + 1 || !old || JSON.parse(old.payload).symbol !== symbol) throw new Error('Shared version changed')
        }
        if (pipeline === 'shared') {
          const key = ruleIdentity({ symbol, effect, conditions, expiresAt })
          const matches = list.all(pipeline).filter(row => ruleIdentity(JSON.parse(row.payload)) === key)
          const existing = matches.find(row => row.state === 'published') ?? matches[0]
          if (existing) return complete({ id: existing.id, version: existing.version, state: existing.state, duplicate: true }, 'duplicate')
        }
        id ??= `K-${randomUUID()}`
        insert.run(pipeline, id, version, state, JSON.stringify({ source, title, symbol, effect, conditions: conditions.map(({ key, equals, maxAgeMs }) => ({ key, equals, maxAgeMs })), expiresAt }), now())
        if (pipeline === 'shared' && expectedVersion !== null) retire.run(now(), pipeline, id, version)
        return complete({ id, version, state }, 'accepted')
      })
    },
    publish(pipeline, id, version) {
      scope(pipeline)
      return atomic(() => {
        if (latest.get(pipeline, id).version !== version || transition.run('published', now(), pipeline, id, version, 'draft').changes !== 1) return false
        retire.run(now(), pipeline, id, version)
        return true
      })
    },
    withdraw(pipeline, id, version) {
      if (pipeline !== 'shared') scope(pipeline)
      return transition.run('withdrawn', now(), pipeline, id, version, 'published').changes === 1
    },
  }
}

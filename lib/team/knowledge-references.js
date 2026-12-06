// A reference pins a reviewed version. It never grants permission to trade.
export function createKnowledgeReferences(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_references (
    pipeline TEXT NOT NULL, card_id TEXT NOT NULL, version INTEGER NOT NULL,
    PRIMARY KEY (pipeline, card_id)
  )`)
  const list = db.prepare(`SELECT r.card_id AS id, r.version, c.state, c.payload FROM knowledge_references r
    LEFT JOIN knowledge_cards c ON c.pipeline = 'shared' AND c.id = r.card_id AND c.version = r.version
    WHERE r.pipeline = ? ORDER BY r.card_id`)
  const latest = db.prepare(`SELECT r.card_id AS id, c.version, c.state, c.payload FROM knowledge_references r
    LEFT JOIN knowledge_cards c ON c.pipeline = 'shared' AND c.id = r.card_id AND c.version = (
      SELECT MAX(v.version) FROM knowledge_cards v WHERE v.pipeline = 'shared' AND v.id = r.card_id AND v.state IN ('published', 'withdrawn', 'superseded')
    ) WHERE r.pipeline = ? ORDER BY r.card_id`)
  const pin = db.prepare(`INSERT INTO knowledge_references (pipeline, card_id, version)
    SELECT ?, id, version FROM knowledge_cards WHERE pipeline = 'shared' AND id = ? AND version = ? AND state = 'published'
    ON CONFLICT(pipeline, card_id) DO UPDATE SET version = excluded.version`)
  const remove = db.prepare(`DELETE FROM knowledge_references WHERE pipeline = ? AND card_id = ? AND ? = (
    SELECT MAX(version) FROM knowledge_cards WHERE pipeline = 'shared' AND id = knowledge_references.card_id AND state IN ('published', 'withdrawn', 'superseded')
  )`)
  function validate(pipeline, id, version) {
    if (typeof pipeline !== 'string' || !/^PL\d{6,}$/.test(pipeline) || typeof id !== 'string' ||
        !id.startsWith('K-') || !Number.isSafeInteger(version) || version < 1) throw new Error('Invalid knowledge reference')
  }
  return {
    list(pipeline) {
      if (typeof pipeline !== 'string' || !/^PL\d{6,}$/.test(pipeline)) throw new Error('Invalid pipeline')
      return list.all(pipeline).map(({ id, version, state, payload }) => ({
        id, version, state: state ?? 'missing', card: state === 'published' && payload ? JSON.parse(payload) : null,
      }))
    },
    resolveLatest(pipeline) {
      if (typeof pipeline !== 'string' || !/^PL\d{6,}$/.test(pipeline)) throw new Error('Invalid pipeline')
      return latest.all(pipeline).map(({ id, version, state, payload }) => ({
        id, version, state: state ?? 'missing', card: state === 'published' && payload ? JSON.parse(payload) : null,
      }))
    },
    pin(pipeline, id, version) { validate(pipeline, id, version); return pin.run(pipeline, id, version).changes === 1 },
    remove(pipeline, id, version) { validate(pipeline, id, version); return remove.run(pipeline, id, version).changes === 1 },
  }
}

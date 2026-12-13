// A reference pins a reviewed version. It never grants permission to trade.
// Scope revisions prevent delete/reinsert (ABA) from restoring an old research
// scope. They are written in the same SQLite transaction as the knowledge, not
// via a best-effort notification or a write to a second database.
// Reserved source row; not a valid pipeline ID and not accepted by pipeline APIs.
export const RESEARCH_MODE_SOURCE = '@account-mode'

function installScopeRevisions(db) {
  const bump = select => `INSERT INTO knowledge_scope_revisions (pipeline, revision)
    ${select} ON CONFLICT (pipeline) DO UPDATE SET revision = revision + 1;`
  const relevant = row => `${row}.pipeline = 'shared' AND ${row}.state IN ('published', 'withdrawn', 'superseded')`
  const card = row => `(${relevant(row)}) AND card_id = ${row}.id`
  const linked = filter => `SELECT DISTINCT pipeline, 1 FROM knowledge_references WHERE ${filter}`
  const each = [
    ['ref_insert', 'INSERT ON knowledge_references', '', bump('SELECT new.pipeline, 1 WHERE true')],
    ['ref_delete', 'DELETE ON knowledge_references', '', bump('SELECT old.pipeline, 1 WHERE true')],
    ['ref_update', 'UPDATE ON knowledge_references', 'WHEN old.pipeline IS NOT new.pipeline OR old.card_id IS NOT new.card_id OR old.version IS NOT new.version',
      bump('SELECT old.pipeline, 1 UNION SELECT new.pipeline, 1 WHERE true')],
    ['card_insert', 'INSERT ON knowledge_cards', '', bump(linked(card('new')))],
    ['card_delete', 'DELETE ON knowledge_cards', '', bump(linked(card('old')))],
    ['card_update', 'UPDATE ON knowledge_cards', 'WHEN old.pipeline IS NOT new.pipeline OR old.id IS NOT new.id OR old.version IS NOT new.version OR old.state IS NOT new.state OR old.payload IS NOT new.payload',
      bump(linked(`(${card('old')}) OR (${card('new')})`))],
  ]
  db.exec('SAVEPOINT install_knowledge_scope_revisions')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS knowledge_references (
      pipeline TEXT NOT NULL, card_id TEXT NOT NULL, version INTEGER NOT NULL,
      PRIMARY KEY (pipeline, card_id)
    );
    CREATE INDEX IF NOT EXISTS knowledge_references_by_card ON knowledge_references (card_id, pipeline);
    CREATE TABLE IF NOT EXISTS knowledge_scope_revisions (
      pipeline TEXT PRIMARY KEY NOT NULL,
      revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS research_source_revisions (
      pipeline TEXT PRIMARY KEY NOT NULL,
      revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
      pending INTEGER NOT NULL CHECK (pending IN (0, 1))
    ) STRICT, WITHOUT ROWID;`)
    for (const [name, event, when, body] of each) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS knowledge_scope_${name} AFTER ${event} ${when} BEGIN ${body} END`)
    }
    db.exec('RELEASE install_knowledge_scope_revisions')
  } catch (error) {
    db.exec('ROLLBACK TO install_knowledge_scope_revisions; RELEASE install_knowledge_scope_revisions')
    throw error
  }
}

export function createKnowledgeReferences(db) {
  installScopeRevisions(db)
  const list = db.prepare(`SELECT r.card_id AS id, r.version, c.state, c.payload FROM knowledge_references r
    LEFT JOIN knowledge_cards c ON c.pipeline = 'shared' AND c.id = r.card_id AND c.version = r.version
    WHERE r.pipeline = ? ORDER BY r.card_id`)
  const latest = db.prepare(`WITH selected(pipeline) AS (VALUES (?))
    SELECT COALESCE(e.revision, 0) AS revision, COALESCE(p.revision, 0) AS sourceRevision,
      COALESCE(p.pending, 0) AS sourcePending, COALESCE(m.revision, 0) AS modeRevision,
      COALESCE(m.pending, 0) AS modePending, r.card_id AS id, c.version, c.state, c.payload FROM selected s
    LEFT JOIN knowledge_scope_revisions e ON e.pipeline = s.pipeline
    LEFT JOIN research_source_revisions p ON p.pipeline = s.pipeline
    LEFT JOIN research_source_revisions m ON m.pipeline = ?
    LEFT JOIN knowledge_references r ON r.pipeline = s.pipeline
    LEFT JOIN knowledge_cards c ON c.pipeline = 'shared' AND c.id = r.card_id AND c.version = (
      SELECT MAX(v.version) FROM knowledge_cards v WHERE v.pipeline = 'shared' AND v.id = r.card_id AND v.state IN ('published', 'withdrawn', 'superseded')
    ) ORDER BY r.card_id`)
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
  const project = ({ id, version, state, payload }) => ({
    id, version, state: state ?? 'missing', card: state === 'published' && payload ? JSON.parse(payload) : null,
  })
  const startSourceChange = db.prepare(`INSERT INTO research_source_revisions (pipeline, revision, pending)
    VALUES (?, 1, 1) ON CONFLICT (pipeline) DO UPDATE SET revision = revision + 1, pending = 1 WHERE pending = 0
    RETURNING revision`)
  const finishSourceChange = db.prepare(`UPDATE research_source_revisions SET pending = 0
    WHERE pipeline = ? AND revision = ? AND pending = 1`)
  function assertPipeline(pipeline) {
    if (typeof pipeline !== 'string' || !/^PL\d{6,}$/.test(pipeline)) throw new Error('Invalid pipeline')
  }
  function scopeSnapshot(pipeline) {
    assertPipeline(pipeline)
    const rows = latest.all(pipeline, RESEARCH_MODE_SOURCE)
    const { revision, sourceRevision, sourcePending, modeRevision, modePending } = rows[0]
    return { revision, sourceRevision, sourcePending: sourcePending === 1, modeRevision, modePending: modePending === 1,
      references: rows.filter(row => row.id !== null).map(project) }
  }
  function snapshot(pipeline) {
    const { revision, references } = scopeSnapshot(pipeline)
    return { revision, references }
  }
  // Reserve in a committed SQLite statement before touching either legacy file.
  // A false result, thrown error or process exit leaves a durable quarantine.
  // This is not atomic file replacement or permission to replay an interrupted save.
  function withSourceChange(pipeline, save) {
    assertPipeline(pipeline)
    return withChange(pipeline, save)
  }
  function withChange(pipeline, save) {
    if (db.isTransaction || typeof save !== 'function') throw new Error('Invalid research source write context')
    const started = startSourceChange.get(pipeline)
    if (!started) {
      // A prior interrupted mode change quarantines research globally, but
      // does not trap the operator in a trading mode. Never clear that marker.
      if (pipeline === RESEARCH_MODE_SOURCE) return save() === true
      throw Object.assign(new Error('研究范围有未完成的配置变更，暂不能继续修改。'), { code: 'RESEARCH_SOURCE_PENDING' })
    }
    if (save() !== true) return false
    if (db.isTransaction || finishSourceChange.run(pipeline, started.revision).changes !== 1) {
      throw new Error('Research source change could not be finalized')
    }
    return true
  }
  return {
    list(pipeline) {
      if (typeof pipeline !== 'string' || !/^PL\d{6,}$/.test(pipeline)) throw new Error('Invalid pipeline')
      return list.all(pipeline).map(project)
    },
    snapshot,
    scopeSnapshot,
    withSourceChange,
    withModeChange: save => withChange(RESEARCH_MODE_SOURCE, save),
    resolveLatest: pipeline => snapshot(pipeline).references,
    pin(pipeline, id, version) { validate(pipeline, id, version); return pin.run(pipeline, id, version).changes === 1 },
    remove(pipeline, id, version) { validate(pipeline, id, version); return remove.run(pipeline, id, version).changes === 1 },
  }
}

export const PIPELINE_AGENT_PERMISSIONS = Object.freeze(['inspect', 'evidence', 'manage', 'propose', 'trade', 'paper-direct', 'knowledge'])

// A policy is a ceiling, never an Agent identity or a grant.
export function createPipelineAgentPolicies(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS pipeline_agent_policy (
    pipeline TEXT PRIMARY KEY, revision INTEGER NOT NULL, permissions TEXT NOT NULL, max_minutes INTEGER NOT NULL
  )`)
  const read = db.prepare('SELECT * FROM pipeline_agent_policy WHERE pipeline = ?')
  const write = db.prepare(`INSERT INTO pipeline_agent_policy VALUES (?, 1, ?, ?)
    ON CONFLICT(pipeline) DO UPDATE SET revision = revision + 1, permissions = excluded.permissions,
    max_minutes = excluded.max_minutes WHERE revision = ?`)
  const scope = id => { if (typeof id !== 'string' || !/^PL\d{6,}$/.test(id)) throw new Error('Invalid pipeline') }
  return {
    get(id) {
      scope(id)
      const row = read.get(id)
      return row ? { revision: row.revision, permissions: JSON.parse(row.permissions), maxMinutes: row.max_minutes }
        : { revision: 0, permissions: PIPELINE_AGENT_PERMISSIONS.filter(p => p !== 'knowledge'), maxMinutes: 10 }
    },
    save(id, { revision, permissions, maxMinutes }) {
      scope(id)
      if (!Number.isSafeInteger(revision) || revision < 0 || !Array.isArray(permissions) ||
        permissions.some(p => !PIPELINE_AGENT_PERMISSIONS.includes(p)) || new Set(permissions).size !== permissions.length ||
        !Number.isInteger(maxMinutes) || maxMinutes < 1 || maxMinutes > 30) throw new Error('Invalid policy')
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = read.get(id)?.revision ?? 0
        if (current !== revision) { db.exec('ROLLBACK'); return false }
        const result = write.run(id, JSON.stringify(permissions), maxMinutes, revision).changes === 1
        db.exec('COMMIT')
        return result
      } catch (error) { db.exec('ROLLBACK'); throw error }
    },
  }
}

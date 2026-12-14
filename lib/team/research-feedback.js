// Diagnostics only. Never infer a reader vote from a thesis, a missing fill,
// a human acknowledgement or a worker error. No scores enter model fitting.
const decisions = new Set(['no-trade', 'insufficient-data'])
const resultKeys = new Map([['no-trade', 'noTrade'], ['insufficient-data', 'insufficientData'], ['unclassified', 'unclassified']])
const failureKeys = new Map([['stopped', 'stopped'], ['timeout', 'timeout'], ['failed', 'failed']])

// All writes and reads share the caller's scoped research transaction. Keep
// the existing run schema compatible with databases from before feedback.
export function createResearchFeedback(db, canReceive) {
  db.exec(`CREATE TABLE IF NOT EXISTS research_feedback (
    run_id TEXT PRIMARY KEY NOT NULL REFERENCES research_draft_runs(run_id),
    outcome TEXT NOT NULL CHECK (outcome IN ('no-trade','insufficient-data','unclassified','stopped','timeout','failed')),
    recorded_at INTEGER NOT NULL CHECK (recorded_at >= 0)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS research_feedback_window ON research_draft_runs(pipeline, mode, scope_hash, expires_at DESC, run_id DESC)`)
  const append = db.prepare('INSERT INTO research_feedback (run_id, outcome, recorded_at) VALUES (?, ?, ?)')
  const recent = db.prepare(`SELECT r.run_id AS runId, r.status, r.expires_at AS deadline, f.outcome,
    r.grant_hash AS proof FROM research_draft_runs r
    LEFT JOIN research_feedback f ON f.run_id = r.run_id
    WHERE r.pipeline = ? AND r.mode = ? AND r.scope_hash = ?
    ORDER BY r.expires_at DESC, r.run_id DESC LIMIT 101`)
  function save(runId, outcome, at) {
    if (append.run(runId, outcome, at).changes !== 1) throw new Error('RESEARCH_FEEDBACK_UNAVAILABLE')
  }
  return Object.freeze({
    complete(runId, decision, at) {
      if (decision !== undefined && !decisions.has(decision)) throw new Error('RESEARCH_DECISION_INVALID')
      save(runId, decision ?? 'unclassified', at)
    },
    fail(runId, code, at) {
      const reason = code === 'RESEARCH_STOPPED' ? 'stopped' : code === 'RESEARCH_DEADLINE' ? 'timeout' : 'failed'
      save(runId, reason, at)
    },
    summarize(pipeline, mode, hash, at) {
      const rows = recent.all(pipeline, mode, hash)
      if (!rows.length) return undefined
      const counts = { total: Math.min(rows.length, 100), more: rows.length > 100, noTrade: 0, insufficientData: 0,
        unclassified: 0, failed: 0, stopped: 0, timeout: 0, awaiting: 0, unknown: 0 }
      for (const { runId, status, deadline, outcome, proof } of rows.slice(0, 100)) {
        let key
        if (status === 'authorized') {
          if (proof === '') key = failureKeys.get(outcome)
          else if (outcome === null && deadline > at && canReceive(runId, proof, deadline, hash)) key = 'awaiting'
        } else if (['pending', 'acknowledged', 'dismissed'].includes(status)) {
          key = outcome === null ? 'unclassified' : resultKeys.get(outcome)
        }
        counts[key ?? 'unknown']++
      }
      return counts
    },
  })
}

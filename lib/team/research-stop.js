import { statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

// An operator veto is NOT a timer claim. Serialize the two writes in the
// same database, keeping the original claim (if any) and the draft history.
const exists = (db, name) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
const key = plan => [plan.taskId, plan.slotMs, plan.mode, plan.pipeline]
const stopped = (db, plan) => Boolean(db.prepare(`SELECT 1 FROM research_stop
  WHERE task_id=? AND slot_ms=? AND mode=? AND pipeline=?`).get(...key(plan)))
// A timer claim is global to the task + slot, not proof of a team or outcome.
const claimed = (db, plan) => Boolean(exists(db,'one_shot_claim') && db.prepare(
  'SELECT 1 FROM one_shot_claim WHERE task_id=? AND slot_ms=?').get(plan.taskId, plan.slotMs))

export function researchSlotRecord(dbPath, plan) {
  if (!statSync(dbPath, { throwIfNoEntry:false })) return null
  const db = new DatabaseSync(dbPath, { readOnly:true })
  try {
    db.exec('PRAGMA busy_timeout=0; BEGIN')
    if (exists(db,'research_stop') && stopped(db,plan)) return 'operator-stopped'
    return claimed(db,plan) ? 'duplicate' : null
  } finally { db.close() }
}

export function researchStopped(dbPath, plan) {
  return researchSlotRecord(dbPath, plan) === 'operator-stopped'
}

export function recordResearchStop(dbPath, plan, dispatching) {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA busy_timeout=0; PRAGMA synchronous=EXTRA')
    const { journal_mode: journal } = db.prepare('PRAGMA journal_mode').get()
    if (!['delete','truncate','persist','wal'].includes(journal)) throw new Error('RESEARCH_STOP_UNCONFIRMED')
    db.exec('BEGIN IMMEDIATE')
    // Never report that a worker in another Host process was stopped.
    if (claimed(db,plan) !== dispatching) throw new Error('RESEARCH_STOP_UNCONFIRMED')
    db.exec(`CREATE TABLE IF NOT EXISTS research_stop (
      task_id TEXT NOT NULL, slot_ms INTEGER NOT NULL, mode TEXT NOT NULL, pipeline TEXT NOT NULL,
      stopped_at INTEGER NOT NULL, dispatching INTEGER NOT NULL,
      PRIMARY KEY(task_id,slot_ms,mode,pipeline)) STRICT`)
    db.prepare('INSERT INTO research_stop VALUES(?,?,?,?,?,?)').run(...key(plan), Date.now(), Number(dispatching))
    if (!stopped(db,plan)) throw new Error('RESEARCH_STOP_UNCONFIRMED')
    db.exec('COMMIT')
  } finally { db.close() }
}

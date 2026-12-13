import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'

const MAX_DELAY_MS = 2_147_483_647
const MAX_LAG_MS = 30_000
const SCHEMA = `CREATE TABLE IF NOT EXISTS one_shot_claim (
  task_id TEXT NOT NULL,
  slot_ms INTEGER NOT NULL,
  claimed_at_ms INTEGER NOT NULL,
  PRIMARY KEY (task_id, slot_ms)
) STRICT`

function scheduleInProcess(delayMs, callback) {
  const timer = setTimeout(callback, Math.ceil(delayMs) + 1).unref()
  return () => clearTimeout(timer)
}

/**
 * One fixed task and UTC epoch-ms slot. Only the callback of the trusted timer
 * can claim it. Keep the claim file across restarts; never replay a lost slot.
 * Importing this module does not arm anything.
 */
export class TrustedOneShotTimer {
  #state = 'idle'
  #arm
  #cancel

  constructor({ dbPath, taskId, slotMs, maxLagMs, dispatch,
    now = Date.now, monotonicNow = () => performance.now(), schedule = scheduleInProcess }) {
    if (typeof dbPath !== 'string' || !dbPath.trim() || dbPath.includes('\0') ||
        dbPath === ':memory:' || dbPath.startsWith('file:') ||
        typeof taskId !== 'string' || !taskId.trim() || taskId.includes('\0') ||
        !Number.isSafeInteger(slotMs) || slotMs < 0 ||
        !Number.isSafeInteger(maxLagMs) || maxLagMs < 0 || maxLagMs > MAX_LAG_MS ||
        [dispatch, now, monotonicNow, schedule].some(fn => typeof fn !== 'function')) {
      throw new TypeError('Invalid one-shot timer configuration')
    }
    this.#arm = () => {
      const armedAt = now()
      const monotonicStart = monotonicNow()
      const delay = slotMs - armedAt
      if (!Number.isSafeInteger(armedAt) || !Number.isFinite(monotonicStart) || delay > MAX_DELAY_MS) {
        throw new RangeError('Invalid timer clock or delay')
      }
      if (delay < 0) {
        this.#state = 'stale'
        return
      }
      const eligible = (wall, mono) => Number.isSafeInteger(wall) && Number.isFinite(mono) &&
        wall >= slotMs && wall - slotMs <= maxLagMs &&
        mono - monotonicStart >= delay && mono - monotonicStart - delay <= maxLagMs
      this.#state = 'arming'
      this.#cancel = schedule(delay, () => {
        if (this.#state === 'arming') this.#state = 'failed'
        if (this.#state !== 'armed') return
        this.#state = 'claiming'
        this.#cancel = null
        try {
          const observed = now()
          if (!eligible(observed, monotonicNow())) {
            this.#state = 'stale'
            return
          }
          const db = new DatabaseSync(dbPath)
          let claimed
          try {
            db.exec('PRAGMA synchronous = EXTRA')
            db.exec('PRAGMA busy_timeout = 0')
            const { journal_mode: journal } = db.prepare('PRAGMA journal_mode').get()
            if (!['delete', 'truncate', 'persist', 'wal'].includes(journal)) throw new Error('SQLite journal mode is not durable')
            db.exec(SCHEMA)
            // Commit the claim before dispatch: any write, commit or close failure denies the attempt.
            claimed = db.prepare(`INSERT INTO one_shot_claim VALUES (?, ?, ?)
              ON CONFLICT(task_id, slot_ms) DO NOTHING`).run(taskId, slotMs, observed).changes === 1
          } finally {
            db.close()
          }
          if (!claimed) {
            this.#state = 'duplicate'
            return
          }
          if (!eligible(now(), monotonicNow())) {
            this.#state = 'stale'
            return
          }
          this.#state = 'dispatching'
          Promise.resolve(dispatch(Object.freeze({ taskId, slotMs }))).then(
            () => { this.#state = 'dispatched' },
            () => { this.#state = 'failed' },
          )
        } catch {
          this.#state = 'failed'
        }
      })
      if (this.#state === 'arming') this.#state = 'armed'
    }
  }

  get state() { return this.#state }

  arm() {
    if (this.#state !== 'idle') return false
    this.#state = 'arming'
    try { this.#arm() } catch { this.#state = 'failed' }
    return this.#state === 'armed'
  }

  /** Cancel before a claim; an already claimed slot remains consumed. */
  cancel() {
    if (this.#state !== 'idle' && this.#state !== 'armed') return false
    this.#state = 'cancelled'
    const cancel = this.#cancel
    this.#cancel = null
    if (typeof cancel === 'function') cancel()
    return true
  }
}

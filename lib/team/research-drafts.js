import { createHash, randomBytes } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { createResearchFeedback } from './research-feedback.js'
import { validateResearchPrints } from './research-model-transport.js'
import { types } from 'node:util'
import { RESEARCH_MODE_SOURCE } from './knowledge-references.js'

const modes = new Set(['paper', 'broker-paper'])
const pipelineId = /^PL\d{6,32}(?![\s\S])/u
const teamId = /^CR\d{6,32}(?![\s\S])/u
const symbolPattern = /^[A-Z0-9][A-Z0-9.-]{0,19}\.(?:HK|US|SH|SZ)(?![\s\S])/u
const runPattern = /^[a-zA-Z0-9._:-]{1,96}(?![\s\S])/u
const digest = text => createHash('sha256').update(text).digest('hex')
const deny = code => { throw Object.assign(new Error(code), { code }) }

function dataFields(value, keys, code) {
  if (!value || typeof value !== 'object' || types.isProxy(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Reflect.ownKeys(value).length !== keys.length) deny(code)
  return keys.map(key => {
    const d = Object.getOwnPropertyDescriptor(value, key)
    if (!d?.enumerable || !Object.hasOwn(d, 'value')) deny(code)
    return d.value
  })
}

const fields = ['pipeline', 'mode', 'team', 'scopeFingerprint', 'sourceRevision', 'knowledgeRevision', 'modeRevision']

// Derive the same scope after a clean Host restart. Do not include credentials,
// role tokens, in-memory epochs or order state. Durable revisions are checked
// independently in the caller's transaction. An applicable rule's expiration
// also changes the binding even if no one writes the knowledge database.
export function researchDraftBinding(pipeline, crew, references, at = Date.now()) {
  if (pipeline?.enabled !== true || pipeline.crewRequired !== true || crew?.enabled !== true ||
      crew.pipeline !== pipeline.id || !Number.isSafeInteger(at) || at < 0) return null
  const rules = references.map(row => [row.id, row.version, row.state, row.card?.expiresAt != null && at >= row.card.expiresAt])
  const scopeVersion = digest(JSON.stringify(['plugin-paper-v1', pipeline.updatedAt, crew.updatedAt, pipeline.pool,
    pipeline.currency, pipeline.caps, pipeline.capital, pipeline.direction, rules]))
  return { team: crew.id, scopeVersion, symbols: pipeline.symbols, references }
}

// Detached model input: only applicable, currently published structured rules.
// No source prose, titles, account facts or trade permissions. Refuse overflow
// rather than silently dropping a rule (including a potential denial).
function projectWorkerContext(symbols, references, at) {
  const rules = []
  for (const { id, version, state, card } of references) {
    if (state !== 'published') continue
    if (!card || typeof id !== 'string' || !/^K-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\s\S])/u.test(id) ||
        !Number.isSafeInteger(version) || version < 1 || (card.symbol !== null && !symbols.includes(card.symbol)) ||
        !['allow-proposal', 'deny'].includes(card.effect) ||
        (card.expiresAt !== null && (!Number.isSafeInteger(card.expiresAt) || card.expiresAt < 1))) deny('RESEARCH_CONTEXT_INVALID')
    if (card.expiresAt !== null && card.expiresAt <= at) continue
    if (!Array.isArray(card.conditions) || !card.conditions.length || card.conditions.length > 16 || rules.length >= 32) {
      deny('RESEARCH_CONTEXT_INVALID')
    }
    const seen = new Set()
    const conditions = Array.from(card.conditions, condition => {
      const { key, equals, maxAgeMs } = condition ?? {}
      if (typeof key !== 'string' || !/^[a-z][a-zA-Z0-9]{0,63}(?![\s\S])/u.test(key) || seen.has(key) ||
          typeof equals !== 'boolean' || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 || maxAgeMs > 86400000) deny('RESEARCH_CONTEXT_INVALID')
      seen.add(key)
      return Object.freeze({ key, equals, maxAgeMs })
    })
    rules.push(Object.freeze({ id, version, symbol: card.symbol, effect: card.effect, conditions: Object.freeze(conditions), expiresAt: card.expiresAt }))
  }
  const result = Object.freeze({ schema: 'longbridge-research-input-v1', symbols: Object.freeze(symbols),
    rules: Object.freeze(rules), factsAvailable: false, orderAuthority: false })
  if (Buffer.byteLength(JSON.stringify(result)) > 12288) deny('RESEARCH_CONTEXT_INVALID')
  return result
}

// Host-owned persistence only. Never expose grant issuance/recording as model
// tools. resolve must synchronously resolve eligibility from the trusted, single
// configuration writer. No order authority, timer registration or I/O callback.
export function createResearchDrafts(db, { resolve, now = Date.now, monotonicNow = () => performance.now() }) {
  // Prepare before migration so a missing upstream schema cannot create a
  // standalone, unfenced draft authority.
  const revisions = db.prepare(`WITH scope(pipeline) AS (VALUES (?))
    SELECT COALESCE(s.revision, 0) AS sourceRevision, COALESCE(s.pending, 0) AS pending,
      COALESCE(k.revision, 0) AS knowledgeRevision, COALESCE(m.revision, 0) AS modeRevision,
      COALESCE(m.pending, 0) AS modePending FROM scope
    LEFT JOIN research_source_revisions s ON s.pipeline = scope.pipeline
    LEFT JOIN knowledge_scope_revisions k ON k.pipeline = scope.pipeline
    LEFT JOIN research_source_revisions m ON m.pipeline = ?`)
  db.exec(`CREATE TABLE IF NOT EXISTS research_draft_runs (
    run_id TEXT PRIMARY KEY NOT NULL,
    pipeline TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('paper', 'broker-paper')),
    scope_hash TEXT NOT NULL, grant_hash TEXT, expires_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('authorized', 'pending', 'acknowledged', 'dismissed')),
    symbol TEXT, thesis TEXT, confidence REAL CHECK (confidence BETWEEN 0 AND 1),
    CHECK ((status = 'authorized' AND grant_hash IS NOT NULL AND symbol IS NULL AND thesis IS NULL AND confidence IS NULL)
       OR (status <> 'authorized' AND grant_hash IS NULL AND symbol IS NOT NULL AND thesis IS NOT NULL AND confidence IS NOT NULL))
  ) STRICT, WITHOUT ROWID`)
  // Pending drafts may be reviewed after reopen; an unspent worker grant may
  // not. The random instance key is only in the trusted Host process.
  const instanceKey = randomBytes(32).toString('hex')
  const grantHash = grant => digest(instanceKey + grant)
  // Local acceptance is an additional restriction, not a replacement for the
  // durable one-shot and revision checks. Never persist or retain a raw grant.
  const waiting = new Map()
  const insert = db.prepare(`INSERT INTO research_draft_runs
    (run_id, pipeline, mode, scope_hash, grant_hash, expires_at, status) VALUES (?, ?, ?, ?, ?, ?, 'authorized')
    ON CONFLICT (run_id) DO NOTHING`)
  const update = db.prepare(`UPDATE research_draft_runs SET status = 'pending', grant_hash = NULL, symbol = ?, thesis = ?, confidence = ?
    WHERE run_id = ? AND pipeline = ? AND mode = ? AND scope_hash = ? AND grant_hash = ? AND status = 'authorized'
      AND expires_at = ? AND expires_at > ?`)
  const feedback = createResearchFeedback(db, (runId, proof, deadline, hash) => {
    const local = waiting.get(runId)
    return local?.proof === proof && local.deadline === deadline && local.hash === hash
  })
  // Optional, historical evidence belongs to the same transaction as the
  // proven decision. Old drafts have no such row and remain unmodified.
  db.exec(`CREATE TABLE IF NOT EXISTS research_draft_tape (
    run_id TEXT PRIMARY KEY NOT NULL REFERENCES research_draft_runs(run_id),
    recorded_at INTEGER NOT NULL, prints TEXT NOT NULL CHECK (length(prints) <= 1024)
  ) STRICT, WITHOUT ROWID`)
  const saveTape = db.prepare('INSERT INTO research_draft_tape (run_id,recorded_at,prints) VALUES (?,?,?)')
  const loadTape = db.prepare('SELECT recorded_at,prints FROM research_draft_tape WHERE run_id = ?')
  // The legacy schema requires a non-null hash while status = authorized.
  // An empty tombstone cannot match any SHA-256 digest, even on a late reply.
  const burn = db.prepare(`UPDATE research_draft_runs SET grant_hash = ''
    WHERE run_id = ? AND pipeline = ? AND mode = ? AND scope_hash = ? AND grant_hash = ? AND status = 'authorized'`)
  const review = db.prepare(`UPDATE research_draft_runs SET status = ?
    WHERE run_id = ? AND pipeline = ? AND mode = ? AND scope_hash = ? AND status = 'pending'`)
  const pending = db.prepare(`SELECT run_id AS runId, symbol, thesis, confidence FROM research_draft_runs
    WHERE pipeline = ? AND mode = ? AND scope_hash = ? AND status = 'pending' ORDER BY expires_at, run_id LIMIT 51`)

  const atomic = fn => {
    if (db.isTransaction) deny('RESEARCH_TRANSACTION_ACTIVE')
    db.exec('BEGIN IMMEDIATE')
    try {
      const outcome = fn()
      db.exec('COMMIT')
      return outcome
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
  }
  function scope(pipeline, mode) {
    if (typeof pipeline !== 'string' || !pipelineId.test(pipeline) || !modes.has(mode)) deny('RESEARCH_SCOPE_INVALID')
    const { sourceRevision, knowledgeRevision, pending, modeRevision, modePending } = revisions.get(pipeline, RESEARCH_MODE_SOURCE)
    if (pending !== 0 || modePending !== 0 || [sourceRevision, knowledgeRevision, modeRevision]
        .some(revision => !Number.isSafeInteger(revision) || revision < 0)) deny('RESEARCH_SOURCE_UNAVAILABLE')
    const at = timestamp()
    const current = resolve(pipeline, mode, at)
    if (!current || typeof current.team !== 'string' || !teamId.test(current.team) || typeof current.scopeVersion !== 'string' ||
        !current.scopeVersion || current.scopeVersion.length > 256 || !current.scopeVersion.isWellFormed() ||
        !Array.isArray(current.symbols) || !current.symbols.length || current.symbols.length > 200 ||
        current.symbols.some(symbol => typeof symbol !== 'string' || !symbolPattern.test(symbol))) deny('RESEARCH_SCOPE_UNAVAILABLE')
    const symbols = [...new Set(current.symbols)].sort()
    if (symbols.includes(undefined)) deny('RESEARCH_SCOPE_UNAVAILABLE')
    const scopeFingerprint = digest(JSON.stringify([current.scopeVersion, symbols]))
    return { snapshot: Object.freeze({ pipeline, mode, team: current.team, scopeFingerprint, sourceRevision, knowledgeRevision, modeRevision }), symbols, references: current.references, at }
  }
  function check(values) {
    const current = scope(values[0], values[1])
    const actual = fields.map(key => current.snapshot[key])
    if (actual.some((value, index) => value !== values[index])) deny('RESEARCH_SCOPE_CHANGED')
    return { hash: digest(JSON.stringify(actual)), ...current }
  }
  function clock() {
    const at = now()
    const elapsed = monotonicNow()
    if (!Number.isSafeInteger(at) || at < 0 || !Number.isFinite(elapsed)) {
      waiting.clear()
      deny('RESEARCH_TIME_INVALID')
    }
    // A later clock correction cannot revive an observed expiry. Prune on
    // reads as well as writes, without changing any other Host's database.
    for (const [id, run] of waiting) {
      if (at < run.start || at >= run.deadline || elapsed < run.elapsed || elapsed - run.elapsed >= run.deadline - run.start) {
        waiting.delete(id)
      }
    }
    return { at, elapsed }
  }
  const timestamp = () => clock().at
  function validateRun(runId) {
    if (typeof runId !== 'string' || !runPattern.test(runId)) deny('RESEARCH_RUN_INVALID')
  }

  return Object.freeze({
    capture(pipeline, mode) {
      return atomic(() => scope(pipeline, mode).snapshot)
    },
    workerContext(expected) {
      const values = dataFields(expected, fields, 'RESEARCH_SCOPE_INVALID')
      return atomic(() => {
        const { symbols, references, at } = check(values)
        if (references === undefined) return undefined // Standalone authority fixtures have no knowledge projection.
        if (!Array.isArray(references)) deny('RESEARCH_CONTEXT_INVALID')
        return projectWorkerContext(symbols, references, at)
      })
    },
    authorize(expected, runId, expiresAt) {
      validateRun(runId)
      if (!Number.isSafeInteger(expiresAt)) deny('RESEARCH_EXPIRY_INVALID')
      const values = dataFields(expected, fields, 'RESEARCH_SCOPE_INVALID')
      const grant = randomBytes(32).toString('hex')
      const proof = grantHash(grant)
      const local = atomic(() => {
        const { hash, references, at:captured } = check(values)
        // Cap the durable deadline and local monotonic budget together. A
        // clock correction must not revive a receiver after rule expiry.
        let deadline = expiresAt
        for (const row of references ?? []) {
          const expiry = row.card?.expiresAt
          if (row.state === 'published' && Number.isSafeInteger(expiry) && expiry > captured) deadline = Math.min(deadline, expiry)
        }
        const { at, elapsed } = clock()
        if (at < captured || expiresAt - at > 180_000 || deadline <= at) deny('RESEARCH_EXPIRY_INVALID')
        if (insert.run(runId, values[0], values[1], hash, proof, deadline).changes !== 1) deny('RESEARCH_RUN_EXISTS')
        return { proof, hash, values, start:at, elapsed, deadline }
      })
      waiting.set(runId, local)
      return grant
    },
    abandon(expected, runId, grant, code) {
      validateRun(runId)
      if (typeof grant !== 'string' || !/^[0-9a-f]{64}$/u.test(grant)) deny('RESEARCH_GRANT_INVALID')
      const values = dataFields(expected, fields, 'RESEARCH_SCOPE_INVALID')
      // Even if BEGIN or the failure log fails, the original receiver has
      // stopped. Still permit a timeout tombstone after the deadline.
      const proof = grantHash(grant), local = waiting.get(runId)
      if (local?.proof === proof && local.values.every((v, i) => values[i] === v)) waiting.delete(runId)
      return atomic(() => {
        const { hash } = check(values)
        if (burn.run(runId, values[0], values[1], hash, proof).changes !== 1) deny('RESEARCH_GRANT_UNAVAILABLE')
        feedback.fail(runId, code, timestamp())
      })
    },
    record(expected, runId, grant, draft, decision, tape) {
      validateRun(runId)
      if (typeof grant !== 'string' || grant.length !== 64 || !/^[0-9a-f]+$/u.test(grant)) deny('RESEARCH_GRANT_INVALID')
      const values = dataFields(expected, fields, 'RESEARCH_SCOPE_INVALID')
      const [symbol, thesis, confidence] = dataFields(draft, ['symbol', 'thesis', 'confidence'], 'RESEARCH_DRAFT_INVALID')
      if (typeof symbol !== 'string' || !symbolPattern.test(symbol) || typeof thesis !== 'string' || !thesis.trim() ||
          !thesis.isWellFormed() || Buffer.byteLength(thesis) > 2048 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(thesis) ||
          !Number.isFinite(confidence) || confidence < 0 || confidence > 1) deny('RESEARCH_DRAFT_INVALID')
      const result = atomic(() => {
        const { hash, symbols } = check(values)
        if (!symbols.includes(symbol)) deny('RESEARCH_SYMBOL_UNAVAILABLE')
        const at = timestamp()
        const local = waiting.get(runId), proof = grantHash(grant)
        if (!local || local.proof !== proof || local.hash !== hash ||
            update.run(symbol, thesis, confidence, runId, values[0], values[1], hash, proof, local.deadline, at).changes !== 1) {
          deny('RESEARCH_GRANT_UNAVAILABLE')
        }
        feedback.complete(runId, decision, at)
        if (tape !== undefined) {
          if (!decision || symbols.length !== 1 || confidence > 0.25) deny('RESEARCH_TAPE_UNAVAILABLE')
          const prints = validateResearchPrints(tape, symbol, at)
          if (saveTape.run(runId, at, JSON.stringify(prints)).changes !== 1) deny('RESEARCH_TAPE_UNAVAILABLE')
        }
        return Object.freeze({ runId, status: 'pending' })
      })
      waiting.delete(runId)
      return result
    },
    list(pipeline, mode) {
      return atomic(() => {
        const { snapshot } = scope(pipeline, mode)
        const hash = digest(JSON.stringify(fields.map(key => snapshot[key])))
        const rows = pending.all(pipeline, mode, hash)
        const summary = feedback.summarize(pipeline, mode, hash, timestamp())
        const drafts = rows.slice(0, 50).map(row => {
          const old = loadTape.get(row.runId)
          if (!old) return row
          const prints = validateResearchPrints(JSON.parse(old.prints), row.symbol, old.recorded_at)
          return { ...row, historicalTape: prints }
        })
        const result = { drafts, more: rows.length > 50, feedback: summary?.feedback ?? null }
        if (summary) result.feedbackWeeks = summary.feedbackWeeks
        return result
      })
    },
    review(expected, runId, action) {
      validateRun(runId)
      const status = action === 'acknowledge' ? 'acknowledged' : action === 'dismiss' ? 'dismissed' : null
      if (!status) deny('RESEARCH_REVIEW_INVALID')
      const values = dataFields(expected, fields, 'RESEARCH_SCOPE_INVALID')
      return atomic(() => {
        const { hash } = check(values)
        if (review.run(status, runId, values[0], values[1], hash).changes !== 1) deny('RESEARCH_DRAFT_UNAVAILABLE')
        return Object.freeze({ runId, status })
      })
    },
  })
}

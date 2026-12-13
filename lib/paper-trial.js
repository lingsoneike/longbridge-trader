// A separate, retrospective calibration experiment. No imports from trading,
// no ledger writes, and no route from these parameters to currentModel().
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { paperEvaluation } from './paper-evaluation.js'
import { applyModel, revertModel, defaultLearningState, evaluateLearning, evaluateModel,
  normalizeSample, clampModel, MAX_SAMPLES, TRAIN_RATIO } from './learning.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const deny = code => { throw Object.assign(new Error(code), { code }) }
const validTrial = state => state && state.version === 1 && Number.isSafeInteger(state.generation) &&
  state.generation > 0 && state.model?.generation === state.generation &&
  isDeepStrictEqual(clampModel(state.model).model, state.model) && state.history?.at(-1)?.generation === state.generation &&
  isDeepStrictEqual(state.history.at(-1).to, state.model) && Array.isArray(state.holdoutSeen) && !state.samples?.length

// Only one complete long entry and one exit. Split exits, shorts, mixed books
// and ambiguous entries cannot vote. Reconstruct net outcome from both fills;
// a thesis, manual annotation or missing order never supplies the label.
function outcomes(paper, at) {
  const check = paperEvaluation(paper, { now: at })
  if (!check.available && check.code !== 'EMPTY') return null
  if (check.byCurrency?.some(row => !row.available && row.code !== 'EMPTY')) return null
  const fills = paper.state.orders.filter(x => x.status === 'Filled').sort((a,b) => Date.parse(a.filledAt)-Date.parse(b.filledAt))
  const held = new Map(), samples = []
  let excluded = 0
  for (const fill of fills) {
    let entry = held.get(fill.symbol)
    if (!entry) {
      held.set(fill.symbol, { first:fill, qty:fill.quantity, side:fill.side, count:1 })
      continue
    }
    entry.count++
    entry.qty += fill.side === entry.side ? fill.quantity : -fill.quantity
    if (entry.qty !== 0) continue
    held.delete(fill.symbol)
    const buy = entry.first, opened = Date.parse(buy.createdAt), closed = Date.parse(fill.filledAt)
    const snapshot = buy.evidenceSnapshot
    if (entry.count !== 2 || entry.side !== 'Buy' || fill.side !== 'Sell' ||
        !(Date.parse(buy.filledAt) < closed) || !(buy.claimedConfidence > 0 && buy.claimedConfidence <= 1) ||
        !Number.isFinite(buy.claimedConfidence) || !Array.isArray(snapshot) || !snapshot.length ||
        snapshot.some(e => !e || !Number.isFinite(e.freshness) || e.freshness <= 0 || e.freshness > 1)) { excluded++; continue }
    const amount = x => x.filledNotional ?? x.notional
    const fee = x => x.feesTotal ?? x.fees.total
    const pnl = amount(fill) - amount(buy) - fee(buy) - fee(fill)
    if (!Number.isFinite(pnl) || !Number.isFinite(fill.realizedPnl) || Math.abs(pnl-fill.realizedPnl) > 1e-5) { excluded++; continue }
    const row = normalizeSample({ source:'trade', ref:fill.id, at:closed, symbol:fill.symbol, snapshot,
      claimed:buy.claimedConfidence, win:pnl > 0, pnl })
    samples.push({ ...row, opened })
  }
  return { samples:samples.slice(-MAX_SAMPLES), excluded, older:Math.max(0,samples.length-MAX_SAMPLES) }
}

function read(db, scope) {
  if (!db) return defaultLearningState()
  const row = db.prepare('SELECT body,checksum FROM paper_trial WHERE scope=?').get(scope)
  if (!row) return defaultLearningState()
  const state = JSON.parse(row.body)
  if (digest([scope,state]) !== row.checksum || !validTrial(state)) deny('TRIAL_STORAGE')
  return state
}
function storage(file, write, fn) {
  let db
  try {
    if (!write && !existsSync(file)) return fn(null)
    db = new DatabaseSync(file, { readOnly: !write })
    db.exec('PRAGMA trusted_schema=OFF')
    if (write) db.exec(`PRAGMA synchronous=EXTRA; BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS paper_trial(scope TEXT PRIMARY KEY,body TEXT NOT NULL,checksum TEXT NOT NULL) STRICT`)
    const result = fn(db)
    if (write) db.exec('COMMIT')
    return result
  } catch (err) {
    if (err.code === 'TRIAL_CHANGED') throw err
    deny('TRIAL_STORAGE')
  } finally { db?.close() }
}
const params = model => ({ span:model.capSpan, second:model.weights[1], third:model.weights[2] })
export function createPaperTrial({ file, paper, scope, now = Date.now }) {
  let pending
  function capture() {
    const active = scope()
    if (active.mode !== 'paper' || active.locked !== true) deny('TRIAL_SCOPE')
    return { epoch:active.epoch, id:digest(['paper-trial-v1',paper.state.createdAt]) }
  }
  function inspect(operator = false) {
    if (operator) pending = null
    const context = capture(), at = now()
    const state = storage(file,false,db => read(db,context.id))
    const rows = outcomes(paper, at)
    const tip = state.history.at(-1)
    const summary = { mode:'paper', trialOnly:true, generation:state.generation, last:tip?.action ?? null,
      updatedAt:tip?.at ?? null, parameters:params(state.model), samples:rows?.samples.length ?? null,
      excluded:rows?.excluded ?? null, older:rows?.older ?? null, code:'LEDGER', canApply:false, canRevert:false }
    const rollback = structuredClone(state)
    if (revertModel(rollback,{now:at}).ok) {
      summary.canRevert = true
      summary.previous = params(rollback.model)
    }
    let assessment
    if (rows) {
      const { samples } = rows
      const split = Math.floor(samples.length * TRAIN_RATIO)
      const cutoff = Math.max(tip?.at ?? 0, samples[split-1]?.at ?? 0)
      // New validation decisions must be later than the training outcomes and
      // the last approved change. No historical look-ahead after a rollback.
      const overlap = samples.slice(split).some(x => x.opened <= cutoff)
      const later = tip ? samples.filter(s => s.opened > tip.at) : []
      if (tip) summary.followUp = { n:later.length, before:evaluateModel(later,tip.from).brier, after:evaluateModel(later,state.model).brier }
      assessment = evaluateLearning(samples,{current:state.model,consumedHoldout:state.holdoutSeen,now:at})
      summary.code = assessment.code || (overlap ? 'OVERLAP' : assessment.ok ? 'READY' : 'NO_IMPROVEMENT')
      if (assessment.candidate && !overlap) {
        summary.validation = { n:assessment.holdout.n, before:assessment.holdout.before.brier, after:assessment.holdout.after.brier }
        summary.candidate = params(assessment.candidate)
        summary.canApply = assessment.ok
      }
    }
    if (operator && (summary.canApply || summary.canRevert)) {
      const token = randomUUID()
      pending = { token, at, context, version:digest(state), rows:digest(rows), assessment,
        apply:summary.canApply, revert:summary.canRevert }
      return { ...summary, token, expiresAt:at+120000 }
    }
    return summary
  }
  function commit({ token, change, confirm }) {
    const context = capture(), ticket = pending, at = now()
    if (!ticket || ticket.token !== token || !['apply','revert'].includes(change) || !ticket[change] ||
        confirm !== (change === 'apply' ? 'APPLY_PAPER_TRIAL' : 'REVERT_PAPER_TRIAL')) deny('TRIAL_CONFIRM')
    pending = null
    if (!isDeepStrictEqual(ticket.context,context) || at < ticket.at || at >= ticket.at+120000) deny('TRIAL_CHANGED')
    const rows = outcomes(paper,at)
    if (ticket.rows !== digest(rows)) deny('TRIAL_CHANGED')
    return storage(file,true,db => {
      const state = read(db,context.id)
      if (digest(state) !== ticket.version) deny('TRIAL_CHANGED')
      state.samples = rows?.samples ?? []
      const result = change === 'apply' ? applyModel(state,ticket.assessment,{now:at}) : revertModel(state,{now:at})
      state.samples = []
      if (!result.ok || !validTrial(state)) deny('TRIAL_CHANGED')
      db.prepare('INSERT OR REPLACE INTO paper_trial(scope,body,checksum) VALUES(?,?,?)')
        .run(context.id,JSON.stringify(state),digest([context.id,state]))
      return { mode:'paper', trialOnly:true, generation:state.generation, change }
    })
  }
  return { inspect, commit, invalidate() { pending = null } }
}

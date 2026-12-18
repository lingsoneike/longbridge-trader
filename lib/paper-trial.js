// A separate, retrospective calibration experiment. No imports from trading,
// no ledger writes, and no route from these parameters to currentModel().
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { paperEvaluation } from './paper-evaluation.js'
import { applyModel, revertModel, defaultLearningState, evaluateLearning, evaluateModel,
  normalizeSample, clampModel, MAX_SAMPLES, TRAIN_RATIO, TIER_IDS, MIN_SAMPLES, MIN_HOLDOUT } from './learning.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const deny = code => { throw Object.assign(new Error(code), { code }) }
const validTrial = state => state && state.version === 1 && Number.isSafeInteger(state.generation) &&
  state.generation > 0 && state.model?.generation === state.generation &&
  isDeepStrictEqual(clampModel(state.model).model, state.model) && state.history?.at(-1)?.generation === state.generation &&
  isDeepStrictEqual(state.history.at(-1).to, state.model) && Array.isArray(state.holdoutSeen) && !state.samples?.length

// Check the frozen input before normalizeSample can invent defaults, collapse
// sites or drop a malformed item. Do not fetch the underlying documents again.
function evidenceProblem(snapshot) {
  if (!Array.isArray(snapshot) || !snapshot.length || snapshot.length > 6) return 'evidence'
  const seen = new Set()
  for (const item of snapshot) {
    if (!item || !TIER_IDS.includes(item.tier) || typeof item.verified !== 'boolean' ||
        !['bullish','bearish','neutral'].includes(item.direction) ||
        !Number.isFinite(item.freshness) || item.freshness < 0.05 || item.freshness > 1 ||
        typeof item.site !== 'string' || !item.site || item.site.length > 80 || /\s/.test(item.site) ||
        seen.has(item.site.toLowerCase())) return 'evidence'
    seen.add(item.site.toLowerCase())
  }
  return snapshot.some(item => item.verified) ? null : 'unverified'
}

// A same-symbol batch has no observable intermediate position. In particular,
// a sale and a new buy on the same tick must not create two independent votes.
function* cycles(fills) {
  const held = new Map()
  for (let i = 0; i < fills.length;) {
    const at = Date.parse(fills[i].filledAt), touched = new Set()
    while (i < fills.length && Date.parse(fills[i].filledAt) === at) {
      const fill = fills[i++], symbol = fill.symbol
      const entry = held.get(symbol) ?? { first:fill, qty:0, count:0, tied:false }
      if (touched.has(symbol)) entry.tied = true
      touched.add(symbol)
      entry.count++
      entry.qty += fill.side === 'Buy' ? fill.quantity : -fill.quantity
      entry.last = fill
      held.set(symbol, entry)
    }
    for (const symbol of touched) {
      const entry = held.get(symbol)
      if (entry.qty !== 0) continue
      held.delete(symbol)
      yield entry
    }
  }
  yield* held.values()
}

// Only one complete long entry and one exit. Split exits, shorts, mixed books
// and ambiguous entries cannot vote. Reconstruct net outcome from both fills;
// a thesis, manual annotation or missing order never supplies the label.
function filledOrders(paper) {
  return paper.state.orders.filter(x => x.status === 'Filled')
    .sort((a,b) => Date.parse(a.filledAt) - Date.parse(b.filledAt))
}
function outcomes(paper, check) {
  if (!check.available && check.code !== 'EMPTY') return null
  if (check.byCurrency?.some(row => !row.available && row.code !== 'EMPTY')) return null
  const fills = filledOrders(paper)
  const samples = [], reasons = { timing:0, structure:0, confidence:0, evidence:0, unverified:0, mismatch:0, flat:0 }
  let open = 0
  for (const entry of cycles(fills)) {
    if (entry.qty !== 0) { open++; continue }
    if (entry.tied) { reasons.timing++; continue }
    const buy = entry.first, fill = entry.last, opened = Date.parse(buy.createdAt), closed = Date.parse(fill.filledAt)
    if (entry.count !== 2 || buy.side !== 'Buy' || fill.side !== 'Sell') { reasons.structure++; continue }
    if (Date.parse(fill.createdAt) < Date.parse(buy.filledAt)) { reasons.timing++; continue }
    if (!Number.isFinite(buy.claimedConfidence) || buy.claimedConfidence <= 0 || buy.claimedConfidence > 1 ||
        Math.round(buy.claimedConfidence * 10000) === 0) { reasons.confidence++; continue }
    const snapshot = buy.evidenceSnapshot
    const issue = evidenceProblem(snapshot)
    if (issue) { reasons[issue]++; continue }
    const amount = x => x.filledNotional ?? x.notional
    const fee = x => x.feesTotal ?? x.fees.total
    const pnl = amount(fill) - amount(buy) - fee(buy) - fee(fill)
    if (buy.realizedPnl !== 0 || !Number.isFinite(pnl) || !Number.isFinite(fill.realizedPnl) ||
        Math.abs(pnl-fill.realizedPnl) > 1e-5) { reasons.mismatch++; continue }
    if (Math.abs(pnl) <= 1e-8 && Math.abs(fill.realizedPnl) <= 1e-8) { reasons.flat++; continue }
    if (Math.sign(pnl) !== Math.sign(fill.realizedPnl) || Math.min(Math.abs(pnl),Math.abs(fill.realizedPnl)) <= 1e-8) {
      reasons.mismatch++; continue
    }
    const row = normalizeSample({ source:'trade', ref:fill.id, at:closed, symbol:fill.symbol, snapshot,
      claimed:buy.claimedConfidence, win:pnl > 0, pnl })
    samples.push({ ...row, opened })
  }
  // Raw execution order is an input to confirmation, not a vote. After every
  // validity rule has kept or removed a complete trade, order the survivors by
  // close time and then by the full sell-order ID (ASCII, not numeric suffix).
  // This is a new array: the fills and their original order stay intact.
  samples.sort((a,b) => a.at - b.at || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0))
  return { samples:samples.slice(-MAX_SAMPLES), excluded:Object.values(reasons).reduce((n,v)=>n+v,0),
    reasons, open, older:Math.max(0,samples.length-MAX_SAMPLES), inputDigest:digest(fills) }
}
// When evaluation is unavailable, completed fills are still the frozen input
// behind a rollback approval. Normal reports keep using their rows digest.
function bindingDigest(paper, rows) {
  return digest(rows === null ? filledOrders(paper) : rows)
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
    // Expiry can abort even the first write. Leave a readable empty schema,
    // never an empty file which read-only inspection would mistake for damage.
    if (write) db.exec(`PRAGMA synchronous=EXTRA;
      CREATE TABLE IF NOT EXISTS paper_trial(scope TEXT PRIMARY KEY,body TEXT NOT NULL,checksum TEXT NOT NULL) STRICT;
      BEGIN IMMEDIATE`)
    const result = fn(db)
    if (write) db.exec('COMMIT')
    return result
  } catch (err) {
    if (db?.isTransaction) db.exec('ROLLBACK')
    if (err.code === 'TRIAL_CHANGED') throw err
    deny('TRIAL_STORAGE')
  } finally { db?.close() }
}
const params = model => ({ span:model.capSpan, second:model.weights[1], third:model.weights[2] })
const lifetime = 120_000
// The preview start never moves. Track both high-water marks separately so
// a read cannot renew the deadline or hide a later backwards clock step.
function advance(window, { at, mono }) {
  if (at < window.lastAt || mono < window.lastMono || at - window.at >= lifetime || mono - window.mono >= lifetime) return false
  window.lastAt = at
  window.lastMono = mono
  return true
}
// Weekly follow-up is derived on every read from the same cohort as `followUp`
// and is never persisted. A round belongs to the Beijing natural week (Monday
// 00:00 +08) of its Buy creation time: not its creation stamp for the trial,
// not either fill, and not the close. The displayed window ends with the week
// containing the read; the passage of time alone never deletes retained
// samples, so a frozen ledger simply ages old weeks into `prior` while the
// overall follow-up stays untouched.
const FOLLOW_UP_WEEKS = 8
const followUpDay = at => Math.floor((at + 28800000) / 86400000)
const followUpMonday = day => day - (((day + 3) % 7) + 7) % 7
const followUpDate = day => {
  const iso = new Date(day * 86400000).toISOString()
  // A Monday outside years 0000–9999 has an expanded ISO year; slicing it
  // would print a plausible-looking but false YYYY-MM-DD label.
  if (!/^\d{4}-\d{2}-\d{2}T/.test(iso)) deny('TRIAL_CHANGED')
  return iso.slice(0, 10)
}
function weeklyFollowUp(later, tip, model, at) {
  const current = followUpMonday(followUpDay(at))
  const start = current - 7 * (FOLLOW_UP_WEEKS - 1)
  const changed = followUpMonday(followUpDay(tip.at))
  const weeks = Array.from({ length: FOLLOW_UP_WEEKS }, (_, i) => {
    const monday = start + i * 7
    return { monday:followUpDate(monday), current:i === FOLLOW_UP_WEEKS - 1,
      phase:monday < changed ? 'before' : monday === changed ? 'change' : 'after',
      n:0, decisionDays:0, symbols:0, before:null, after:null }
  })
  const buckets = weeks.map(() => ({ rows:[], days:new Set(), symbols:new Set() }))
  let prior = 0, weeksWithSamples = 0
  for (const row of later) {
    const day = followUpDay(row.opened)
    const bucket = buckets[(followUpMonday(day) - start) / 7]
    if (!bucket) { prior += 1; continue }
    bucket.rows.push(row)
    bucket.days.add(day)
    bucket.symbols.add(row.symbol)
  }
  for (let i = 0; i < weeks.length; i += 1) {
    const { rows, days, symbols } = buckets[i]
    if (!rows.length) continue
    weeksWithSamples += 1
    Object.assign(weeks[i], { n:rows.length, decisionDays:days.size, symbols:symbols.size,
      before:evaluateModel(rows, tip.from).brier, after:evaluateModel(rows, model).brier })
  }
  return { weeks, prior, weeksWithSamples }
}
// The retained cohort's decision weeks under the same global end-order split
// and cutoff as `quality`. This is a read-time projection, never stored.
function sampleCoverage(samples, split, cutoff, at) {
  const current = followUpMonday(followUpDay(at))
  const start = current - 7 * (FOLLOW_UP_WEEKS - 1)
  const weeks = Array.from({ length: FOLLOW_UP_WEEKS }, (_, i) => ({
    monday: followUpDate(start + i * 7), current: i === FOLLOW_UP_WEEKS - 1,
    n: 0, training: 0, reserved: 0, overlaps: 0,
  }))
  const prior = { n: 0, training: 0, reserved: 0, overlaps: 0 }
  for (let i = 0; i < samples.length; i += 1) {
    const row = samples[i]
    const offset = (followUpMonday(followUpDay(row.opened)) - start) / 7
    // A verified ledger was checked against the same clock. Never fold an
    // impossible later-than-current week into the earlier bucket.
    if (!Number.isInteger(offset) || offset >= FOLLOW_UP_WEEKS) deny('TRIAL_CHANGED')
    const bucket = offset < 0 ? prior : weeks[offset]
    bucket.n += 1
    if (i < split) bucket.training += 1
    else {
      bucket.reserved += 1
      if (row.opened <= cutoff) bucket.overlaps += 1
    }
  }
  return { weeks, prior, weeksWithSamples: weeks.filter(week => week.n > 0).length }
}
export function createPaperTrial({ file, paper, scope, now = Date.now, monotonicNow = () => performance.now() }) {
  let pending
  function clock() {
    let at, mono
    try { at = now(); mono = monotonicNow() } catch { pending = null; deny('TRIAL_CHANGED') }
    if (!Number.isSafeInteger(at) || at < 0 || at > 8640000000000000 - lifetime || !Number.isFinite(mono) || mono < 0) {
      pending = null
      deny('TRIAL_CHANGED')
    }
    const reading = { at, mono }
    if (pending && !advance(pending.window, reading)) pending = null
    return reading
  }
  function recheck(window) {
    if (!advance(window,clock())) deny('TRIAL_CHANGED')
  }
  function capture() {
    const active = scope()
    if (active.mode !== 'paper' || active.locked !== true) deny('TRIAL_SCOPE')
    return { epoch:active.epoch, id:digest(['paper-trial-v1',paper.state.createdAt]) }
  }
  function inspect(operator = false) {
    if (operator) pending = null
    try {
      return inspectCurrent(operator)
    } catch (err) {
      // A completed read-check can no longer vouch for the old authorization.
      // Keep the original failure (scope, storage, rebuilding or assessment).
      pending = null
      throw err
    }
  }
  function inspectCurrent(operator) {
    const context = capture(), { at, mono } = clock()
    const state = storage(file,false,db => read(db,context.id))
    const tip = state.history.at(-1)
    if (tip && (!Number.isSafeInteger(tip.at) || tip.at < 0 || tip.at > at || tip.at !== state.model.updatedAt)) {
      pending = null
      deny('TRIAL_CHANGED')
    }
    const check = paperEvaluation(paper, { now: at })
    const invalid = check.code === 'DIVERGED' || check.code === 'LEDGER'
    if (invalid) pending = null
    const rows = outcomes(paper, check)
    const summary = { mode:'paper', trialOnly:true, generation:state.generation, last:tip?.action ?? null,
      updatedAt:tip?.at ?? null, parameters:params(state.model), samples:rows?.samples.length ?? null,
      excluded:rows?.excluded ?? null, older:rows?.older ?? null, code:'LEDGER', canApply:false, canRevert:false }
    const rollback = structuredClone(state)
    if (!invalid && revertModel(rollback,{now:at}).ok) {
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
      const reserved = samples.slice(split), overlaps = reserved.filter(x => x.opened <= cutoff).length
      const overlap = overlaps > 0
      summary.quality = { reasons:rows.reasons, open:rows.open, training:split, reserved:reserved.length, overlaps,
        minTraining:MIN_SAMPLES, minFresh:MIN_HOLDOUT, symbols:new Set(samples.map(x => x.symbol)).size,
        decisionDays:new Set(samples.map(x => Math.floor((x.opened + 28800000) / 86400000))).size }
      summary.sampleCoverage = sampleCoverage(samples, split, cutoff, at)
      const later = tip ? samples.filter(s => s.opened > tip.at) : []
      if (tip) {
        summary.followUp = { n:later.length, before:evaluateModel(later,tip.from).brier, after:evaluateModel(later,state.model).brier }
        summary.followUpWeeks = weeklyFollowUp(later, tip, state.model, at)
      }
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
      const ticket = { token, window:{at,mono,lastAt:at,lastMono:mono}, context, version:digest(state), rows:bindingDigest(paper, rows), assessment,
        apply:summary.canApply, revert:summary.canRevert }
      recheck(ticket.window)
      pending = ticket
      return { ...summary, token, expiresAt:at+lifetime }
    }
    if (pending) {
      // Ordinary reads only clear an authorization whose saved basis differs
      // from what this check actually observed. They never renew or reissue it.
      if (!isDeepStrictEqual(pending.context, context) || pending.version !== digest(state) ||
          pending.rows !== bindingDigest(paper, rows)) pending = null
      else clock()
    }
    return summary
  }
  function commit({ token, change, confirm }) {
    const context = capture(), ticket = pending
    const { at } = clock()
    if (!ticket || ticket.token !== token || !['apply','revert'].includes(change) || !ticket[change] ||
        confirm !== (change === 'apply' ? 'APPLY_PAPER_TRIAL' : 'REVERT_PAPER_TRIAL')) deny('TRIAL_CONFIRM')
    const expired = pending !== ticket
    pending = null
    if (expired || !isDeepStrictEqual(ticket.context,context)) deny('TRIAL_CHANGED')
    const check = paperEvaluation(paper, { now: at })
    if (check.code === 'DIVERGED' || check.code === 'LEDGER') deny('TRIAL_CHANGED')
    const rows = outcomes(paper,check)
    if (ticket.rows !== bindingDigest(paper, rows)) deny('TRIAL_CHANGED')
    recheck(ticket.window)
    return storage(file,true,db => {
      const state = read(db,context.id)
      if (digest(state) !== ticket.version) deny('TRIAL_CHANGED')
      state.samples = rows?.samples ?? []
      const result = change === 'apply' ? applyModel(state,ticket.assessment,{now:at}) : revertModel(state,{now:at})
      state.samples = []
      if (!result.ok || !validTrial(state)) deny('TRIAL_CHANGED')
      db.prepare('INSERT OR REPLACE INTO paper_trial(scope,body,checksum) VALUES(?,?,?)')
        .run(context.id,JSON.stringify(state),digest([context.id,state]))
      recheck(ticket.window) // still inside the transaction, before COMMIT
      return { mode:'paper', trialOnly:true, generation:state.generation, change }
    })
  }
  return { inspect, commit, invalidate() { pending = null } }
}

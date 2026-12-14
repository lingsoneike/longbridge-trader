// Forecast ledger: a claim about the future, written down, then scored against
// what actually happened. This is what keeps "confidence" honest — an agent that
// is wrong 60% of the time cannot keep assigning itself 0.9.
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { calibrationDelta } from './evidence.js'

let tmpCounter = 0

export const MAX_FORECASTS = 200
export const MAX_HORIZON_DAYS = 365
export const SIDEWAYS_BAND = 0.05
// One open call per (symbol, direction) inside this window; a re-typed opinion is
// not a second piece of evidence.
export const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000
// Directional calls need a move bigger than this to count as right/wrong.
const FLAT_BAND = 0.001
// A forecast settled months after its horizon is no longer evidence about the
// call; accepting it lets a caller wait for a favourable price and grade then.
export const MAX_SETTLE_LATE_MS = 30 * 24 * 60 * 60 * 1000
export const ROLE_IDS = ['short', 'long', 'allocator']

export function defaultForecastState() {
  return { version: 1, seq: 0, items: [] }
}

export function loadForecasts(file) {
  try {
    if (!existsSync(file)) return { file, state: defaultForecastState(), recovered: null, missing: true }
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || !Array.isArray(raw.items)) throw new Error('bad shape')
    return { file, state: { version: 1, seq: Number(raw.seq) || 0, items: raw.items }, recovered: null }
  } catch {
    const recovered = `${file}.corrupt-${Date.now()}`
    try {
      renameSync(file, recovered)
    } catch {
      // fall through to a clean state
    }
    return { file, state: defaultForecastState(), recovered }
  }
}

export function saveForecasts(file, state) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
    renameSync(tmp, file)
    return true
  } catch {
    return false
  }
}

export function createForecast(state, input) {
  const symbol = input.symbol ? String(input.symbol).trim().toUpperCase() : null
  const role = String(input.role || 'allocator').toLowerCase()
  const direction = String(input.direction || '').toLowerCase()
  const confidence = Number(input.confidence)
  const horizon = Number(input.horizonDays)

  if (!symbol) return { ok: false, code: 'SYMBOL_REQUIRED', message: '预判必须绑定一个标的，否则无法结算。' }
  if (!ROLE_IDS.includes(role)) return { ok: false, code: 'BAD_ROLE', message: `role 只能是 ${ROLE_IDS.join(' / ')}。` }
  if (!['up', 'down', 'sideways'].includes(direction)) {
    return { ok: false, code: 'BAD_DIRECTION', message: 'direction 只能是 up / down / sideways。' }
  }
  if (!Number.isFinite(confidence) || confidence < 0.5 || confidence > 1) {
    return { ok: false, code: 'BAD_CONFIDENCE', message: '预判的置信度必须在 0.5~1 之间。' }
  }
  if (!Number.isFinite(horizon) || horizon < 1 || horizon > MAX_HORIZON_DAYS) {
    return { ok: false, code: 'BAD_HORIZON', message: `horizonDays 必须是 1~${MAX_HORIZON_DAYS} 的整数。` }
  }
  // A target on the wrong side of spot is not a forecast, it is a guaranteed win
  // when settled against the target ("up" with a target below spot, etc.).
  const wantedTarget = Number(input.targetPrice)
  const wantedBase = Number(input.basePrice)
  if (Number.isFinite(wantedTarget) && wantedTarget > 0 && (direction === 'up' || direction === 'down')) {
    if (!Number.isFinite(wantedBase) || wantedBase <= 0) {
      return {
        ok: false,
        code: 'BASE_REQUIRED',
        message: '设置目标价时必须拿到现价（基准价），否则无法判断目标价是否在正确方向；请重试或显式传入 price。',
      }
    }
    if (direction === 'up' && wantedTarget <= wantedBase) {
      return { ok: false, code: 'BAD_TARGET', message: `看涨的目标价 ${wantedTarget} 必须高于现价 ${wantedBase}。` }
    }
    if (direction === 'down' && wantedTarget >= wantedBase) {
      return { ok: false, code: 'BAD_TARGET', message: `看跌的目标价 ${wantedTarget} 必须低于现价 ${wantedBase}。` }
    }
  }
  if (state.items.length >= MAX_FORECASTS) {
    const settled = state.items.filter((item) => item.outcome).length
    return {
      ok: false,
      code: 'FORECAST_FULL',
      message: `已有 ${state.items.length} 条预判（其中 ${settled} 条已结算），先结算或清理再写新的。`,
    }
  }

  const now = Number(input.now) || Date.now()
  // The same idea written twice is one sample, not two: an open forecast on the
  // same symbol and direction inside a day is almost always a re-typed call, and
  // counting it twice would let one opinion outvote everything else.
  const duplicate = state.items.find(
    (item) =>
      !item.outcome &&
      item.symbol === symbol &&
      item.direction === direction &&
      Number.isFinite(Number(item.createdAt)) &&
      now - Number(item.createdAt) < DUPLICATE_WINDOW_MS,
  )
  if (duplicate) {
    return {
      ok: false,
      code: 'DUPLICATE_FORECAST',
      message: `${duplicate.id} 已经是「${symbol} ${direction}」的未结算预判（${new Date(duplicate.createdAt).toISOString()} 写的）。同一天同一个判断只记一条：等它结算，或换个方向/窗口再写。`,
    }
  }
  state.seq += 1
  const item = {
    id: `F${String(state.seq).padStart(6, '0')}`,
    symbol,
    role,
    // Which pipeline made the call. null = account level (allocator / human).
    pipelineId: input.pipelineId ? String(input.pipelineId).trim().toUpperCase() : null,
    direction,
    targetPrice: Number.isFinite(Number(input.targetPrice)) ? Number(input.targetPrice) : null,
    horizonDays: Math.round(horizon),
    basePrice: Number.isFinite(Number(input.basePrice)) ? Number(input.basePrice) : null,
    // Where the base came from. 'caller' means the price was typed by whoever made
    // the call, so the return it produces is at least partly self-graded and the
    // sample cannot move the calibration model. 'market' means a quote was fetched.
    baseSource: input.baseSource === 'market' ? 'market' : 'caller',
    confidence,
    effectiveConfidence: Number.isFinite(Number(input.effectiveConfidence)) ? Number(input.effectiveConfidence) : confidence,
    evidenceIds: Array.isArray(input.evidenceIds) ? input.evidenceIds.slice(0, 20) : [],
    // Frozen evidence profile: what the number was based on, so the calibration
    // pass can replay this forecast under a candidate model.
    evidenceSnapshot: Array.isArray(input.evidenceSnapshot) ? input.evidenceSnapshot.slice(0, 6) : [],
    // The scoring context is frozen with the call: cap, scope and rule can be
    // replayed later without consulting today's model or evidence pool.
    evidenceProfile: input.evidenceProfile && typeof input.evidenceProfile === 'object'
      ? {
          scope: String(input.evidenceProfile.scope || 'account').slice(0, 40),
          cap: Number(input.evidenceProfile.cap) || 0,
          model: input.evidenceProfile.model ? String(input.evidenceProfile.model).slice(0, 40) : null,
          evidence: Array.isArray(input.evidenceProfile.evidence) ? input.evidenceProfile.evidence.slice(0, 20) : [],
          unknown: Number(input.evidenceProfile.unknown) || 0,
          rule: String(input.evidenceProfile.rule || 'scoped-evidence-cap').slice(0, 40),
        }
      : null,
    thesis: String(input.thesis || '').slice(0, 800),
    createdAt: now,
    // The grading baseline is frozen here: later edits cannot move the goalposts.
    basisAt: now,
    dueAt: now + Math.round(horizon) * 86_400_000,
    settledAt: null,
    outcome: null,
    actualPrice: null,
    returnPct: null,
  }
  state.items.push(item)
  return { ok: true, item }
}

/** Score one forecast against a price. `up`/`down` compare with the target. */
// Settling this long after the due date means the price is no longer the one the
// forecast was made against; it enters the ledger as a weak sample.
const LATE_SETTLE_MS = 24 * 60 * 60 * 1000

export function settleForecast(state, id, { price, now = Date.now(), priceSource = null }) {
  const item = state.items.find((entry) => entry.id === id)
  if (!item) return { ok: false, code: 'NOT_FOUND', message: `没有预判 ${id}。` }
  if (item.outcome) return { ok: false, code: 'ALREADY_SETTLED', message: `${id} 已经结算为 ${item.outcome}，不能重复结算。` }
  const last = Number(price)
  if (!Number.isFinite(last) || last <= 0) return { ok: false, code: 'BAD_PRICE', message: '结算需要一个有效的成交价。' }
  // Settling before it is due would let a caller grade a forecast it has not made
  // yet; the ledger and the Brier score are only meaningful once the horizon passed.
  const settleAt = Number(now)
  if (Number.isFinite(item.dueAt) && Number.isFinite(settleAt) && settleAt < item.dueAt) {
    return {
      ok: false,
      code: 'NOT_DUE',
      message: `${id} 还没到期（到期时间 ${new Date(item.dueAt).toISOString()}），不能提前结算。`,
    }
  }
  if (Number.isFinite(item.dueAt) && Number.isFinite(settleAt) && settleAt - item.dueAt > MAX_SETTLE_LATE_MS) {
    return {
      ok: false,
      code: 'TOO_LATE',
      message: `${id} 已过期超过 30 天；太晚结算的预判不算证据，请重新写一条。`,
    }
  }

  const base = item.basePrice && item.basePrice > 0 ? item.basePrice : null
  const returnPct = base ? (last - base) / base : null
  let outcome
  if (item.direction === 'sideways') {
    outcome = returnPct === null ? 'flat' : Math.abs(returnPct) <= SIDEWAYS_BAND ? 'win' : 'loss'
  } else if (item.direction === 'up') {
    if (item.targetPrice && item.targetPrice > 0) outcome = last >= item.targetPrice ? 'win' : 'loss'
    // A 0.1% move is noise, not a directional call: count it as flat instead of a win.
    else outcome = returnPct === null ? 'flat' : returnPct > FLAT_BAND ? 'win' : returnPct < -FLAT_BAND ? 'loss' : 'flat'
  } else {
    if (item.targetPrice && item.targetPrice > 0) outcome = last <= item.targetPrice ? 'win' : 'loss'
    else outcome = returnPct === null ? 'flat' : returnPct < -FLAT_BAND ? 'win' : returnPct > FLAT_BAND ? 'loss' : 'flat'
  }

  item.settledAt = now
  // A call graded long after its horizon used a price the forecast never had a
  // chance to see; the number is still recorded, but it cannot teach the model.
  const lateBy = Number.isFinite(Number(item.dueAt)) ? settleAt - Number(item.dueAt) : 0
  if (lateBy > LATE_SETTLE_MS) {
    item.late = true
    item.lateByMs = lateBy
    item.priceWeak = true
    if (!item.priceSource) item.priceSource = '延迟结算'
  }
  item.outcome = outcome
  item.actualPrice = last
  item.returnPct = returnPct
  // Where the grading price came from decides whether this sample can teach the
  // model anything: "调用方提供" means a human typed the number being graded, and
  // an empty/blank source is just as unverifiable.
  const source = priceSource ? String(priceSource).trim().slice(0, 40) : ''
  const suspected = !source || source.includes('调用方') || /^(unknown|n\/a|none|—|-)$/i.test(source)
  if (source) item.priceSource = source
  if (suspected) {
    item.priceWeak = true
    if (!source) item.priceSource = '未注明来源'
  }
  return { ok: true, item }
}

/**
 * Per-role record. Brier score uses the stated confidence as a probability, so
 * overconfident misses are punished hardest.
 */
export function forecastStats(state, { role = null, pipelineId = null, now = Date.now(), sinceDays = 90 } = {}) {
  const cutoff = now - sinceDays * 86_400_000
  const scope = pipelineId ? String(pipelineId).trim().toUpperCase() : null
  const items = state.items.filter(
    (item) =>
      (!role || item.role === role) &&
      // Account-level calls (no pipelineId) count for everyone; another
      // pipeline's calls do not pad this pipeline's record.
      (!scope || !item.pipelineId || String(item.pipelineId).toUpperCase() === scope) &&
      (!item.settledAt || item.settledAt >= cutoff),
  )
  const settledItems = items.filter((item) => item.outcome && item.outcome !== 'flat')
  const wins = settledItems.filter((item) => item.outcome === 'win').length
  // Describing every settled call is fine; letting a caller-graded price move
  // the next cap is not. Eligible = settled, price not flagged weak and not
  // sourced from the caller.
  const eligible = settledItems.filter(
    (item) =>
      item.priceWeak !== true &&
      !String(item.priceSource || '').includes('调用方') &&
      item.baseSource !== 'caller',
  )
  const eligibleWins = eligible.filter((item) => item.outcome === 'win').length
  const brierItems = eligible
  // Judge the number the evidence actually allowed (effectiveConfidence), not the
  // raw claim: otherwise a capped 0.55 call is scored as if the caller said 0.9.
  const brier = brierItems.length
    ? brierItems.reduce((sum, item) => {
        const stated = Number(item.effectiveConfidence ?? item.confidence)
        return sum + (stated - (item.outcome === 'win' ? 1 : 0)) ** 2
      }, 0) / brierItems.length
    : null

  return {
    role,
    pipelineId: scope,
    total: items.length,
    settled: settledItems.length,
    open: items.filter((item) => !item.outcome).length,
    wins,
    flats: items.filter((item) => item.outcome === 'flat').length,
    hitRate: settledItems.length ? wins / settledItems.length : null,
    eligible: eligible.length,
    eligibleHitRate: eligible.length ? eligibleWins / eligible.length : null,
    brier: brier === null ? null : Number(brier.toFixed(4)),
    delta: calibrationDelta({ settled: eligible.length, hitRate: eligible.length ? eligibleWins / eligible.length : 0 }),
    overdue: items.filter((item) => !item.outcome && item.dueAt <= now),
  }
}

/** How the stated confidences compare with what the evidence allowed. */
export function confidenceAudit(state, evidence, { limit = 20 } = {}) {
  const rows = state.items
    .filter((item) => item.outcome)
    .slice(-limit)
    .map((item) => ({
      id: item.id,
      symbol: item.symbol,
      confidence: item.confidence,
      settled: item.outcome,
      returnPct: item.returnPct,
      overconfidence: item.outcome === 'loss' && item.confidence >= 0.8,
    }))
  const overconfident = rows.filter((row) => row.overconfidence).length
  return {
    rows,
    overconfident,
    note:
      rows.length === 0
        ? '还没有结算的预判，无法判断置信度是否虚高。'
        : `${rows.length} 条已结算，其中 ${overconfident} 条是「高置信度但判错」。`,
    evidenceCount: evidence?.items?.length ?? 0,
  }
}

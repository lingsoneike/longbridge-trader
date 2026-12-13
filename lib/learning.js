// The confidence model, made learnable.
//
// A proposal's confidence is capped by evidence strength:
//   cap = floor + span × S, where S aggregates the top independent sources.
// Those numbers used to be constants. This module keeps them in a versioned
// model, fits the model on realised outcomes, and only applies an adjustment
// when a walk-forward check says the change would have improved predictions on
// data the fit never saw. "The agent felt it got better" is not evidence.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { capFromSnapshot, TIERS } from './evidence.js'

export const LEARNING_VERSION = 1
export const MAX_SAMPLES = 500
export const MAX_HISTORY = 40
/** Need this many settled outcomes before the model is allowed to move at all. */
export const MIN_SAMPLES = 20
/** The holdout slice must be at least this big, or the check proves nothing. */
export const MIN_HOLDOUT = 8
/** A candidate must beat the current model on the holdout by this much Brier. */
export const BRIER_MARGIN = 0.005
/** Total L1 movement allowed in a single adjustment round. */
export const MAX_L1_DRIFT = 0.3
export const TRAIN_RATIO = 0.7
export const TIER_IDS = ['filing', 'company', 'wire', 'media', 'social', 'internal', 'unknown']

export const DEFAULT_MODEL = {
  version: LEARNING_VERSION,
  label: 'evidence-v1',
  tiers: Object.fromEntries(TIER_IDS.map((id) => [id, TIERS[id].base])),
  weights: [1, 0.6, 0.4],
  independentBonus: 0.1,
  independentStep: 0.03,
  conflictPenalty: 0.2,
  capFloor: 0.5,
  capSpan: 0.45,
  updatedAt: null,
  source: 'default',
}

const BOUNDS = {
  tier: { min: 0.15, max: 0.98, drift: 0.08 },
  // The first source weight is the reference (1.0) in the weighted mean; a loaded
  // model must not be able to scale it to 0 or 100 and silently delete sources.
  weight1: { min: 0.8, max: 1.2 },
  weight2: { min: 0.4, max: 0.8 },
  weight3: { min: 0.2, max: 0.6 },
  independentBonus: { min: 0, max: 0.15 },
  conflictPenalty: { min: 0.1, max: 0.3 },
  capSpan: { min: 0.3, max: 0.45 },
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v))
}

function round(v, digits = 4) {
  const factor = 10 ** digits
  return Math.round(v * factor) / factor
}

export function cloneModel(model = DEFAULT_MODEL) {
  return {
    version: LEARNING_VERSION,
    label: model.label || 'evidence-v1',
    tiers: { ...DEFAULT_MODEL.tiers, ...(model.tiers || {}) },
    weights: Array.isArray(model.weights) && model.weights.length === 3 ? [...model.weights] : [...DEFAULT_MODEL.weights],
    independentBonus: Number.isFinite(model.independentBonus) ? model.independentBonus : DEFAULT_MODEL.independentBonus,
    independentStep: Number.isFinite(model.independentStep) ? model.independentStep : DEFAULT_MODEL.independentStep,
    conflictPenalty: Number.isFinite(model.conflictPenalty) ? model.conflictPenalty : DEFAULT_MODEL.conflictPenalty,
    capFloor: Number.isFinite(model.capFloor) ? model.capFloor : DEFAULT_MODEL.capFloor,
    capSpan: Number.isFinite(model.capSpan) ? model.capSpan : DEFAULT_MODEL.capSpan,
    updatedAt: model.updatedAt ?? null,
    source: model.source || 'default',
    // The generation has to survive a clone (and therefore a restart): the panel
    // and lb_learn report it as "which model am I trading on".
    generation: Number.isFinite(model.generation) ? model.generation : 0,
  }
}

/** Keep a fitted model inside the boxes that keep the score meaningful. */
export function clampModel(candidate, { base = DEFAULT_MODEL } = {}) {
  const model = cloneModel(candidate)
  let clipped = false
  for (const tier of TIER_IDS) {
    const baseTier = base.tiers?.[tier] ?? DEFAULT_MODEL.tiers[tier]
    const lo = Math.max(BOUNDS.tier.min, baseTier - BOUNDS.tier.drift)
    const hi = Math.min(BOUNDS.tier.max, baseTier + BOUNDS.tier.drift)
    const value = Number(model.tiers[tier])
    const bounded = clamp(Number.isFinite(value) ? value : baseTier, lo, hi)
    if (bounded !== value) clipped = true
    model.tiers[tier] = round(bounded)
  }
  const boxes = [
    ['independentBonus', BOUNDS.independentBonus],
    ['conflictPenalty', BOUNDS.conflictPenalty],
    ['capSpan', BOUNDS.capSpan],
  ]
  for (const [key, box] of boxes) {
    const value = Number(model[key])
    const bounded = clamp(Number.isFinite(value) ? value : DEFAULT_MODEL[key], box.min, box.max)
    if (bounded !== value) clipped = true
    model[key] = round(bounded)
  }
  const rawW1 = Number(model.weights[0])
  const rawW2 = Number(model.weights[1])
  const rawW3 = Number(model.weights[2])
  const w1 = clamp(Number.isFinite(rawW1) ? rawW1 : DEFAULT_MODEL.weights[0], BOUNDS.weight1.min, BOUNDS.weight1.max)
  const w2 = clamp(Number.isFinite(rawW2) ? rawW2 : DEFAULT_MODEL.weights[1], BOUNDS.weight2.min, BOUNDS.weight2.max)
  const w3 = clamp(Number.isFinite(rawW3) ? rawW3 : DEFAULT_MODEL.weights[2], BOUNDS.weight3.min, BOUNDS.weight3.max)
  if (w1 !== rawW1 || w2 !== rawW2 || w3 !== rawW3) clipped = true
  model.weights = [round(w1), round(w2), round(w3)]
  return { model, clipped }
}

/** Predicted probability for one realised sample under a model. */
export function predictConfidence(sample, model = DEFAULT_MODEL) {
  const cap = capFromSnapshot(sample?.snapshot || [], model).cap
  const claimed = Number(sample?.claimed)
  const wanted = Number.isFinite(claimed) && claimed > 0 ? claimed : cap
  return round(clamp(Math.min(wanted, cap), 0.05, 0.95), 6)
}

export function brierScore(samples, model = DEFAULT_MODEL) {
  const usable = samples.filter((sample) => sample.win === true || sample.win === false)
  if (!usable.length) return null
  let sum = 0
  for (const sample of usable) {
    const predicted = predictConfidence(sample, model)
    sum += (predicted - (sample.win ? 1 : 0)) ** 2
  }
  return round(sum / usable.length, 6)
}

export function evaluateModel(samples, model = DEFAULT_MODEL) {
  const usable = samples.filter((sample) => sample.win === true || sample.win === false)
  const wins = usable.filter((sample) => sample.win).length
  return {
    n: usable.length,
    wins,
    hitRate: usable.length ? round(wins / usable.length, 4) : null,
    brier: brierScore(usable, model),
  }
}

export function describeModel(model = DEFAULT_MODEL) {
  const m = cloneModel(model)
  return [
    `置信度模型 ${m.label}（${m.source}，生成 ${m.generation ?? '—'}）`,
    `来源基础分：${TIER_IDS.map((id) => `${id} ${m.tiers[id].toFixed(2)}`).join(' · ')}`,
    `前三来源权重：${m.weights.map((w) => w.toFixed(2)).join(' / ')}`,
    `独立佐证加分上限 ${(m.independentBonus * 100).toFixed(0)}pp（每个额外来源 ${(m.independentStep * 100).toFixed(0)}pp）` +
      `；方向冲突扣分 ${(m.conflictPenalty * 100).toFixed(0)}pp`,
    `封顶公式：${(m.capFloor * 100).toFixed(0)}% + ${(m.capSpan * 100).toFixed(0)}% × 强度（天花板 95%）`,
    `可调参数：封顶跨度 + 前三来源权重（第一个固定为基准 1.0，只拟合第二、第三个；tier 基础分等其余参数冻结，样本不够时调它们只是拟合噪声）`,
  ]
}

/** Which parameters moved, for the audit trail and the daily report. */
export function modelDiff(from, to) {
  const a = cloneModel(from)
  const b = cloneModel(to)
  const rows = []
  for (const tier of TIER_IDS) {
    const delta = round(b.tiers[tier] - a.tiers[tier], 4)
    if (delta !== 0) rows.push(`${tier} 基础分 ${a.tiers[tier].toFixed(2)} → ${b.tiers[tier].toFixed(2)}`)
  }
  if (a.weights[1] !== b.weights[1] || a.weights[2] !== b.weights[2]) {
    rows.push(`第二/第三来源权重 ${a.weights[1].toFixed(2)}/${a.weights[2].toFixed(2)} → ${b.weights[1].toFixed(2)}/${b.weights[2].toFixed(2)}`)
  }
  for (const key of ['independentBonus', 'conflictPenalty', 'capSpan']) {
    if (a[key] !== b[key]) rows.push(`${key} ${a[key].toFixed(2)} → ${b[key].toFixed(2)}`)
  }
  return rows
}

/**
 * Coordinate descent: small steps, only kept when the training Brier drops.
 *
 * Only three knobs are fitted: the cap span and the 2nd/3rd source weights.
 * Tier bases are a judgement about source quality, not a number 20 outcomes can
 * estimate; fitting seven tier bases plus five scalars on twenty samples is
 * curve-fitting noise. The holdout gate would usually catch it, but a model that
 * only ever moves in the direction the data cannot see is honest and stable.
 */
export function fitModel(samples, { base = DEFAULT_MODEL } = {}) {
  const { usable, weak } = fitSamples(samples)
  if (usable.length < MIN_SAMPLES) {
    return {
      ok: false,
      code: 'NOT_ENOUGH_SAMPLES',
      message: `有效样本 ${usable.length} 条（另有 ${weak} 条弱样本不计），至少 ${MIN_SAMPLES} 条才能拟合。`,
    }
  }
  let model = cloneModel(base)
  let score = brierScore(usable, model)
  const steps = [
    { apply: (m, d) => { m.weights[1] = round(m.weights[1] + d * 0.02) } },
    { apply: (m, d) => { m.weights[2] = round(m.weights[2] + d * 0.02) } },
    { apply: (m, d) => { m.capSpan = round(m.capSpan + d * 0.01) } },
  ]
  for (let pass = 0; pass < 3; pass += 1) {
    let improved = false
    for (const step of steps) {
      for (const direction of [1, -1]) {
        const candidate = clampModel(JSON.parse(JSON.stringify(model)), { base }).model
        step.apply(candidate, direction)
        const clamped = clampModel(candidate, { base }).model
        const next = brierScore(usable, clamped)
        if (next !== null && next < score - 1e-6) {
          model = clamped
          score = next
          improved = true
          break
        }
      }
    }
    if (!improved) break
  }
  model.updatedAt = Date.now()
  model.source = 'fitted'
  return { ok: true, model, trainBrier: score }
}

function l1Distance(a, b) {
  const x = cloneModel(a)
  const y = cloneModel(b)
  let total = 0
  for (const tier of TIER_IDS) total += Math.abs(x.tiers[tier] - y.tiers[tier])
  total += Math.abs(x.weights[1] - y.weights[1]) + Math.abs(x.weights[2] - y.weights[2])
  total += Math.abs(x.independentBonus - y.independentBonus)
  total += Math.abs(x.conflictPenalty - y.conflictPenalty)
  total += Math.abs(x.capSpan - y.capSpan)
  return round(total, 4)
}

/**
 * Walk-forward validation: fit on the older 70%, judge on the newer 30%.
 * An adjustment is only "reliable" when the holdout Brier drops by the margin.
 */
/** Stable identity for one graded sample, so a holdout row is consumed once. */
export function sampleKey(sample) {
  // Mirror normalizeSample on reload so an absent source cannot regain a vote.
  const source = sample?.source === 'trade' ? 'trade' : 'forecast'
  const ref = String(sample?.ref ?? sample?.id ?? sample?.forecastId ?? sample?.tradeId ?? '')
  return `${source}|${ref}|${Number(sample?.at) || 0}`
}

export function evaluateLearning(samples, { current = DEFAULT_MODEL, now = Date.now(), consumedHoldout = [] } = {}) {
  const { usable, weak } = fitSamples(samples)
  usable.sort((a, b) => Number(a.at || 0) - Number(b.at || 0))
  const currentModel = cloneModel(current)
  const weakNote = weak ? `（另有 ${weak} 条弱样本不计：没有证据快照、或结算价是调用方给的）` : ''
  if (usable.length < MIN_SAMPLES) {
    return {
      ok: false,
      verdict: 'hold',
      code: 'NOT_ENOUGH_SAMPLES',
      message: `有效样本 ${usable.length} 条，至少 ${MIN_SAMPLES} 条才能拟合${weakNote}；走查还要求留出集 ≥${MIN_HOLDOUT} 条，按 ${Math.round(TRAIN_RATIO * 100)}/${Math.round((1 - TRAIN_RATIO) * 100)} 切分至少需 29 条有效样本，且留出样本不能重复使用。先在模拟盘/预判里攒够结果。`,
      samples: usable.length,
      weak,
      current: evaluateModel(usable, currentModel),
    }
  }
  // Reject duplicates rather than letting a single observation vote in both
  // slices. A replay with a corrected timestamp still has the same ref.
  const ids = new Set()
  for (const row of usable) {
    const key = sampleKey(row)
    const id = row.ref ? key.slice(0, key.lastIndexOf('|')) : key
    if (ids.has(id) || !Number.isSafeInteger(row.at) || row.at <= 0) {
      return { ok: false, verdict: 'hold', code: 'SAMPLE_IDENTITY', samples: usable.length, weak,
        message: '样本编号重复或结算时间无效，请先核对样本。' }
    }
    ids.add(id)
  }
  const split = Math.max(1, Math.floor(usable.length * TRAIN_RATIO))
  const train = usable.slice(0, split)
  // A holdout row can only judge one candidate: reusing the same recent rows on
  // every apply turns the validation set into training data by repetition.
  const consumed = new Set((Array.isArray(consumedHoldout) ? consumedHoldout : []).map(String))
  // Keep compatibility with stored source|ref|timestamp keys. The final
  // separator delimits time even for legacy references containing '|'.
  for (const key of [...consumed]) if (key.startsWith('unknown|')) consumed.add('forecast|' + key.slice(8))
  const usedRefs = new Set([...consumed].map(key => key.slice(0, key.lastIndexOf('|'))))
  const holdout = usable.slice(split).filter(row => {
    const key = sampleKey(row)
    return !consumed.has(key) && !(row.ref && usedRefs.has(key.slice(0, key.lastIndexOf('|'))))
  })
  const holdoutKeys = holdout.map(sampleKey)
  const before = evaluateModel(holdout, currentModel)
  if (holdout.length < MIN_HOLDOUT) {
    return {
      ok: false,
      verdict: 'hold',
      message: `留出集只有 ${holdout.length} 条（至少 ${MIN_HOLDOUT} 条），这次不敢动模型${weakNote}${consumed.size ? '；旧的留出样本已消耗，需要新的结算结果' : ''}。`,
      code: consumed.size ? 'HOLDOUT_EXHAUSTED' : 'HOLDOUT_TOO_SMALL',
      samples: usable.length,
      weak,
      current: evaluateModel(usable, currentModel),
      holdout: before,
    }
  }
  const fitted = fitModel(train, { base: currentModel })
  if (!fitted.ok) return { ...fitted, verdict: 'hold', samples: usable.length, weak }
  const candidate = { ...fitted.model, updatedAt: now }
  const after = evaluateModel(holdout, candidate)
  const drift = l1Distance(currentModel, candidate)
  const improved = before.brier !== null && after.brier !== null && after.brier <= before.brier - BRIER_MARGIN
  const stable = drift <= MAX_L1_DRIFT
  const ok = improved && stable
  const reason = !improved
    ? `留出集 Brier ${before.brier?.toFixed(4)} → ${after.brier?.toFixed(4)}，没有达到 ${BRIER_MARGIN} 的改善门槛`
    : !stable
      ? `拟合把参数推得太远（L1 ${drift} > ${MAX_L1_DRIFT}），不可靠，拒绝`
      : `留出集 Brier ${before.brier?.toFixed(4)} → ${after.brier?.toFixed(4)}，改善 ${(before.brier - after.brier).toFixed(4)}`
  return {
    ok,
    verdict: ok ? 'apply' : 'hold',
    reason,
    samples: usable.length,
    weak,
    train: { n: train.length, before: brierScore(train, currentModel), brier: fitted.trainBrier },
    holdout: { n: holdout.length, before, after },
    holdoutKeys,
    sampleDigest: createHash('sha256').update(JSON.stringify(usable)).digest('hex'),
    drift,
    candidate,
    current: currentModel,
    diff: modelDiff(currentModel, candidate),
    at: now,
  }
}

export function applyModel(state, evaluation, { now = Date.now(), note = '' } = {}) {
  if (!evaluation?.ok || !evaluation.candidate) {
    return { ok: false, code: 'NOT_VALIDATED', message: '这次评估没有通过走查验证，不能应用。先跑 lb_learn action=evaluate。' }
  }
  // A successful preview is not write authority. Recompute from the live
  // ledger, including consumed validation rows, and commit only our own copy.
  if (!Number.isSafeInteger(state.generation) || state.generation < 0 || state.generation >= Number.MAX_SAFE_INTEGER ||
      state.model?.generation !== state.generation || state.model?._clipped || !Number.isSafeInteger(evaluation.at)) {
    return { ok: false, code: 'MODEL_MISMATCH', message: '当前模型版本不一致，请检查学习账本。' }
  }
  const fresh = evaluateLearning(state.samples, { current: state.model, now: evaluation.at, consumedHoldout: state.holdoutSeen })
  if (!fresh.ok || !isDeepStrictEqual(fresh, evaluation)) {
    return { ok: false, code: 'STALE_EVALUATION', message: '样本、模型或验证结果已变化，请重新评估。' }
  }
  evaluation = fresh
  const from = cloneModel(state.model)
  const to = cloneModel(evaluation.candidate)
  state.generation = (Number(state.generation) || 0) + 1
  to.generation = state.generation
  to.source = 'fitted'
  to.updatedAt = now
  state.model = to
  // Remember which rows judged this generation; they cannot judge the next one.
  const consumed = new Set((Array.isArray(state.holdoutSeen) ? state.holdoutSeen : []).map(String))
  for (const key of evaluation.holdoutKeys || []) consumed.add(String(key))
  state.holdoutSeen = Array.from(consumed).slice(-2000)
  const entry = {
    at: now,
    action: 'apply',
    sampleDigest: evaluation.sampleDigest,
    generation: state.generation,
    from,
    to: cloneModel(to),
    metrics: {
      samples: evaluation.samples,
      trainBrier: evaluation.train?.brier ?? null,
      holdoutBefore: evaluation.holdout?.before?.brier ?? null,
      holdoutAfter: evaluation.holdout?.after?.brier ?? null,
      drift: evaluation.drift ?? null,
    },
    diff: evaluation.diff || modelDiff(from, to),
    note: String(note || '').slice(0, 200),
    // Which revert generation consumed this apply; null = still in force.
    revertedBy: null,
  }
  state.history.push(entry)
  if (state.history.length > MAX_HISTORY) state.history.splice(0, state.history.length - MAX_HISTORY)
  return { ok: true, entry }
}

export function revertModel(state, { now = Date.now() } = {}) {
  // Idempotent: one apply can be reverted once. An already-reverted apply is no
  // longer the current model, so reverting again would bump the generation for a
  // change that never happened and re-apply a stale from-model over a newer one.
  const lastApply = [...state.history].reverse().find((entry) => entry.action === 'apply' && !entry.revertedBy)
  if (!lastApply) {
    return { ok: false, code: 'NOTHING_TO_REVERT', message: '没有可回滚的调整：最近一次应用已经回滚过（或历史里根本没有 apply 记录）。' }
  }
  // Stored history is data, not a trusted replacement model. Check both ends
  // and the current tip before changing anything, including revertedBy.
  const canonical = value => value && isDeepStrictEqual(value, cloneModel(value)) &&
    isDeepStrictEqual(value, clampModel(value).model) && value.capFloor === DEFAULT_MODEL.capFloor &&
    value.independentStep === DEFAULT_MODEL.independentStep
  const parameters = ({ updatedAt, source, generation, ...rest }) => rest
  const tip = state.history.at(-1)
  if (!Number.isSafeInteger(state.generation) || state.generation < 1 || state.generation >= Number.MAX_SAFE_INTEGER ||
      state.model?.generation !== state.generation || tip?.generation !== state.generation ||
      !canonical(lastApply.from) || !canonical(lastApply.to) || !canonical(state.model) ||
      !Number.isSafeInteger(lastApply.generation) || lastApply.generation < 1 || lastApply.generation > state.generation ||
      lastApply.from.generation !== lastApply.generation - 1 || lastApply.to.generation !== lastApply.generation ||
      !isDeepStrictEqual(tip.to, state.model) || !isDeepStrictEqual(parameters(lastApply.to), parameters(state.model)) ||
      !isDeepStrictEqual(lastApply.diff, modelDiff(lastApply.from, lastApply.to)) ||
      !isDeepStrictEqual(lastApply.from.tiers, lastApply.to.tiers) || lastApply.from.weights[0] !== lastApply.to.weights[0] ||
      lastApply.from.independentBonus !== lastApply.to.independentBonus || lastApply.from.conflictPenalty !== lastApply.to.conflictPenalty ||
      l1Distance(lastApply.from, lastApply.to) > MAX_L1_DRIFT) {
    return { ok: false, code: 'HISTORY_MISMATCH', message: '调整记录与当前模型不一致，未回滚。' }
  }
  const from = cloneModel(state.model)
  const to = cloneModel(lastApply.from)
  state.generation = (Number(state.generation) || 0) + 1
  to.generation = state.generation
  to.source = 'reverted'
  to.updatedAt = now
  state.model = to
  lastApply.revertedBy = state.generation
  const entry = {
    at: now,
    action: 'revert',
    generation: state.generation,
    from,
    to: cloneModel(to),
    diff: modelDiff(from, to),
    note: `回滚到调整前的模型（第 ${lastApply.generation} 代）`,
  }
  state.history.push(entry)
  if (state.history.length > MAX_HISTORY) state.history.splice(0, state.history.length - MAX_HISTORY)
  return { ok: true, entry }
}

export function normalizeSample(sample) {
  const at = Number(sample?.at) || Date.now()
  const claimed = Number(sample?.claimed)
  const snapshot = (Array.isArray(sample?.snapshot) ? sample.snapshot : []).slice(0, 6).map((item) => ({
    tier: TIERS[item.tier] ? item.tier : 'unknown',
    freshness: round(clamp(Number(item.freshness) || 0.5, 0.05, 1), 4),
    site: String(item.site || '').slice(0, 80),
    direction: ['bullish', 'bearish', 'neutral'].includes(item.direction) ? item.direction : 'neutral',
    // Production caps half-weight unverified items. Replaying history without
    // this flag made every old sample look verified and over-stated the fit.
    verified: item.verified === true,
  }))
  // Weak samples cannot move the model, so counting them as evidence of fit is a
  // lie: without a frozen evidence profile the predicted confidence is always the
  // floor, and a caller-supplied settle price means a human graded themselves.
  const weakReasons = []
  if (!snapshot.length) weakReasons.push('no-snapshot')
  if (sample?.priceSource && String(sample.priceSource).includes('调用方')) weakReasons.push('caller-price')
  // A settlement price nobody could source, or a base price the caller typed, is
  // a human grading their own call: it cannot teach the model anything.
  if (sample?.priceWeak === true && !weakReasons.includes('caller-price')) weakReasons.push('caller-price')
  if (sample?.baseSource === 'caller') weakReasons.push('base caller')
  if (!Number.isFinite(claimed) || claimed <= 0 || claimed > 1) weakReasons.push('no-claimed')
  // `win` used to coerce anything that was not literally true into false: an
  // unsettled or caller-annotated row became a loss and taught the model the
  // wrong lesson. Keep missing labels as null so fitSamples can skip them.
  const labeled = sample?.win === true || sample?.win === false
  if (!labeled) weakReasons.push('no-outcome')
  return {
    at,
    source: sample?.source === 'trade' ? 'trade' : 'forecast',
    role: ['short', 'long', 'allocator'].includes(sample?.role) ? sample.role : null,
    // Kept for per-scope reporting; the model itself is still fitted on the
    // whole account (one model, many teams), so samples stay comparable.
    pipelineId: sample?.pipelineId ? String(sample.pipelineId).toUpperCase().slice(0, 20) : null,
    symbol: sample?.symbol ? String(sample.symbol).slice(0, 20) : null,
    claimed: Number.isFinite(claimed) && claimed > 0 && claimed <= 1 ? round(claimed, 4) : null,
    snapshot,
    win: labeled ? sample.win : null,
    // The declared confidence and the evidence cap are different numbers: the
    // first is what the caller claimed, the second is what the evidence allowed.
    // Storing only the capped value made a 0.55 prediction look like a 0.55 claim.
    effective: Number.isFinite(Number(sample?.effective)) ? round(clamp(Number(sample.effective), 0, 1), 4) : null,
    pnl: Number.isFinite(Number(sample?.pnl)) ? round(Number(sample.pnl), 4) : null,
    priceSource: sample?.priceSource ? String(sample.priceSource).slice(0, 40) : null,
    priceWeak: sample?.priceWeak === true,
    baseSource: sample?.baseSource ? String(sample.baseSource).slice(0, 40) : null,
    // Reloading used to re-derive weak from fields that were never persisted, so
    // a human-graded sample became trainable after every restart.
    weak: sample?.weak === true || weakReasons.length > 0,
    weakReasons: sample?.weak === true && weakReasons.length === 0 ? ['stored-weak'] : weakReasons,
    ref: sample?.ref ? String(sample.ref).slice(0, 40) : null,
  }
}

/** Settled samples that can actually teach the model something. */
export function fitSamples(samples) {
  const settled = (samples || []).filter((sample) => sample.win === true || sample.win === false)
  const usable = settled.filter((sample) => !sample.weak)
  return { usable, weak: settled.length - usable.length, settled: settled.length }
}

export function appendSample(state, sample) {
  const normalized = normalizeSample(sample)
  // One settled trade / forecast = one sample. Without the ref check a re-import
  // after the 500-sample trim would weight the same outcome twice.
  if (normalized.ref) {
    const existing = state.samples.find((item) => item.ref === normalized.ref && item.source === normalized.source)
    if (existing) return existing
  }
  state.samples.push(normalized)
  if (state.samples.length > MAX_SAMPLES) state.samples.splice(0, state.samples.length - MAX_SAMPLES)
  return normalized
}

export function sampleFromForecast(item) {
  if (!item?.outcome || (item.outcome !== 'win' && item.outcome !== 'loss')) return null
  return normalizeSample({
    at: item.settledAt || item.dueAt || Date.now(),
    source: 'forecast',
    role: item.role,
    pipelineId: item.pipelineId || null,
    symbol: item.symbol,
    claimed: item.confidence,
    effective: item.effectiveConfidence ?? item.confidence,
    snapshot: item.evidenceSnapshot || [],
    win: item.outcome === 'win',
    priceSource: item.priceSource || null,
    priceWeak: item.priceWeak === true,
    baseSource: item.baseSource || null,
    ref: item.id,
  })
}

export function defaultLearningState() {
  return {
    version: LEARNING_VERSION,
    generation: 0,
    model: cloneModel(DEFAULT_MODEL),
    samples: [],
    history: [],
    holdoutSeen: [],
  }
}

export function loadLearning(file) {
  try {
    if (!existsSync(file)) return { file, state: defaultLearningState(), notes: [], recovered: null }
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') throw new Error('bad shape')
    const state = defaultLearningState()
    state.generation = Number(raw.generation) || 0
    // A model file can be hand-edited or left over from an older release: run it
    // through the same boxes a fitted model goes through. If anything had to be
    // clipped the stored numbers are not the model that produced past results, so
    // the safe move is the default model — with the generation untouched (nothing
    // was applied) and a flag the panel can show instead of pretending.
    const loaded = cloneModel(raw.model || DEFAULT_MODEL)
    const check = clampModel(loaded, { base: DEFAULT_MODEL })
    if (check.clipped) {
      state.model = cloneModel(DEFAULT_MODEL)
      state.model.generation = loaded.generation
      state.model._clipped = true
    } else {
      state.model = check.model
    }
    state.samples = Array.isArray(raw.samples) ? raw.samples.map(normalizeSample).slice(-MAX_SAMPLES) : []
    state.history = Array.isArray(raw.history) ? raw.history.slice(-MAX_HISTORY) : []
    state.holdoutSeen = Array.isArray(raw.holdoutSeen) ? raw.holdoutSeen.map(String).slice(-2000) : []
    const notes = []
    if (state.model._clipped) {
      notes.push(`置信度模型参数越界或缺失，已重置为默认模型（第 ${state.model.generation} 代编号保留，未应用新参数）。`)
    }
    if (state.model.generation) notes.push(`置信度模型已恢复到第 ${state.model.generation} 代（${state.history.length} 条调整历史）`)
    return { file, state, notes, recovered: null }
  } catch {
    const recovered = `${file}.corrupt-${Date.now()}`
    try {
      renameSync(file, recovered)
    } catch {
      // keep going with a clean slate
    }
    return { file, state: defaultLearningState(), notes: ['置信度模型文件坏了，已改名并回到默认模型'], recovered }
  }
}

export function saveLearning(file, state) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}`
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
    renameSync(tmp, file)
    return true
  } catch {
    return false
  }
}

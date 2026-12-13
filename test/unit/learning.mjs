// White-box tests for lib/learning.js — the confidence-model ledger: defaults,
// clamping, scoring, walk-forward fitting, apply/revert and persistence.
// All timestamps are fixed; every file fixture lives under a temp dir.
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import {
  LEARNING_VERSION, MAX_SAMPLES, MAX_HISTORY, MIN_SAMPLES, MIN_HOLDOUT,
  BRIER_MARGIN, MAX_L1_DRIFT, TRAIN_RATIO, TIER_IDS, DEFAULT_MODEL,
  cloneModel, clampModel, predictConfidence, brierScore, evaluateModel,
  describeModel, modelDiff, fitModel, evaluateLearning, applyModel, revertModel,
  normalizeSample, fitSamples, appendSample, sampleFromForecast,
  defaultLearningState, loadLearning, saveLearning,
} from '../../lib/learning.js'

const s = suite('learning')

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0)
// One verified, fresh filing: strength .95 -> cap = .50 + .45 * .95 = .9275.
const GOOD_SNAPSHOT = [{ tier: 'filing', freshness: 1, site: 'hkex', direction: 'bullish', verified: true }]
const CAP = 0.9275
// A losing sample whose claimed confidence is above the cap: prediction is .9275,
// so Brier = .9275^2 = .860256.
const losing = (i, over = {}) => ({ at: NOW + i, claimed: 0.95, win: false, snapshot: GOOD_SNAPSHOT, ...over })
const losingSamples = (n) => Array.from({ length: n }, (_, i) => losing(i))
const winningSamples = (n) => Array.from({ length: n }, (_, i) => losing(i, { win: true }))

// ------------------------------------------------------------- constants/model

s.test('constants: exported limits match the documented learning contract', () => {
  assert.equal(LEARNING_VERSION, 1)
  assert.equal(MAX_SAMPLES, 500)
  assert.equal(MAX_HISTORY, 40)
  assert.equal(MIN_SAMPLES, 20)
  assert.equal(MIN_HOLDOUT, 8)
  assert.equal(BRIER_MARGIN, 0.005)
  assert.equal(MAX_L1_DRIFT, 0.3)
  assert.equal(TRAIN_RATIO, 0.7)
  assert.deepEqual(TIER_IDS, ['filing', 'company', 'wire', 'media', 'social', 'internal', 'unknown'])
  assert.deepEqual(DEFAULT_MODEL.weights, [1, 0.6, 0.4])
  assert.equal(DEFAULT_MODEL.capFloor, 0.5)
  assert.equal(DEFAULT_MODEL.capSpan, 0.45)
  assert.equal(DEFAULT_MODEL.tiers.filing, 0.95)
  assert.equal(DEFAULT_MODEL.tiers.unknown, 0.3)
  assert.equal(DEFAULT_MODEL.source, 'default')
})

s.test('cloneModel: deep-copies and fills every missing or malformed field', () => {
  const source = {
    label: 'mine', tiers: { filing: 0.9 }, weights: [1, 0.7, 0.5],
    independentBonus: 0.12, capSpan: 0.4, updatedAt: 123, source: 'fitted', generation: 7,
  }
  const copy = cloneModel(source)
  assert.deepEqual(copy.weights, [1, 0.7, 0.5])
  assert.notEqual(copy.weights, source.weights)
  assert.equal(copy.tiers.filing, 0.9)
  assert.equal(copy.tiers.wire, DEFAULT_MODEL.tiers.wire) // merged with defaults
  assert.equal(copy.generation, 7)
  assert.equal(copy.updatedAt, 123)
  copy.weights[1] = 0.1
  copy.tiers.filing = 0.1
  assert.equal(source.weights[1], 0.7, 'clone must not alias the input arrays')
  assert.equal(source.tiers.filing, 0.9)

  const fallback = cloneModel({ weights: [1, 2], capSpan: Number.NaN, independentBonus: Infinity })
  assert.deepEqual(fallback.weights, [1, 0.6, 0.4])
  assert.equal(fallback.capSpan, 0.45)
  assert.equal(fallback.independentBonus, 0.1)
  assert.equal(fallback.version, 1)
  assert.equal(fallback.label, 'evidence-v1')
  assert.equal(fallback.generation, 0)
})

s.test('clampModel: in-box models are returned untouched with clipped=false', () => {
  const { model, clipped } = clampModel(cloneModel(DEFAULT_MODEL))
  assert.equal(clipped, false)
  assert.deepEqual(model.weights, [1, 0.6, 0.4])
  assert.equal(model.capSpan, 0.45)
  for (const tier of TIER_IDS) assert.equal(model.tiers[tier], DEFAULT_MODEL.tiers[tier])
})

s.test('clampModel: every out-of-box knob is clipped and flagged', () => {
  const { model, clipped } = clampModel({
    tiers: { filing: 0.2, unknown: 0.99 },
    weights: [1.5, 0.2, 0.9],
    independentBonus: 0.4, conflictPenalty: 0.05, capSpan: 0.9,
  })
  assert.equal(clipped, true)
  assert.equal(model.tiers.filing, 0.87) // base .95 - .08
  assert.equal(model.tiers.unknown, 0.38) // base .30 + .08
  assert.deepEqual(model.weights, [1.2, 0.4, 0.6])
  assert.equal(model.independentBonus, 0.15)
  assert.equal(model.conflictPenalty, 0.1)
  assert.equal(model.capSpan, 0.45)
})

s.test('clampModel: NaN knobs fall back to defaults; a NaN weight still flags the model', () => {
  const onlySpan = clampModel({ capSpan: Number.NaN, weights: [1, 0.6, 0.4] })
  assert.equal(onlySpan.clipped, false, 'a NaN scalar is simply replaced by its default')
  assert.equal(onlySpan.model.capSpan, 0.45)

  const badWeight = clampModel({ weights: [1, Number.NaN, 0.4] })
  assert.equal(badWeight.clipped, true, 'NaN !== the clamped fallback, so the model is reported')
  assert.deepEqual(badWeight.model.weights, [1, 0.6, 0.4])
})

s.test('clampModel: tier boxes are relative to the supplied base model', () => {
  const base = cloneModel({ tiers: { filing: 0.5 } })
  const { model, clipped } = clampModel({ tiers: { filing: 0.9 } }, { base })
  assert.equal(clipped, true)
  assert.equal(model.tiers.filing, 0.58) // base .50 + .08
})

// ---------------------------------------------------------------- scoring

s.test('predictConfidence: caps claimed confidence at the evidence cap', () => {
  assert.equal(predictConfidence({ claimed: 0.95, snapshot: GOOD_SNAPSHOT }), CAP)
  assert.equal(predictConfidence({ claimed: 0.7, snapshot: GOOD_SNAPSHOT }), 0.7, 'below the cap stays as claimed')
  assert.equal(predictConfidence({ snapshot: GOOD_SNAPSHOT }), CAP, 'no claimed number uses the cap')
  assert.equal(predictConfidence({ claimed: 0.9 }), 0.5, 'empty evidence caps at the floor')
  assert.equal(predictConfidence({ claimed: 0.01 }), 0.05, 'clamped to the 5pp floor')
  assert.equal(predictConfidence({ claimed: 0.999, snapshot: GOOD_SNAPSHOT }), CAP)
  assert.equal(predictConfidence({}), 0.5)
})

s.test('brierScore: empty input is null; only boolean wins count; value is exact', () => {
  assert.equal(brierScore([]), null)
  assert.equal(brierScore([{ claimed: 0.9 }]), null, 'unsettled samples are skipped')
  const score = brierScore([
    { win: true, claimed: 0.9 },
    { win: false, claimed: 0.2 },
    { win: 'true', claimed: 0.5 }, // string is not a settled boolean
  ])
  assert.equal(score, 0.145) // ((.5-1)^2 + (.2-0)^2) / 2
  assert.equal(brierScore([{ win: true, claimed: 0.95, snapshot: GOOD_SNAPSHOT }]), 0.005256)
})

s.test('evaluateModel: counts only settled rows and reports hitRate/brier', () => {
  assert.deepEqual(evaluateModel([]), { n: 0, wins: 0, hitRate: null, brier: null })
  assert.deepEqual(evaluateModel([{ win: true, claimed: 0.9 }, { win: false, claimed: 0.9 }, { win: false }]),
    { n: 3, wins: 1, hitRate: 0.3333, brier: 0.25 })
})

s.test('evaluateModel: three settled rows include the claimed .9 cap behaviour', () => {
  // Claimed .9 with no evidence is capped at .5, so it predicts .5; with the
  // filing snapshot the cap is .9275 but the claim .9 wins.
  const r = evaluateModel([
    { win: true, claimed: 0.9 },
    { win: false, claimed: 0.9 },
    { win: true, claimed: 0.9, snapshot: GOOD_SNAPSHOT },
  ])
  assert.equal(r.n, 3)
  assert.equal(r.wins, 2)
  assert.equal(r.hitRate, 0.6667)
  assert.equal(r.brier, 0.17) // (.25 + .25 + (.9-1)^2) / 3
})

s.test('describeModel: renders six lines including label, generation and cap formula', () => {
  const lines = describeModel({ label: 'v2', source: 'fitted', generation: 3 })
  assert.equal(lines.length, 6)
  assert.equal(lines[0], '置信度模型 v2（fitted，生成 3）')
  assert.match(lines[1], /filing 0\.95 · company 0\.90 · wire 0\.80/)
  assert.equal(lines[2], '前三来源权重：1.00 / 0.60 / 0.40')
  assert.match(lines[3], /独立佐证加分上限 10pp/)
  assert.match(lines[4], /50% \+ 45% × 强度（天花板 95%）/)
  assert.match(lines[5], /可调参数/)
  assert.match(describeModel()[0], /生成 0/)
})

s.test('modelDiff: identical models produce no rows; each moved knob produces one row', () => {
  assert.deepEqual(modelDiff(DEFAULT_MODEL, cloneModel(DEFAULT_MODEL)), [])
  const next = cloneModel(DEFAULT_MODEL)
  next.tiers.filing = 0.9
  next.weights = [1, 0.62, 0.42]
  next.capSpan = 0.42
  next.conflictPenalty = 0.25
  assert.deepEqual(modelDiff(DEFAULT_MODEL, next), [
    'filing 基础分 0.95 → 0.90',
    '第二/第三来源权重 0.60/0.40 → 0.62/0.42',
    'conflictPenalty 0.20 → 0.25',
    'capSpan 0.45 → 0.42',
  ])
})

// ---------------------------------------------------------------- fitting

s.test('fitModel: refuses to move with fewer than MIN_SAMPLES usable outcomes', () => {
  const r = fitModel(losingSamples(19))
  assert.equal(r.ok, false)
  assert.equal(r.code, 'NOT_ENOUGH_SAMPLES')
  assert.match(r.message, /至少 20 条/)
  const weak = fitModel([...losingSamples(10), ...losingSamples(10).map((x) => ({ ...x, weak: true }))])
  assert.equal(weak.ok, false)
  assert.match(weak.message, /另有 10 条弱样本不计/)
})

s.test('fitModel: 20 identical losses shave capSpan to its improving floor', () => {
  const r = fitModel(losingSamples(20))
  assert.equal(r.ok, true)
  assert.equal(r.trainBrier, 0.808201) // cap = .50 + .42 * .95 = .899
  assert.equal(r.model.capSpan, 0.42)
  assert.deepEqual(r.model.weights, [1, 0.6, 0.4], 'second/third source weights cannot move with one source')
  assert.equal(r.model.source, 'fitted')
  assert.equal(typeof r.model.updatedAt, 'number')
  const again = fitModel(losingSamples(20))
  assert.equal(again.trainBrier, r.trainBrier)
  assert.equal(again.model.capSpan, r.model.capSpan)
})

s.test('fitModel: all-winning samples yield no improvement and keep the base knobs', () => {
  const r = fitModel(winningSamples(20))
  assert.equal(r.ok, true)
  assert.equal(r.trainBrier, 0.005256) // (1 - .9275)^2
  assert.equal(r.model.capSpan, 0.45)
})

s.test('fitModel: custom base model is respected as the starting point', () => {
  const base = cloneModel({ capSpan: 0.4 })
  const r = fitModel(losingSamples(20), { base })
  assert.equal(r.ok, true)
  assert.ok(r.model.capSpan <= 0.4, 'starts from the supplied base, not the default')
})

s.test('evaluateLearning: below MIN_SAMPLES holds with a sample count and current metrics', () => {
  const r = evaluateLearning(losingSamples(10))
  assert.equal(r.ok, false)
  assert.equal(r.verdict, 'hold')
  assert.equal(r.code, 'NOT_ENOUGH_SAMPLES')
  assert.equal(r.samples, 10)
  assert.equal(r.weak, 0)
  assert.deepEqual(r.current, { n: 10, wins: 0, hitRate: 0, brier: 0.860256 })
})

s.test('evaluateLearning: 20 samples split 14/6 and hold out too few to judge', () => {
  const r = evaluateLearning(losingSamples(20))
  assert.equal(r.ok, false)
  assert.equal(r.code, 'HOLDOUT_TOO_SMALL')
  assert.equal(r.samples, 20)
  assert.deepEqual(r.holdout, { n: 6, wins: 0, hitRate: 0, brier: 0.860256 })
})

s.test('evaluateLearning: 28 samples split 19/9 but the training slice is too small to fit', () => {
  const r = evaluateLearning(losingSamples(28))
  assert.equal(r.ok, false)
  assert.equal(r.verdict, 'hold')
  assert.equal(r.code, 'NOT_ENOUGH_SAMPLES') // fitModel(train=19) rejects
  assert.equal(r.samples, 28)
})

s.test('evaluateLearning: a consistent losing sample sets the model on the holdout', () => {
  const r = evaluateLearning(losingSamples(30), { now: NOW })
  assert.equal(r.ok, true)
  assert.equal(r.verdict, 'apply')
  assert.equal(r.samples, 30)
  assert.equal(r.at, NOW)
  assert.deepEqual(r.train, { n: 21, before: 0.860256, brier: 0.808201 })
  assert.equal(r.holdout.n, 9)
  assert.deepEqual(r.holdout.before, { n: 9, wins: 0, hitRate: 0, brier: 0.860256 })
  assert.deepEqual(r.holdout.after, { n: 9, wins: 0, hitRate: 0, brier: 0.808201 })
  assert.equal(r.drift, 0.03)
  assert.equal(r.candidate.capSpan, 0.42)
  assert.equal(r.current.capSpan, 0.45)
  assert.deepEqual(r.diff, ['capSpan 0.45 → 0.42'])
  assert.equal(r.reason, '留出集 Brier 0.8603 → 0.8082，改善 0.0521')
})

s.test('evaluateLearning: a consumed holdout cannot judge a second candidate', () => {
  const first = evaluateLearning(losingSamples(30), { now: NOW })
  assert.equal(first.ok, true)
  assert.equal(first.holdoutKeys.length, 9)
  const second = evaluateLearning(losingSamples(30), { now: NOW, consumedHoldout: first.holdoutKeys })
  assert.equal(second.ok, false)
  assert.equal(second.code, 'HOLDOUT_EXHAUSTED')
  assert.match(second.message, /旧的留出样本已消耗/)
})

s.test('evaluateLearning: all-winning history misses the Brier margin and holds', () => {
  const r = evaluateLearning(winningSamples(30), { now: NOW })
  assert.equal(r.ok, false)
  assert.equal(r.verdict, 'hold')
  assert.equal(r.samples, 30)
  assert.equal(r.holdout.before.brier, 0.005256)
  assert.equal(r.holdout.after.brier, 0.005256)
  assert.match(r.reason, /没有达到 0\.005 的改善门槛/)
})

s.test('evaluateLearning: weak samples are excluded and counted, even when 30 are stored', () => {
  const samples = [...losingSamples(15), ...losingSamples(15).map((x) => ({ ...x, weak: true }))]
  const r = evaluateLearning(samples)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'NOT_ENOUGH_SAMPLES')
  assert.equal(r.samples, 15)
  assert.equal(r.weak, 15)
})

// -------------------------------------------------------------- apply/revert

s.test('applyModel: refuses an evaluation that did not pass the walk-forward gate', () => {
  const state = defaultLearningState()
  assert.deepEqual(applyModel(state, null), { ok: false, code: 'NOT_VALIDATED', message: '这次评估没有通过走查验证，不能应用。先跑 lb_learn action=evaluate。' })
  assert.equal(applyModel(state, { ok: false }).code, 'NOT_VALIDATED')
  assert.equal(state.generation, 0)
  assert.equal(state.history.length, 0)
})

s.test('applyModel: bumps the generation and records the full audit entry', () => {
  const state = defaultLearningState()
  state.samples = losingSamples(30)
  const evaluation = evaluateLearning(state.samples, { now: NOW })
  const r = applyModel(state, evaluation, { now: NOW, note: '  keep it  ' })
  assert.equal(r.ok, true)
  assert.equal(state.holdoutSeen.length, 9, 'the rows that judged this generation are consumed')
  assert.equal(r.ok, true)
  assert.equal(state.generation, 1)
  assert.equal(state.model.generation, 1)
  assert.equal(state.model.source, 'fitted')
  assert.equal(state.model.capSpan, 0.42)
  assert.equal(state.model.updatedAt, NOW)
  assert.equal(r.entry.action, 'apply')
  assert.equal(r.entry.generation, 1)
  assert.equal(r.entry.from.source, 'default')
  assert.equal(r.entry.to.source, 'fitted')
  assert.deepEqual(r.entry.metrics, {
    samples: 30, trainBrier: 0.808201, holdoutBefore: 0.860256, holdoutAfter: 0.808201, drift: 0.03,
  })
  assert.deepEqual(r.entry.diff, ['capSpan 0.45 → 0.42'])
  assert.equal(r.entry.note, '  keep it  ')
  assert.equal(r.entry.revertedBy, null)
  assert.equal(state.history.length, 1)
})

s.test('applyModel: notes are truncated to 200 chars and history is capped at 40', () => {
  const state = defaultLearningState()
  state.history = Array.from({ length: 39 }, (_, i) => ({ action: 'old', n: i }))
  state.samples = losingSamples(30)
  const evaluation = evaluateLearning(state.samples)
  const r = applyModel(state, evaluation, { note: 'x'.repeat(250) })
  assert.equal(r.entry.note.length, 200)
  assert.equal(state.history.length, 40)
  assert.equal(applyModel(state, evaluation).code, 'STALE_EVALUATION')
  assert.equal(state.generation, 1)
  state.samples = losingSamples(60)
  const second = evaluateLearning(state.samples, { current:state.model, consumedHoldout:state.holdoutSeen })
  assert.equal(applyModel(state, second).ok, true)
  assert.equal(state.history.length, 40)
  assert.equal(state.history.at(-1).action, 'apply')
  assert.equal(state.generation, 2)
})

s.test('revertModel: nothing to revert on a fresh state', () => {
  const state = defaultLearningState()
  const r = revertModel(state)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'NOTHING_TO_REVERT')
  assert.equal(state.generation, 0)
})

s.test('revertModel: one apply can be reverted exactly once and restores the prior model', () => {
  const state = defaultLearningState()
  state.samples = losingSamples(30)
  applyModel(state, evaluateLearning(state.samples), { now: NOW })
  const r = revertModel(state, { now: NOW + 1000 })
  assert.equal(r.ok, true)
  assert.equal(state.generation, 2)
  assert.equal(state.model.source, 'reverted')
  assert.equal(state.model.capSpan, 0.45, 'restored the pre-apply model')
  assert.equal(state.model.generation, 2)
  assert.equal(r.entry.action, 'revert')
  assert.equal(r.entry.note, '回滚到调整前的模型（第 1 代）')
  assert.equal(state.history[0].revertedBy, 2)
  const again = revertModel(state, { now: NOW + 2000 })
  assert.equal(again.ok, false)
  assert.equal(again.code, 'NOTHING_TO_REVERT')
  assert.equal(state.generation, 2)
})

s.test('revertModel: with two applies it reverts the latest one only', () => {
  const state = defaultLearningState()
  state.samples = losingSamples(30)
  assert.equal(applyModel(state, evaluateLearning(state.samples), { now: NOW }).ok,true)
  state.samples = losingSamples(60)
  const second = evaluateLearning(state.samples, { current:state.model, consumedHoldout:state.holdoutSeen })
  assert.equal(applyModel(state, second, { now: NOW + 1 }).ok,true)
  const r = revertModel(state, { now: NOW + 2 })
  assert.equal(r.ok, true)
  assert.equal(state.model.capSpan, 0.42, 'restores the model the second apply replaced')
  assert.equal(state.history.filter((e) => e.action === 'apply').length, 2)
  assert.equal(state.history.at(-1).action, 'revert')
  assert.equal(revertModel(state).ok,true)
  assert.equal(state.model.capSpan,0.45)
  assert.equal(revertModel(state).code,'NOTHING_TO_REVERT')
})

// ------------------------------------------------------------- normalizeSample

s.test('normalizeSample: full sample is normalized field by field', () => {
  const n = normalizeSample({
    at: NOW, source: 'trade', role: 'long', pipelineId: 'pl000001', symbol: '700.hk',
    claimed: 0.9, snapshot: GOOD_SNAPSHOT, win: true, pnl: 12.34567,
    priceSource: 'market', baseSource: 'market', ref: 'r1',
  })
  assert.deepEqual(n, {
    at: NOW,
    source: 'trade',
    role: 'long',
    pipelineId: 'PL000001',
    symbol: '700.hk',
    claimed: 0.9,
    snapshot: [{ tier: 'filing', freshness: 1, site: 'hkex', direction: 'bullish', verified: true }],
    win: true,
    effective: null,
    pnl: 12.3457,
    priceSource: 'market',
    priceWeak: false,
    baseSource: 'market',
    weak: false,
    weakReasons: [],
    ref: 'r1',
  })
})

s.test('normalizeSample: empty sample degrades to a weak forecast sample', () => {
  const n = normalizeSample({})
  assert.equal(n.source, 'forecast')
  assert.equal(n.role, null)
  assert.equal(n.pipelineId, null)
  assert.equal(n.symbol, null)
  assert.equal(n.claimed, null)
  assert.deepEqual(n.snapshot, [])
  assert.equal(n.win, null, 'a missing outcome is not a loss')
  assert.equal(n.pnl, null)
  assert.equal(n.weak, true)
  assert.deepEqual(n.weakReasons, ['no-snapshot', 'no-claimed', 'no-outcome'])
  assert.ok(Math.abs(n.at - Date.now()) < 5000, 'defaults to the current clock')
})

s.test('normalizeSample: snapshot entries are clamped and bad tiers become unknown', () => {
  const items = Array.from({ length: 7 }, (_, i) => ({
    tier: i === 0 ? 'bogus' : 'filing', freshness: i === 1 ? 9 : i === 2 ? -3 : 0.5,
    site: 'x'.repeat(100), direction: i === 3 ? 'sideways' : 'bullish', verified: i === 0 ? 'yes' : true,
  }))
  const n = normalizeSample({ claimed: 0.7, snapshot: items, win: true })
  assert.equal(n.snapshot.length, 6, 'at most six sources are kept')
  assert.equal(n.snapshot[0].tier, 'unknown')
  assert.equal(n.snapshot[0].verified, false, 'only a real true counts as verified')
  assert.equal(n.snapshot[1].freshness, 1)
  assert.equal(n.snapshot[2].freshness, 0.05)
  assert.equal(n.snapshot[3].direction, 'neutral')
  assert.equal(n.snapshot[0].site.length, 80)
  assert.equal(n.weak, false, 'a labeled snapshot with claimed confidence is usable')
})

s.test('normalizeSample: weak reasons accumulate from source, base and claimed', () => {
  const n = normalizeSample({
    claimed: 0, snapshot: GOOD_SNAPSHOT, priceSource: '调用方报价', baseSource: 'caller', ref: 'w1', win: true,
  })
  assert.equal(n.claimed, null)
  assert.equal(n.priceWeak, false)
  assert.equal(n.weak, true)
  assert.deepEqual(n.weakReasons, ['caller-price', 'base caller', 'no-claimed'])

  const flagged = normalizeSample({ claimed: 0.6, snapshot: GOOD_SNAPSHOT, priceWeak: true, win: true })
  assert.deepEqual(flagged.weakReasons, ['caller-price'])

  const stored = normalizeSample({ claimed: 0.6, snapshot: GOOD_SNAPSHOT, weak: true, win: true })
  assert.deepEqual(stored.weakReasons, ['stored-weak'])
  assert.equal(stored.weak, true)
})

s.test('normalizeSample: out-of-range claimed confidence and oversized refs are clipped', () => {
  const n = normalizeSample({ claimed: 1.5, ref: 'r'.repeat(60) })
  assert.equal(n.claimed, null)
  assert.equal(n.ref.length, 40)
  assert.equal(normalizeSample({ claimed: 0.5 }).claimed, 0.5)
})

s.test('an unlabeled sample is skipped, never counted as a loss', () => {
  const n = normalizeSample({ claimed: 0.8, snapshot: GOOD_SNAPSHOT, win: undefined })
  assert.equal(n.win, null)
  assert.ok(n.weakReasons.includes('no-outcome'))
  const r = fitSamples([n, normalizeSample({ claimed: 0.8, snapshot: GOOD_SNAPSHOT, win: true })])
  assert.equal(r.settled, 1, 'only the labeled row is settled')
  assert.equal(r.usable.length, 1)
})

s.test('fitSamples: usable excludes open and weak samples but counts weak ones', () => {
  const settled = [{ win: true }, { win: false }, { win: false, weak: true }]
  const open = { win: undefined }
  const r = fitSamples([...settled, open])
  assert.equal(r.settled, 3)
  assert.equal(r.usable.length, 2)
  assert.equal(r.weak, 1)
  assert.deepEqual(fitSamples([]), { usable: [], weak: 0, settled: 0 })
  assert.deepEqual(fitSamples(null), { usable: [], weak: 0, settled: 0 })
})

s.test('appendSample: deduplicates by ref+source and trims to MAX_SAMPLES', () => {
  const state = defaultLearningState()
  const first = appendSample(state, { claimed: 0.7, snapshot: GOOD_SNAPSHOT, ref: 'A' })
  const again = appendSample(state, { claimed: 0.9, snapshot: GOOD_SNAPSHOT, ref: 'A' })
  assert.equal(state.samples.length, 1, 'same ref+source is not appended twice')
  assert.equal(again, first)
  appendSample(state, { claimed: 0.7, snapshot: GOOD_SNAPSHOT, ref: 'A2' })
  appendSample(state, { claimed: 0.7, snapshot: GOOD_SNAPSHOT }) // no ref: always appended
  appendSample(state, { claimed: 0.7, snapshot: GOOD_SNAPSHOT })
  assert.equal(state.samples.length, 4)

  for (let i = 0; i < MAX_SAMPLES + 5; i += 1) appendSample(state, { claimed: 0.6, snapshot: GOOD_SNAPSHOT, ref: `r${i}` })
  assert.equal(state.samples.length, MAX_SAMPLES)
  assert.equal(state.samples[0].ref, 'r5', 'oldest samples are spliced off')
})

s.test('sampleFromForecast: only settled win/loss forecasts become samples', () => {
  assert.equal(sampleFromForecast({ outcome: 'open' }), null)
  assert.equal(sampleFromForecast({ outcome: 'flat' }), null)
  assert.equal(sampleFromForecast(null), null)
  const n = sampleFromForecast({
    id: 'F000001', outcome: 'win', role: 'short', pipelineId: 'pl000002', symbol: '700.HK',
    effectiveConfidence: 0.8, confidence: 0.6, evidenceSnapshot: GOOD_SNAPSHOT,
    settledAt: NOW, priceSource: 'market', baseSource: 'market',
  })
  assert.equal(n.source, 'forecast')
  assert.equal(n.ref, 'F000001')
  assert.equal(n.at, NOW)
  assert.equal(n.claimed, 0.6, 'claimed is the number the caller stated')
  assert.equal(n.effective, 0.8, 'the evidence cap is stored separately')
  assert.equal(n.win, true)
  assert.equal(n.pipelineId, 'PL000002')
  assert.equal(n.weak, false, 'priceWeak is not inherited by default')
  const weak = sampleFromForecast({ id: 'F2', outcome: 'loss', confidence: 0.7, settledAt: NOW })
  assert.equal(weak.win, false)
  assert.equal(weak.claimed, 0.7)
  assert.deepEqual(weak.weakReasons, ['no-snapshot'])
})

// ------------------------------------------------------------- persistence

s.test('defaultLearningState: a clean, generation-0 default model', () => {
  const state = defaultLearningState()
  assert.equal(state.version, 1)
  assert.equal(state.generation, 0)
  assert.deepEqual(state.samples, [])
  assert.deepEqual(state.history, [])
  assert.equal(state.model.source, 'default')
  assert.notEqual(state.model, DEFAULT_MODEL)
})

s.test('loadLearning: missing file returns the default state without notes', () => {
  const file = join(s.dir('learn'), 'learning.json')
  const r = loadLearning(file)
  assert.equal(r.file, file)
  assert.deepEqual(r.notes, [])
  assert.equal(r.recovered, null)
  assert.equal(r.state.generation, 0)
  assert.equal(r.state.model.capSpan, 0.45)
})

s.test('saveLearning/loadLearning: a fitted state survives a round trip', () => {
  const file = join(s.dir('learn'), 'nested', 'learning.json')
  const state = defaultLearningState()
  state.samples = losingSamples(30)
  applyModel(state, evaluateLearning(state.samples, { now: NOW }), { now: NOW, note: 'note' })
  assert.equal(saveLearning(file, state), true)
  const r = loadLearning(file)
  assert.equal(r.recovered, null)
  assert.equal(r.state.generation, 1)
  assert.equal(r.state.model.capSpan, 0.42)
  assert.equal(r.state.model.generation, 1)
  assert.equal(r.state.samples.length, 30)
  assert.equal(r.state.history.length, 1)
  assert.equal(r.state.history[0].action, 'apply')
  assert.deepEqual(r.notes, ['置信度模型已恢复到第 1 代（1 条调整历史）'])
})

s.test('loadLearning: a corrupt file is renamed and replaced with the default model', () => {
  const dir = s.dir('learn')
  const file = join(dir, 'learning.json')
  writeFileSync(file, 'not json at all', 'utf8')
  const r = loadLearning(file)
  assert.deepEqual(r.notes, ['置信度模型文件坏了，已改名并回到默认模型'])
  assert.ok(r.recovered.startsWith(`${file}.corrupt-`))
  assert.equal(existsSync(file), false, 'the bad file is moved out of the way')
  assert.equal(existsSync(r.recovered), true)
  assert.equal(r.state.model.source, 'default')
})

s.test('loadLearning: a non-object JSON payload counts as corrupt', () => {
  const dir = s.dir('learn')
  const file = join(dir, 'learning.json')
  writeFileSync(file, '5', 'utf8')
  const r = loadLearning(file)
  assert.ok(r.recovered.startsWith(`${file}.corrupt-`))
  assert.equal(r.state.generation, 0)
})

s.test('loadLearning: an out-of-box stored model is reset to default but keeps the generation', () => {
  const file = s.json('learning.json', {
    generation: 5,
    model: { generation: 5, capSpan: 0.9, tiers: { filing: 0.1 } },
    samples: [],
    history: [],
  })
  const r = loadLearning(file)
  assert.equal(r.recovered, null)
  assert.equal(r.state.generation, 5)
  assert.equal(r.state.model.source, 'default')
  assert.equal(r.state.model.capSpan, 0.45)
  assert.equal(r.state.model.generation, 5)
  assert.equal(r.state.model._clipped, true)
  assert.equal(r.notes.length, 2)
  assert.match(r.notes[0], /已重置为默认模型（第 5 代编号保留/)
  assert.match(r.notes[1], /已恢复到第 5 代/)
})

s.test('loadLearning: stored samples and history are capped at their limits', () => {
  const file = s.json('learning.json', {
    generation: 0,
    samples: Array.from({ length: MAX_SAMPLES + 3 }, () => ({ claimed: 0.6, snapshot: GOOD_SNAPSHOT })),
    history: Array.from({ length: MAX_HISTORY + 3 }, (_, i) => ({ action: 'apply', n: i })),
  })
  const r = loadLearning(file)
  assert.equal(r.state.samples.length, MAX_SAMPLES)
  assert.equal(r.state.history.length, MAX_HISTORY)
  assert.equal(r.state.history[0].n, 3)
})

s.test('saveLearning: returns false when the target cannot be replaced', () => {
  const targetDir = s.dir('learn')
  assert.equal(saveLearning(targetDir, defaultLearningState()), false, 'renaming a file over a directory fails')
})

s.test('stale, forged or already consumed assessments cannot alter the model', () => {
  for (const change of [
    (st, ev) => { ev.candidate.capSpan = 0.41 },
    (st, ev) => { ev.holdout.after.brier = 0 },
    (st, ev) => { st.holdoutSeen.push(ev.holdoutKeys[0]) },
    st => { st.samples[0].symbol = 'OTHER' },
  ]) {
    const state = defaultLearningState()
    state.samples = losingSamples(30)
    const preview = evaluateLearning(state.samples)
    change(state, preview)
    const before = structuredClone(state)
    assert.equal(applyModel(state,preview).code,'STALE_EVALUATION')
    assert.deepEqual(state,before)
  }
})

s.test('duplicate outcomes and retimestamped holdouts cannot train and validate twice', () => {
  const rows = losingSamples(30).map((row,i)=>({...row,source:'trade',ref:'P'+i}))
  const first = evaluateLearning(rows)
  assert.equal(first.ok,true)
  assert.equal(evaluateLearning([...rows,{...rows[0],at:NOW+99}]).code,'SAMPLE_IDENTITY')
  const changed = rows.map(row=>({...row,at:row.at+1000}))
  assert.equal(evaluateLearning(changed,{consumedHoldout:first.holdoutKeys}).code,'HOLDOUT_EXHAUSTED')
})

s.test('revert checks historical parameters after restart and never resets consumed rows', () => {
  const state = defaultLearningState()
  state.samples = losingSamples(30)
  assert.ok(applyModel(state,evaluateLearning(state.samples)).ok)
  const file = join(s.dir('rollback'), 'learning.json')
  assert.ok(saveLearning(file,state))
  const valid = loadLearning(file).state
  for (const change of [st=>{ st.history[0].from.capFloor = 0.95 },st=>{ st.history[0].from.capSpan = 0.4 },
    st=>{ st.history[0].to.weights[2] = 0.55 }, st=>{ st.model.capSpan = 0.44 }, st=>{ delete st.history[0].from }]) {
    const broken = structuredClone(valid)
    change(broken)
    const before = structuredClone(broken)
    assert.equal(revertModel(broken).code,'HISTORY_MISMATCH')
    assert.deepEqual(broken,before)
  }
  assert.ok(revertModel(valid).ok)
  assert.equal(evaluateLearning(valid.samples,{current:valid.model,consumedHoldout:valid.holdoutSeen}).code,'HOLDOUT_EXHAUSTED')
})

s.test('replaying the same samples yields the same candidate', () => {
  const first = evaluateLearning(losingSamples(30), { now: NOW })
  const second = evaluateLearning(losingSamples(30), { now: NOW })
  // `updatedAt` is wall-clock metadata, not a fitted parameter: compare the model
  // itself through the fields the replay must reproduce.
  assert.equal(second.candidate.capSpan, first.candidate.capSpan)
  assert.equal(second.candidate.capFloor, first.candidate.capFloor)
  assert.deepEqual(second.holdout, first.holdout)
  assert.deepEqual(second.diff, first.diff)
})

await s.run()

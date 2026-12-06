// White-box tests for lib/evidence.js: source tiering, time decay, aggregation
// into a confidence cap, and the confidence gate itself. Every time-dependent
// helper is called with a fixed `now`; only the async URL verifier uses the wall
// clock internally (and only paths that return before any network I/O are used).
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import {
  CAP_CEILING, CAP_FLOOR, MAX_EVIDENCE, MAX_SUMMARY, MAX_TITLE, MIN_CONFIDENCE,
  TARGET_CONFIDENCE, TIERS, UNVERIFIED_CAP, VERIFY_MAX_BYTES, VERIFY_TIMEOUT_MS,
  addEvidence, addVerifiedEvidence, aggregate, calibrationDelta, capFor, capFromSnapshot,
  classify, defaultEvidenceState, dropEvidence, freshness, hostOf, loadEvidence,
  resolveConfidence, resolveIds, saveEvidence, scopeCounts, scoreEvidence, siteKey,
  tierBase, toMillis, verifyEvidenceUrl,
} from '../../lib/evidence.js'

const s = suite('evidence')

const NOW = Date.parse('2026-11-27T06:00:00Z')
const HOUR = 3_600_000
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-12, message || `expected ${expected}, got ${actual}`)

/** A stored item inside the defaults of aggregate(): wire, verified, fresh. */
const wireItem = (over = {}) => ({
  id: 'E000001',
  url: 'https://www.reuters.com/business/a',
  tier: 'wire',
  verified: true,
  publishedAt: NOW,
  direction: 'neutral',
  ...over,
})

/** Same shape but a filing host (0.95). */
const filingItem = (over = {}) => ({
  id: 'E000002',
  url: 'https://www.hkexnews.hk/listedco/listconews/2026/x.pdf',
  tier: 'filing',
  verified: true,
  publishedAt: NOW,
  direction: 'neutral',
  ...over,
})

// ------------------------------------------------------------------ constants

s.test('公开常量与 TIERS 分级表是精确值', () => {
  assert.equal(CAP_FLOOR, 0.5)
  assert.equal(CAP_CEILING, 0.95)
  assert.equal(UNVERIFIED_CAP, 0.6)
  assert.equal(MAX_EVIDENCE, 200)
  assert.equal(MAX_TITLE, 200)
  assert.equal(MAX_SUMMARY, 600)
  assert.equal(VERIFY_TIMEOUT_MS, 8000)
  assert.equal(VERIFY_MAX_BYTES, 256 * 1024)
  assert.equal(MIN_CONFIDENCE, 0.65)
  assert.equal(TARGET_CONFIDENCE, 0.9)
  assert.deepEqual(Object.keys(TIERS).sort(), [
    'company', 'filing', 'internal', 'media', 'social', 'unknown', 'wire',
  ])
  assert.deepEqual(TIERS.filing, { base: 0.95, halfLifeH: 720, label: '交易所/监管披露' })
  assert.deepEqual(TIERS.wire, { base: 0.8, halfLifeH: 48, label: '通讯社/专业财经' })
  assert.deepEqual(TIERS.unknown, { base: 0.3, halfLifeH: 6, label: '来源不明' })
})

// -------------------------------------------------------------------- hostOf

s.test('hostOf 去掉 www/m/mobile 前缀并小写化', () => {
  assert.equal(hostOf('https://www.hkexnews.hk/listedco/x'), 'hkexnews.hk')
  assert.equal(hostOf('m.eastmoney.com/news/1'), 'eastmoney.com')
  assert.equal(hostOf('WWW.HKEXNEWS.HK/foo'), 'hkexnews.hk')
  assert.equal(hostOf('mobile.foo.com/bar'), 'foo.com')
  assert.equal(hostOf('https://user:pass@www.sec.gov/x'), 'sec.gov')
})

s.test('hostOf 对空值与非法 URL 返回空串而不是抛错', () => {
  assert.equal(hostOf(''), '')
  assert.equal(hostOf('   '), '')
  assert.equal(hostOf(null), '')
  assert.equal(hostOf(undefined), '')
  assert.equal(hostOf('http://'), '')
})

// -------------------------------------------------------------------- siteKey

s.test('siteKey 把子域收敛到站点，多级后缀取三段', () => {
  assert.equal(siteKey('news.sina.com.cn'), 'sina.com.cn')
  assert.equal(siteKey('hkexnews.hk'), 'hkexnews.hk')
  assert.equal(siteKey('a.b.com.hk'), 'b.com.hk')
  assert.equal(siteKey('foo.bar.co.uk'), 'bar.co.uk')
  assert.equal(siteKey('localhost'), 'localhost')
  assert.equal(siteKey('www.sec.gov'), 'sec.gov')
})

s.test('siteKey 空输入返回空串', () => {
  assert.equal(siteKey(''), '')
  assert.equal(siteKey(null), '')
})

// ------------------------------------------------------------------- classify

s.test('classify 按域名+路径识别 filing / wire / media / social', () => {
  assert.equal(classify({ url: 'https://www.hkexnews.hk/listedco/listconews/2026/x.pdf' }), 'filing')
  assert.equal(classify({ url: 'https://www.sec.gov/Archives/edgar/data/1/x.htm' }), 'filing')
  assert.equal(classify({ url: 'https://www.reuters.com/business/a' }), 'wire')
  assert.equal(classify({ url: 'https://finance.sina.com.cn/news/2026/x.shtml' }), 'media')
  assert.equal(classify({ url: 'https://x.com/user/status/1' }), 'social')
})

s.test('classify 主机命中但路径不命中时降为 unknown', () => {
  assert.equal(classify({ url: 'https://www.hkexnews.hk/about' }), 'unknown')
  assert.equal(classify({ url: 'https://www.reuters.com/' }), 'unknown')
  assert.equal(classify({ url: 'https://example.com/x' }), 'unknown')
  assert.equal(classify({}), 'unknown')
})

s.test('classify 拒绝短链主机，即使调用方声明了 kind', () => {
  assert.equal(classify({ url: 'https://bit.ly/abc', kind: 'filing' }), 'unknown')
})

s.test('显式 kind 只能降级，不能把陌生域名升成 filing', () => {
  // Host known as media; declaring filing must not raise it.
  assert.equal(classify({ url: 'https://finance.sina.com.cn/news/x', kind: 'filing' }), 'media')
  // Unknown host: declaring filing yields unknown, not filing.
  assert.equal(classify({ url: 'https://example.com/x', kind: 'filing' }), 'unknown')
  // No URL, internal reasoning is the one kind with no host requirement.
  assert.equal(classify({ kind: 'internal' }), 'internal')
  assert.equal(classify({ kind: 'filing' }), 'unknown')
  // 'unknown' kind means "let the URL decide".
  assert.equal(classify({ url: 'https://www.reuters.com/business/a', kind: 'unknown' }), 'wire')
})

// ------------------------------------------------------------------ freshness

s.test('freshness 用固定 now 计算半衰期', () => {
  assert.equal(freshness(NOW, 24, NOW), 1)
  assert.equal(freshness(NOW - 24 * HOUR, 24, NOW), 0.5)
  assert.equal(freshness(NOW - 48 * HOUR, 24, NOW), 0.25)
  assert.equal(freshness(NOW - 3 * HOUR, 6, NOW), 0.5 ** 0.5)
  assert.equal(freshness(NOW + HOUR, 24, NOW), 1, '未来的发布时间按最新处理')
  assert.equal(freshness(null, 24, NOW), 0.5, '没有日期是未知，不是最新')
  assert.equal(freshness(NOW - 200 * 24 * HOUR, 24, NOW), 0.05, '衰减有 5% 地板')
  // ISO strings go through toMillis().
  assert.equal(freshness('2026-11-26T06:00:00Z', 24, NOW), 0.5)
})

// ------------------------------------------------------------------- toMillis

s.test('toMillis 接受毫秒、秒级数字串与 ISO 日期', () => {
  assert.equal(toMillis(1700000000000), 1700000000000)
  assert.equal(toMillis('1700000000'), 1700000000000)
  assert.equal(toMillis('1700000000000'), 1700000000000)
  assert.equal(toMillis('2026-01-01T00:00:00Z'), 1767225600000)
})

s.test('toMillis 对空值与不可解析文本返回 null', () => {
  assert.equal(toMillis(''), null)
  assert.equal(toMillis(null), null)
  assert.equal(toMillis(undefined), null)
  assert.equal(toMillis('nope'), null)
  assert.equal(toMillis('not-a-date'), null)
})

// ------------------------------------------------------------------ tierBase

s.test('tierBase 返回内置分数，未知 tier 落到 unknown', () => {
  assert.equal(tierBase('filing'), 0.95)
  assert.equal(tierBase('wire'), 0.8)
  assert.equal(tierBase('unknown'), 0.3)
  assert.equal(tierBase('bogus'), 0.3)
  assert.equal(tierBase(null), 0.3)
})

s.test('tierBase 采纳模型覆盖并夹取到 [0,1]', () => {
  assert.equal(tierBase('filing', { tiers: { filing: 0.7 } }), 0.7)
  assert.equal(tierBase('filing', { tiers: { filing: 2 } }), 1)
  assert.equal(tierBase('filing', { tiers: { filing: -1 } }), 0)
  assert.equal(tierBase('filing', { tiers: { filing: 'junk' } }), 0.95)
})

// -------------------------------------------------------------- scoreEvidence

s.test('scoreEvidence 未验证时只拿一半权重', () => {
  const normal = scoreEvidence({
    url: 'https://www.hkexnews.hk/listedco/x',
    publishedAt: NOW,
    now: NOW,
    verified: true,
  })
  assert.deepEqual(normal, {
    tier: 'filing',
    tierLabel: '交易所/监管披露',
    base: 0.95,
    freshness: 1,
    score: 0.95,
    verified: true,
  })
  const unverified = scoreEvidence({
    url: 'https://www.hkexnews.hk/listedco/x',
    publishedAt: NOW,
    now: NOW,
    verified: false,
  })
  assert.equal(unverified.score, 0.475)
  assert.equal(unverified.verified, false)
})

s.test('scoreEvidence 组合 tier 覆盖、时效与空 URL', () => {
  const model = scoreEvidence({
    url: 'https://www.reuters.com/business/a',
    publishedAt: NOW - 24 * HOUR,
    now: NOW,
    verified: true,
    model: { tiers: { wire: 1 } },
  })
  assert.equal(model.tier, 'wire')
  assert.equal(model.base, 1)
  near(model.freshness, 0.5 ** 0.5)
  near(model.score, 0.5 ** 0.5)
  // No URL + no internal kind cannot earn a tier.
  const noUrl = scoreEvidence({ publishedAt: NOW, now: NOW })
  assert.equal(noUrl.tier, 'unknown')
  assert.equal(noUrl.score, 0.15) // 0.30 * 1 * 0.5
})

// ------------------------------------------------------------------- aggregate

s.test('aggregate 空输入返回 0.5 地板与零独立来源', () => {
  assert.deepEqual(aggregate([], { now: NOW, symbol: '700.HK' }), {
    strength: 0,
    cap: 0.5,
    independent: 0,
    conflict: false,
    used: [],
    verifiedShare: 0,
    unverified: 0,
  })
})

s.test('aggregate 单条已验证 wire 得到精确 strength/cap', () => {
  const out = aggregate([wireItem()], { now: NOW })
  assert.equal(out.strength, 0.8)
  near(out.cap, 0.86)
  assert.equal(out.independent, 1)
  assert.equal(out.conflict, false)
  assert.equal(out.verifiedShare, 1)
  assert.equal(out.unverified, 0)
  assert.equal(out.unverifiedCap, false)
  assert.deepEqual(out.used, [{
    id: 'E000001',
    site: 'reuters.com',
    tier: 'wire',
    score: 0.8,
    freshness: 1,
    direction: 'neutral',
    verified: true,
    scoped: 'symbol',
  }])
})

s.test('aggregate 全部未验证时封顶 0.60 并标记 unverifiedCap', () => {
  const out = aggregate([wireItem({ verified: false })], { now: NOW })
  assert.equal(out.strength, 0.4)
  assert.equal(out.cap, 0.6)
  assert.equal(out.unverified, 1)
  assert.equal(out.verifiedShare, 0)
  assert.equal(out.unverifiedCap, true)
})

s.test('aggregate 两条不同站点已验证：加权 + 独立加分', () => {
  const out = aggregate([wireItem(), filingItem()], { now: NOW })
  assert.equal(out.independent, 2)
  near(out.strength, 0.92375)
  near(out.cap, 0.9156875)
  assert.equal(out.used[0].tier, 'filing')
  assert.equal(out.used[1].tier, 'wire')
})

s.test('aggregate 同一站点只算一条，取最高分', () => {
  const out = aggregate([
    wireItem({ id: 'E000001' }),
    wireItem({ id: 'E000003', publishedAt: NOW - 48 * HOUR }),
  ], { now: NOW })
  assert.equal(out.independent, 1)
  assert.equal(out.used.length, 1)
  assert.equal(out.strength, 0.8)
})

s.test('aggregate 方向冲突扣 0.20 分', () => {
  const out = aggregate([
    wireItem({ direction: 'bullish' }),
    filingItem({ direction: 'bearish' }),
  ], { now: NOW })
  assert.equal(out.conflict, true)
  near(out.strength, 0.72375)
  near(out.cap, 0.8256875)
})

s.test('aggregate 账户级证据按 0.7 计权并标注 scoped=account', () => {
  const out = aggregate([
    wireItem({ id: 'S1', symbol: '700.HK' }),
    filingItem({ id: 'A1', symbol: null }),
    filingItem({ id: 'S2', symbol: 'AAPL.US', url: 'https://www.sec.gov/Archives/edgar/x' }),
  ], { now: NOW, symbol: '700.HK' })
  assert.equal(out.independent, 2)
  const account = out.used.find((row) => row.id === 'A1')
  const symbolRow = out.used.find((row) => row.id === 'S1')
  assert.equal(account.scoped, 'account')
  assert.equal(account.score, 0.665)
  assert.equal(symbolRow.scoped, 'symbol')
  assert.equal(out.used.some((row) => row.id === 'S2'), false, '别的标的不计入')
  near(out.strength, 0.779375)
})

s.test('aggregate scope 只排除明确属于别的 pipeline 的证据', () => {
  const items = [
    wireItem({ id: 'E1', pipelineId: 'PL000001' }),
    filingItem({ id: 'E2', pipelineId: 'PL000002', url: 'https://www.sec.gov/Archives/edgar/x' }),
    filingItem({ id: 'E3', pipelineId: null }),
  ]
  const out = aggregate(items, { now: NOW, scope: 'pl000001' })
  assert.equal(out.independent, 2)
  assert.deepEqual(out.used.map((row) => row.id), ['E3', 'E1'])
  near(out.strength, 0.92375)
})

s.test('aggregate verificationDisabled 关闭 0.60 封顶但仍半价计分', () => {
  const out = aggregate([wireItem({ verified: false })], { now: NOW, verificationDisabled: true })
  assert.equal(out.strength, 0.4)
  assert.equal(out.cap, 0.68)
  assert.equal(out.unverifiedCap, false)
})

s.test('aggregate 优先使用登记时存的分数，只重算衰减', () => {
  const freshStore = aggregate([wireItem({ score: 0.4, freshness: 0.5 })], { now: NOW })
  assert.equal(freshStore.strength, 0.8)
  const decayed = aggregate(
    [wireItem({ score: 0.4, freshness: 0.5, publishedAt: NOW - 48 * HOUR })],
    { now: NOW },
  )
  assert.equal(decayed.used[0].score, 0.4)
  // A store written while verification was pending carries the half penalty;
  // verified now, the stored score is promoted back to full weight.
  const promoted = aggregate([wireItem({ score: 0.1, freshness: 0.5 })], { now: NOW })
  assert.equal(promoted.used[0].score, 0.8)
})

s.test('aggregate 模型参数覆盖权重、独立加分与冲突罚分', () => {
  const two = [wireItem(), filingItem()]
  const flat = aggregate(two, { now: NOW, model: { weights: [1, 1, 1] } })
  near(flat.strength, 0.905)
  const custom = aggregate(two, {
    now: NOW,
    model: { independentBonus: 0.04, independentStep: 0.01 },
  })
  near(custom.strength, 0.89375 + 0.01)
  const conflict = aggregate(
    [wireItem({ direction: 'bullish' }), filingItem({ direction: 'bearish' })],
    { now: NOW, model: { conflictPenalty: 0.1 } },
  )
  near(conflict.strength, 0.89375 + 0.03 - 0.1)
  // All-zero weights fall back to a flat mean instead of dropping sources.
  const zero = aggregate(two, { now: NOW, model: { weights: [0, 0, 0] } })
  near(zero.strength, 0.905)
})

// ---------------------------------------------------------------------- capFor

s.test('capFor 是 0.50 + 0.45×strength 并夹到 [floor, 0.95]', () => {
  assert.equal(capFor(0), 0.5)
  assert.equal(capFor(1), 0.95)
  assert.equal(capFor(0.5), 0.725)
  assert.equal(capFor(-1), 0.5)
  assert.equal(capFor(2), 0.95)
  assert.equal(capFor(1, { capFloor: 0.4, capSpan: 0.5 }), 0.9)
  assert.equal(capFor(1, { capFloor: 0.5, capSpan: 1 }), 0.95)
  assert.equal(capFor(0, { capFloor: 0.6 }), 0.6)
})

// ------------------------------------------------------------------ resolveIds

s.test('resolveIds 规范化大小写并保留未知 id', () => {
  const state = defaultEvidenceState()
  state.items.push({ id: 'E000001' }, { id: 'E000002' })
  assert.deepEqual(resolveIds(state, ['e000001', ' E000002 ']), {
    items: [{ id: 'E000001' }, { id: 'E000002' }],
    unknown: [],
  })
  assert.deepEqual(resolveIds(state, ['E999999']), { items: [], unknown: ['E999999'] })
})

s.test('resolveIds 重复 id 会重复返回，非数组按空处理', () => {
  const state = defaultEvidenceState()
  state.items.push({ id: 'E000001' })
  assert.deepEqual(resolveIds(state, ['E000001', 'E000001']), {
    items: [{ id: 'E000001' }, { id: 'E000001' }],
    unknown: [],
  })
  assert.deepEqual(resolveIds(state, null), { items: [], unknown: [] })
  assert.deepEqual(resolveIds(state, 'E000001'), { items: [], unknown: [] })
  assert.deepEqual(resolveIds(state, ['']), { items: [], unknown: [] })
})

// ------------------------------------------------------------ capFromSnapshot

s.test('capFromSnapshot 空快照返回地板分', () => {
  assert.deepEqual(capFromSnapshot([]), { strength: 0, cap: 0.5, independent: 0, conflict: false })
  assert.deepEqual(capFromSnapshot(null), { strength: 0, cap: 0.5, independent: 0, conflict: false })
})

s.test('capFromSnapshot 重算分数字段，已验证保持全权重', () => {
  const out = capFromSnapshot([{ tier: 'filing', freshness: 1, verified: true, site: 'hkexnews.hk' }])
  assert.equal(out.strength, 0.95)
  near(out.cap, 0.9275)
  assert.equal(out.independent, 1)
})

s.test('capFromSnapshot 显式未验证封顶 0.60，legacy 快照保持全权重', () => {
  const unverified = capFromSnapshot([{ tier: 'filing', freshness: 1, verified: false, site: 'x' }])
  assert.equal(unverified.cap, 0.6)
  // No `verified` field at all: there is no page left to check, so no penalty.
  const legacy = capFromSnapshot([{ tier: 'wire', freshness: 1, site: 'reuters.com' }])
  assert.equal(legacy.strength, 0.8)
  near(legacy.cap, 0.86)
  // A mix with one explicit false is still "nothing verified" -> 0.60 cap.
  const mixed = capFromSnapshot([
    { tier: 'wire', freshness: 1, site: 'reuters.com' },
    { tier: 'filing', freshness: 1, verified: false, site: 'hkexnews.hk' },
  ])
  assert.equal(mixed.cap, 0.6)
})

s.test('capFromSnapshot 方向冲突、未知 tier 与站点去重', () => {
  const conflict = capFromSnapshot([
    { tier: 'filing', freshness: 1, verified: true, site: 'a', direction: 'bullish' },
    { tier: 'wire', freshness: 1, verified: true, site: 'b', direction: 'bearish' },
  ])
  assert.equal(conflict.conflict, true)
  near(conflict.strength, 0.72375)
  near(conflict.cap, 0.8256875)

  const unknown = capFromSnapshot([{ tier: 'bogus' }])
  assert.equal(unknown.strength, 0.15) // unknown 0.30 × missing freshness 0.5
  assert.equal(unknown.independent, 1)

  const deduped = capFromSnapshot([
    { tier: 'filing', freshness: 0.5, verified: true, site: 'same' },
    { tier: 'filing', freshness: 1, verified: true, site: 'same' },
  ])
  assert.equal(deduped.independent, 1)
  assert.equal(deduped.strength, 0.95)

  const clamped = capFromSnapshot([{ tier: 'filing', freshness: 5, verified: true, site: 'x' }])
  assert.equal(clamped.strength, 0.95)
})

// ---------------------------------------------------------- calibrationDelta

s.test('calibrationDelta 按结算样本数与命中率给出微调', () => {
  assert.equal(calibrationDelta(null), 0)
  assert.equal(calibrationDelta({ settled: 4, hitRate: 1 }), 0, '样本不足 5 条不调')
  assert.equal(calibrationDelta({ settled: 5, hitRate: 0.7 }), 0.03)
  assert.equal(calibrationDelta({ settled: 5, hitRate: 0.9 }), 0.03)
  assert.equal(calibrationDelta({ settled: 5, hitRate: 0.69 }), 0)
  assert.equal(calibrationDelta({ settled: 5, hitRate: 0.5 }), 0)
  assert.equal(calibrationDelta({ settled: 5, hitRate: 0.49 }), -0.05)
  assert.equal(calibrationDelta({ settled: '5', hitRate: 0.8 }), 0, 'settled 必须是数字')
  assert.equal(calibrationDelta({ settled: 5 }), 0)
})

// ---------------------------------------------------------- resolveConfidence

s.test('resolveConfidence 拒绝非法置信度并给出中文提示', () => {
  for (const value of [0, -0.1, 1.01, NaN, 'abc', null]) {
    const out = resolveConfidence(value, { cap: 0.9 })
    assert.equal(out.ok, false)
    assert.equal(out.code, 'BAD_CONFIDENCE')
    assert.equal(out.message, '置信度必须是 0~1 之间的小数（例如 0.72）。')
  }
})

s.test('resolveConfidence 低于下限返回 CONFIDENCE_TOO_LOW', () => {
  const out = resolveConfidence(0.5, { cap: 0.9 })
  assert.equal(out.ok, false)
  assert.equal(out.code, 'CONFIDENCE_TOO_LOW')
  assert.equal(out.floor, 0.65)
  assert.equal(out.cap, 0.9)
  assert.equal(out.effective, 0.5)
  assert.equal(out.message, '置信度 50% 低于下限 65%；证据不足时不要强行交易，先补充或核验来源。')
})

s.test('resolveConfidence 证据上限不足时返回 CONFIDENCE_UNSUPPORTED', () => {
  const out = resolveConfidence(0.9, { cap: 0.5 })
  assert.equal(out.ok, false)
  assert.equal(out.code, 'CONFIDENCE_UNSUPPORTED')
  assert.equal(out.cap, 0.5)
  assert.equal(out.effective, 0.5)
  assert.equal(
    out.message,
    '证据只能支撑 50% 的置信度，低于 65% 下限；先补更强的来源（交易所披露/公司公告/两家以上独立媒体）再来。',
  )
})

s.test('resolveConfidence 下限传 min 可放宽，delta 抬升上限', () => {
  const relaxed = resolveConfidence(0.5, { cap: 0.9, min: 0.4 })
  assert.equal(relaxed.ok, true)
  assert.equal(relaxed.effective, 0.5)
  assert.equal(relaxed.clamped, false)
  const delta = resolveConfidence(0.8, { cap: 0.6, delta: 0.05 })
  assert.equal(delta.ok, true)
  assert.equal(delta.cap, 0.65)
  assert.equal(delta.effective, 0.65)
  assert.equal(delta.clamped, true)
  const negative = resolveConfidence(0.9, { cap: 0.7, delta: -0.1 })
  assert.equal(negative.ok, false)
  assert.equal(negative.code, 'CONFIDENCE_UNSUPPORTED')
  assert.equal(negative.effective, 0.6)
})

s.test('resolveConfidence 把超范围 cap 夹到 [0.5, 0.95]', () => {
  const high = resolveConfidence(0.96, { cap: 2 })
  assert.equal(high.ok, true)
  assert.equal(high.cap, 0.95)
  assert.equal(high.effective, 0.95)
  assert.equal(high.clamped, true)
  const low = resolveConfidence(0.9, { cap: 0.1 })
  assert.equal(low.code, 'CONFIDENCE_UNSUPPORTED')
  assert.equal(low.cap, 0.5)
})

s.test('resolveConfidence 缺省 cap 时按证据下限封顶，而不是返回 NaN', () => {
  // cap 缺失意味着"没有提供证据"：ceiling 落到 CAP_FLOOR（0.5），
  // 于是 0.9 会被判为证据不足而不是返回 ok:true + NaN。
  const out = resolveConfidence(0.9)
  assert.equal(out.ok, false)
  assert.equal(out.code, 'CONFIDENCE_UNSUPPORTED')
  assert.equal(out.cap, 0.5)
  assert.equal(out.effective, 0.5)
  assert.equal(Number.isNaN(out.cap), false)
})

// --------------------------------------------------------- verifyEvidenceUrl
// Only pre-network paths are exercised: empty/invalid URL, non-http scheme and
// private hosts. Public hosts would need DNS + HTTP, so they are out of scope.

s.test('verifyEvidenceUrl 空输入与非法 URL 在联网前返回', async () => {
  assert.deepEqual(await verifyEvidenceUrl(''), { verified: false, reason: 'no-url' })
  assert.deepEqual(await verifyEvidenceUrl(null), { verified: false, reason: 'no-url' })
  assert.deepEqual(await verifyEvidenceUrl('http://'), { verified: false, reason: 'no-network' })
  assert.deepEqual(await verifyEvidenceUrl('not a url'), { verified: false, reason: 'no-network' })
})

s.test('verifyEvidenceUrl 拒绝非 http(s) 协议', async () => {
  assert.deepEqual(await verifyEvidenceUrl('ftp://example.com/x'), { verified: false, reason: 'bad-scheme' })
  assert.deepEqual(await verifyEvidenceUrl('javascript:alert(1)'), { verified: false, reason: 'bad-scheme' })
})

s.test('verifyEvidenceUrl 拒绝本机/私有地址，避免 SSRF', async () => {
  const hosts = [
    'http://127.0.0.1/x',
    'http://localhost/x',
    'http://localhost./x',
    'http://foo.local/x',
    'http://[::1]/x',
    'http://[fe80::1]/x',
    'http://[::ffff:127.0.0.1]/x',
    'http://2130706433/',
    'http://10.0.0.1/x',
    'http://172.16.0.1/x',
    'http://192.168.1.1/x',
    'http://192.0.2.1/x',
    'http://224.0.0.1/x',
  ]
  for (const url of hosts) {
    assert.deepEqual(await verifyEvidenceUrl(url), { verified: false, reason: 'private-host' }, url)
  }
})

s.test('verifyEvidenceUrl 不接受非港交所 XLSX 或伪装为 XLSX 的 HTML', async () => {
  const previous = globalThis.fetch
  globalThis.fetch = async () => new Response('<p>2801.HK</p>', { headers: { 'content-type': 'text/html' } })
  try {
    assert.deepEqual(await verifyEvidenceUrl('https://1.1.1.1/2801.xlsx', { symbol: '2801.HK' }),
      { verified: false, reason: 'xlsx-source-unsupported' })
  } finally { globalThis.fetch = previous }
})

// ------------------------------------------------------------------- storage

s.test('defaultEvidenceState 每次返回独立的干净状态', () => {
  const a = defaultEvidenceState()
  const b = defaultEvidenceState()
  assert.deepEqual(a, { version: 1, seq: 0, items: [] })
  assert.notEqual(a, b)
  a.items.push({ id: 'E000001' })
  assert.equal(b.items.length, 0)
})

s.test('loadEvidence 对不存在的文件返回默认状态', () => {
  const base = s.dir()
  const out = loadEvidence(join(base, 'missing.json'))
  assert.deepEqual(out.state, defaultEvidenceState())
  assert.equal(out.recovered, null)
})

s.test('loadEvidence 读取合法文件并保留 seq 与 items', () => {
  const base = s.dir()
  const file = s.json('ev.json', { version: 1, seq: 7, items: [{ id: 'E000007' }] }, base)
  const out = loadEvidence(file)
  assert.equal(out.recovered, null)
  assert.equal(out.state.seq, 7)
  assert.deepEqual(out.state.items, [{ id: 'E000007' }])
})

s.test('loadEvidence 把损坏文件改名备份并返回干净状态', () => {
  const base = s.dir()
  const file = join(base, 'ev.json')
  writeFileSync(file, '{ this is not json', 'utf8')
  const out = loadEvidence(file)
  assert.deepEqual(out.state, defaultEvidenceState())
  assert.equal(typeof out.recovered, 'string')
  assert.equal(out.recovered.startsWith(`${file}.corrupt-`), true)
  assert.equal(existsSync(file), false)
  assert.equal(existsSync(out.recovered), true)
})

s.test('loadEvidence 对缺少 items 数组的合法 JSON 也按损坏处理', () => {
  const base = s.dir()
  const file = s.json('shape.json', { version: 1, seq: 3 }, base)
  const out = loadEvidence(file)
  assert.deepEqual(out.state, defaultEvidenceState())
  assert.equal(typeof out.recovered, 'string')
})

s.test('saveEvidence 原子写入并自动建父目录，可被 loadEvidence 读回', () => {
  const base = s.dir()
  const file = join(base, 'a', 'b', 'ev.json')
  assert.equal(saveEvidence(file, { version: 1, seq: 3, items: [{ id: 'E000003' }] }), true)
  const roundtrip = loadEvidence(file)
  assert.equal(roundtrip.state.seq, 3)
  assert.deepEqual(roundtrip.state.items, [{ id: 'E000003' }])
})

s.test('saveEvidence 在目标不可写时返回 false 而不是抛错', () => {
  const base = s.dir()
  // Renaming a temp file over an existing directory cannot succeed.
  assert.equal(saveEvidence(base, defaultEvidenceState()), false)
})

// ---------------------------------------------------------------- addEvidence

s.test('addEvidence 正常登记：精确 id、分级、衰减与半价分数', async () => {
  const state = defaultEvidenceState()
  const res = addEvidence(state, {
    symbol: '700.hk',
    url: 'https://www.hkexnews.hk/listedco/listconews/2026/x.pdf',
    title: '  腾讯公告  ',
    summary: '  摘要  ',
    publishedAt: NOW - HOUR,
    direction: 'Bullish',
    kind: 'filing',
    now: NOW,
    verify: false,
  })
  assert.equal(res.ok, true)
  assert.equal(res.verified, false)
  assert.equal(res.verifyNote, 'verify-disabled')
  assert.equal(state.seq, 1)
  assert.equal(state.items.length, 1)
  const item = res.item
  const expectedFreshness = 0.5 ** (1 / 720)
  assert.equal(item.id, 'E000001')
  assert.equal(item.symbol, '700.HK')
  assert.equal(item.pipelineId, null)
  assert.equal(item.url, 'https://www.hkexnews.hk/listedco/listconews/2026/x.pdf')
  assert.equal(item.kind, 'filing')
  assert.equal(item.path, '/listedco/listconews/2026/x.pdf/')
  assert.equal(item.title, '腾讯公告')
  assert.equal(item.summary, '摘要')
  assert.equal(item.direction, 'bullish')
  assert.equal(item.publishedAt, NOW - HOUR)
  assert.equal(item.publishedAtClamped, false)
  assert.equal(item.addedAt, NOW)
  assert.equal(item.tier, 'filing')
  assert.equal(item.tierLabel, '交易所/监管披露')
  assert.equal(item.base, 0.95)
  assert.equal(item.freshness, expectedFreshness)
  assert.equal(item.score, 0.95 * expectedFreshness * 0.5)
  assert.equal(item.verified, false)
  assert.equal(item.verifyNote, 'verify-disabled')
  assert.deepEqual(await res.verification, { verified: false, reason: 'verify-disabled' })
})

s.test('addEvidence 校验标题/摘要/方向并给出固定错误码', () => {
  const state = defaultEvidenceState()
  assert.equal(addEvidence(state, { title: '   ' }).code, 'TITLE_REQUIRED')
  const longTitle = addEvidence(state, { title: 'x'.repeat(MAX_TITLE + 1) })
  assert.equal(longTitle.code, 'TITLE_TOO_LONG')
  assert.equal(longTitle.message, '标题超过 200 字。')
  const longSummary = addEvidence(state, { title: 'ok', summary: 'x'.repeat(MAX_SUMMARY + 1) })
  assert.equal(longSummary.code, 'SUMMARY_TOO_LONG')
  assert.equal(longSummary.message, '摘要超过 600 字。')
  assert.equal(addEvidence(state, { title: 'ok', direction: 'long' }).code, 'BAD_DIRECTION')
  assert.equal(state.seq, 0, '失败路径不应消耗 seq')
})

s.test('addEvidence 同 URL 同标的同管线判重，换标的或管线则合法', () => {
  const state = defaultEvidenceState()
  const url = 'https://www.reuters.com/business/a'
  assert.equal(addEvidence(state, { symbol: '700.HK', url, title: 'a', now: NOW, verify: false }).ok, true)
  const dup = addEvidence(state, {
    symbol: '700.hk',
    url: 'HTTPS://WWW.REUTERS.COM/BUSINESS/A',
    title: 'b',
    now: NOW,
    verify: false,
  })
  assert.equal(dup.code, 'DUPLICATE')
  assert.equal(state.seq, 1)
  assert.equal(addEvidence(state, { symbol: 'AAPL.US', url, title: 'c', now: NOW, verify: false }).ok, true)
  assert.equal(addEvidence(state, { symbol: '700.HK', url, title: 'd', now: NOW, pipelineId: 'pl000001', verify: false }).ok, true)
  assert.equal(state.items.length, 3)
  assert.equal(state.items[2].pipelineId, 'PL000001')
})

s.test('addEvidence 达到 200 条上限后拒绝', () => {
  const state = defaultEvidenceState()
  state.items.push(...Array.from({ length: MAX_EVIDENCE }, (_, i) => ({ id: `E${i}` })))
  const out = addEvidence(state, { title: 'x', now: NOW, verify: false })
  assert.equal(out.code, 'EVIDENCE_FULL')
  assert.equal(out.message, '证据超过 200 条上限，先清理过期的。')
})

s.test('addEvidence 未来发布时间被截断，超过 1 小时才标 clockSkew', () => {
  const state = defaultEvidenceState()
  const skew = addEvidence(state, { title: 'future', publishedAt: NOW + 2 * HOUR, now: NOW, verify: false })
  assert.equal(skew.item.publishedAt, NOW)
  assert.equal(skew.item.publishedAtClamped, true)

  const within = addEvidence(state, { title: 'soon', publishedAt: NOW + HOUR / 2, now: NOW, verify: false })
  assert.equal(within.item.publishedAt, NOW)
  assert.equal(within.item.publishedAtClamped, false)
})

s.test('addEvidence 无 URL / 关闭验证时 verifyNote 明确，非法 kind 存 null', async () => {
  const state = defaultEvidenceState()
  const noUrl = addEvidence(state, { title: '无链接', now: NOW })
  assert.equal(noUrl.item.url, null)
  assert.equal(noUrl.item.verifyNote, 'no-url')
  assert.deepEqual(await noUrl.verification, { verified: false, reason: 'no-url' })

  const disabled = addEvidence(state, {
    title: '关闭验证', url: 'https://www.reuters.com/business/a', now: NOW,
    settings: { verifyEvidence: false },
  })
  assert.equal(disabled.item.verifyNote, 'verify-disabled')

  const invalidKind = addEvidence(state, {
    title: 'bat kind', url: 'https://www.reuters.com/business/b', kind: 'garbage', now: NOW, verify: false,
  })
  assert.equal(invalidKind.item.kind, null)
  assert.equal(invalidKind.item.tier, 'wire')
})

s.test('addEvidence 后台验证在私有地址上安全失败并回填笔记', async () => {
  const state = defaultEvidenceState()
  const res = addEvidence(state, { title: '内网', url: 'http://127.0.0.1/x', now: NOW })
  assert.equal(res.verifyNote, 'pending')
  assert.deepEqual(await res.verification, { verified: false, reason: 'private-host' })
  assert.equal(res.item.verified, false)
  assert.equal(res.item.verifyNote, 'private-host')
  assert.ok(res.item.score < 0.15, '未验证的 unknown 来源按半价计分')
})

// ------------------------------------------------------- addVerifiedEvidence

s.test('addVerifiedEvidence 等待校验并回填 verified/verifyNote', async () => {
  const state = defaultEvidenceState()
  const noUrl = await addVerifiedEvidence(state, { title: '无链接', now: NOW })
  assert.equal(noUrl.ok, true)
  assert.equal(noUrl.verified, false)
  assert.equal(noUrl.verifyNote, 'no-url')

  const privateUrl = await addVerifiedEvidence(state, {
    title: '内网', url: 'http://127.0.0.1/x', now: NOW,
  })
  assert.equal(privateUrl.ok, true)
  assert.equal(privateUrl.verified, false)
  assert.equal(privateUrl.verifyNote, 'private-host')
  assert.equal(privateUrl.item.verifyNote, 'private-host')
})

s.test('addVerifiedEvidence 透传 addEvidence 的失败结果', async () => {
  const state = defaultEvidenceState()
  const out = await addVerifiedEvidence(state, { title: '' })
  assert.equal(out.ok, false)
  assert.equal(out.code, 'TITLE_REQUIRED')
  assert.equal(state.items.length, 0)
})

// ------------------------------------------------------ dropEvidence/scopeCounts

s.test('dropEvidence 删除存在的证据，不存在报 NOT_FOUND', () => {
  const state = defaultEvidenceState()
  addEvidence(state, { title: 'a', now: NOW, verify: false })
  const dropped = dropEvidence(state, 'E000001')
  assert.equal(dropped.ok, true)
  assert.equal(dropped.item.id, 'E000001')
  assert.equal(state.items.length, 0)
  const missing = dropEvidence(state, 'E000001')
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'NOT_FOUND')
  assert.equal(missing.message, '没有证据 E000001。')
})

s.test('scopeCounts 按 pipelineId 大写分桶，无管线计入 global', () => {
  assert.deepEqual(scopeCounts([]), { global: 0 })
  assert.deepEqual(scopeCounts([
    { pipelineId: 'pl000001' },
    { pipelineId: 'PL000001' },
    { pipelineId: 'PL000002' },
    {},
  ]), { global: 1, PL000001: 2, PL000002: 1 })
})

await s.run()

// White-box suite for lib/guard.js — stop-loss / take-profit / max-hold scan,
// pool rebalancing and the human-readable description. All time is injected.
import assert from 'node:assert/strict'
import {
  GUARD_REASONS,
  guardScanDetailed,
  guardScan,
  rebalancePlan,
  describeGuardRow,
} from '../../lib/guard.js'
import { suite } from './_harness.mjs'

const s = suite('guard')

// 2026-11-27T02:00:00Z. Scanned positions were opened at 2026-11-20T02:00:00Z.
const NOW = Date.UTC(2026, 10, 27, 2, 0, 0)
const OPENED = '2026-11-20T02:00:00.000Z' // exactly 7 days before NOW

const state = (positions = {}, shorts = {}) => ({ positions, shorts })

const long = (over = {}) => ({ symbol: '700.HK', pool: 'long', quantity: 100, avgCost: 100, openedAt: OPENED, ...over })
const short = (over = {}) => ({ symbol: 'AAPL.US', pool: 'short', quantity: 10, avgPrice: 100, openedAt: OPENED, ...over })

const scanOne = (position, opts = {}) =>
  guardScanDetailed(state({ p: position }), { now: NOW, ...opts })
const scanShortOne = (position, opts = {}) =>
  guardScanDetailed(state({}, { q: position }), { now: NOW, ...opts })

s.test('GUARD_REASONS 中文文案', () => {
  assert.deepEqual(GUARD_REASONS, { STOP_LOSS: '止损', TAKE_PROFIT: '止盈', MAX_HOLD: '持有到期' })
})

s.test('多头止损：跌破 -8% 触发，未跌破不触发', () => {
  const hit = scanOne(long(), { priceMap: { '700.HK': { lastDone: 91 } } })
  assert.equal(hit.rows.length, 1)
  assert.deepEqual(hit.rows[0].triggers, ['STOP_LOSS'])
  assert.equal(hit.rows[0].pnlPct, -0.09)
  assert.equal(hit.rows[0].last, 91)
  assert.equal(hit.rows[0].avgCost, 100)
  assert.equal(hit.rows[0].side, 'long')
  assert.equal(hit.rows[0].quantity, 100)

  const justAbove = scanOne(long(), { priceMap: { '700.HK': { lastDone: 92.1 } } })
  assert.deepEqual(justAbove.rows, [])
  // 恰好在 -8.00% 这条线上：<= 判据。
  const exact = scanOne(long(), { priceMap: { '700.HK': { lastDone: 92 } } })
  assert.deepEqual(exact.rows[0].triggers, ['STOP_LOSS'])
})

s.test('多头止盈：涨到 +20% 触发', () => {
  const hit = scanOne(long(), { priceMap: { '700.HK': { lastDone: 120 } } })
  assert.deepEqual(hit.rows[0].triggers, ['TAKE_PROFIT'])
  assert.equal(hit.rows[0].pnlPct, 0.2)
  const justBelow = scanOne(long(), { priceMap: { '700.HK': { lastDone: 119.9 } } })
  assert.deepEqual(justBelow.rows, [])
})

s.test('空头盈亏方向翻转：价格上涨止损、下跌止盈', () => {
  const loss = scanShortOne(short(), { priceMap: { 'AAPL.US': { lastDone: 110 } } })
  assert.equal(loss.rows[0].side, 'short')
  assert.equal(loss.rows[0].triggers.includes('STOP_LOSS'), true)
  assert.ok(Math.abs(loss.rows[0].pnlPct - -0.1) < 1e-12)

  const profit = scanShortOne(short(), { priceMap: { 'AAPL.US': { lastDone: 80 } } })
  assert.equal(profit.rows[0].triggers.includes('TAKE_PROFIT'), true)
  assert.ok(Math.abs(profit.rows[0].pnlPct - 0.2) < 1e-12)

  // 空头成本取 avgPrice（不是 avgCost）。
  const costFromAvgCost = scanShortOne(short({ avgCost: 1 }), { priceMap: { 'AAPL.US': { lastDone: 110 } } })
  assert.equal(costFromAvgCost.rows[0].avgCost, 100)
})

s.test('多个条件同时满足时全部列出（止损 + 持有到期）', () => {
  const result = scanOne(long(), { priceMap: { '700.HK': { lastDone: 50 } }, maxHoldDays: 5 })
  assert.deepEqual(result.rows[0].triggers, ['STOP_LOSS', 'MAX_HOLD'])
  assert.equal(result.rows[0].holdDays, 7)
})

s.test('持有到期：maxHoldDays=0 关闭，openedAt 缺失不判', () => {
  assert.deepEqual(scanOne(long(), { priceMap: { '700.HK': { lastDone: 100 } }, maxHoldDays: 0 }).rows, [])
  // 7 天 < 8 天阈值。
  assert.deepEqual(scanOne(long(), { priceMap: { '700.HK': { lastDone: 100 } }, maxHoldDays: 8 }).rows, [])
  // 没有开仓时间：holdDays 为 null，不触发 MAX_HOLD。
  const noDate = scanOne(long({ openedAt: null, firstFillAt: null }), {
    priceMap: { '700.HK': { lastDone: 100 } },
    maxHoldDays: 1,
  })
  assert.deepEqual(noDate.rows, [])
  // firstFillAt 兜底。
  const byFirstFill = scanOne(long({ openedAt: null, firstFillAt: OPENED }), {
    priceMap: { '700.HK': { lastDone: 100 } },
    maxHoldDays: 1,
  })
  assert.deepEqual(byFirstFill.rows[0].triggers, ['MAX_HOLD'])
})

s.test('未触发的持仓不出现在 rows 里，也不进 skipped', () => {
  const result = guardScanDetailed(state({ p: long() }), { now: NOW, priceMap: { '700.HK': { lastDone: 100 } } })
  assert.deepEqual(result, { rows: [], skipped: [] })
})

s.test('skipped：缺成本价与缺有效报价分别标注原因', () => {
  const noEntry = scanOne(long({ avgCost: 0 }), { priceMap: { '700.HK': { lastDone: 50 } } })
  assert.equal(noEntry.rows.length, 0)
  assert.deepEqual(noEntry.skipped, [{ symbol: '700.HK', side: 'long', pipelineId: null, reason: 'NO_ENTRY_PRICE' }])

  const noQuote = scanOne(long({ pipeline: 'PL000001' }), { priceMap: {} })
  assert.deepEqual(noQuote.skipped, [
    { symbol: '700.HK', side: 'long', pipelineId: 'PL000001', reason: 'NO_QUOTE' },
  ])
  for (const bad of [0, -1, 'abc', NaN]) {
    const r = scanOne(long(), { priceMap: { '700.HK': { lastDone: bad } } })
    assert.equal(r.skipped[0].reason, 'NO_QUOTE', `lastDone=${String(bad)}`)
  }
})

s.test('quantity<=0 的持仓静默跳过（不进 rows 也不进 skipped）', () => {
  for (const q of [0, -5, '0']) {
    const result = guardScanDetailed(state({ p: long({ quantity: q }) }), { now: NOW, priceMap: { '700.HK': { lastDone: 50 } } })
    assert.deepEqual(result, { rows: [], skipped: [] }, `quantity=${String(q)}`)
  }
})

s.test('shadow 影子持仓不参与巡检', () => {
  const result = guardScanDetailed(
    state({ p: long({ book: 'shadow' }) }, { q: short({ book: 'shadow' }) }),
    { now: NOW, priceMap: { '700.HK': { lastDone: 50 }, 'AAPL.US': { lastDone: 200 } } },
  )
  assert.deepEqual(result, { rows: [], skipped: [] })
  // book 缺省视为 paper，仍会扫。
  assert.equal(scanOne(long({ book: undefined }), { priceMap: { '700.HK': { lastDone: 50 } } }).rows.length, 1)
})

s.test('pool 归一化：未知池记为 unassigned，pipelineId 保留', () => {
  const result = scanOne(long({ pool: 'weird', pipeline: 'PL000009' }), { priceMap: { '700.HK': { lastDone: 50 } } })
  assert.equal(result.rows[0].pool, 'unassigned')
  assert.equal(result.rows[0].pipelineId, 'PL000009')
  assert.equal(scanOne(long(), { priceMap: { '700.HK': { lastDone: 50 } } }).rows[0].pool, 'long')
})

s.test('guardScan 只返回 rows 数组', () => {
  const rows = guardScan(state({ p: long() }, { q: short() }), { now: NOW, priceMap: { '700.HK': { lastDone: 50 }, 'AAPL.US': { lastDone: 200 } } })
  assert.equal(Array.isArray(rows), true)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((r) => r.symbol).sort(), ['700.HK', 'AAPL.US'])
  assert.deepEqual(guardScan({}), [])
  // 不传 paperState 时按空账本处理（曾直接读 undefined.positions 抛 TypeError）。
  assert.deepEqual(guardScan(), [])
})

s.test('describeGuardRow 多头/空头文案与两位小数', () => {
  const longRow = scanOne(long(), { priceMap: { '700.HK': { lastDone: 90 } } }).rows[0]
  assert.equal(describeGuardRow(longRow), '700.HK（long池，多头）止损：现价 90，成本 100.000，-10.00%')

  const shortRow = scanShortOne(short(), { priceMap: { 'AAPL.US': { lastDone: 130 } } }).rows[0]
  assert.equal(describeGuardRow(shortRow), 'AAPL.US（short池，空头）止损：现价 130，成本 100.000，-30.00%')
})

s.test('describeGuardRow 多条件与未知触发码', () => {
  const row = scanOne(long(), { priceMap: { '700.HK': { lastDone: 50 } }, maxHoldDays: 1 }).rows[0]
  assert.equal(describeGuardRow(row), '700.HK（long池，多头）止损、持有到期：现价 50，成本 100.000，-50.00%')
  const unknown = describeGuardRow({ symbol: 'X.US', pool: 'long', side: 'long', last: 1, avgCost: 2, pnlPct: -0.5, triggers: ['MYSTERY'] })
  assert.equal(unknown, 'X.US（long池，多头）MYSTERY：现价 1，成本 2.000，-50.00%')
})

s.test('rebalancePlan：单一多头组合按自定义权重给出 OK', () => {
  const plan = rebalancePlan(state({ p: long({ quantity: 10, avgCost: 100 }) }), {
    weights: { short: 0, long: 1 },
    priceMap: { '700.HK': { lastDone: 100 } },
  })
  assert.equal(plan.note.includes('空头记为负值'), true)
  const longRow = plan.rows.find((r) => r.pool === 'long')
  assert.equal(longRow.value, 1000)
  assert.equal(longRow.total, 1000)
  assert.equal(longRow.share, 1)
  assert.equal(longRow.action, 'OK')
})

s.test('rebalancePlan：超配 TRIM、低配 ADD、未达阈值 OK', () => {
  // long 500 + short -100 → total 400。目标 1/0：long 占 1.25 超过目标，short 占 -0.25 低于目标。
  const plan = rebalancePlan(
    state({ p: long({ quantity: 5, avgCost: 100 }) }, { q: short({ quantity: 1, avgPrice: 100 }) }),
    { weights: { short: 0, long: 1 }, priceMap: {} },
  )
  assert.deepEqual(plan.totals, { HKD: 400 })
  const byPool = Object.fromEntries(plan.rows.map((r) => [r.pool, r]))
  assert.equal(byPool.long.action, 'TRIM')
  assert.ok(Math.abs(byPool.long.drift - 0.25) < 1e-12)
  assert.ok(Math.abs(byPool.long.amount - 100) < 1e-12)
  assert.equal(byPool.short.action, 'ADD')
  assert.equal(byPool.short.value, -100) // 空头记负值
  assert.ok(Math.abs(byPool.short.drift - -0.25) < 1e-12)
  // 阈值放宽到 0.3 后都在容差内。
  const tolerant = rebalancePlan(
    state({ p: long({ quantity: 5, avgCost: 100 }) }, { q: short({ quantity: 1, avgPrice: 100 }) }),
    { weights: { short: 0, long: 1 }, priceMap: {}, minDriftPct: 0.3 },
  )
  assert.deepEqual(tolerant.rows.map((r) => r.action), ['OK', 'OK'])
  // 阈值 0 时任何非零偏离都算超限。
  const strict = rebalancePlan(
    state({ p: long({ quantity: 5, avgCost: 100 }) }, { q: short({ quantity: 1, avgPrice: 100 }) }),
    { weights: { short: 0, long: 1 }, priceMap: {}, minDriftPct: 0 },
  )
  // rows 顺序固定为 short、long 两池。
  assert.deepEqual(strict.rows.map((r) => r.action), ['ADD', 'TRIM'])
})

s.test('rebalancePlan：unassigned 持仓不进分母', () => {
  const plan = rebalancePlan(
    state({
      p: long({ symbol: '700.HK', quantity: 10, avgCost: 100 }),
      u: long({ symbol: '0005.HK', pool: 'mystery', quantity: 5, avgCost: 100 }),
    }),
    { weights: { short: 0, long: 1 }, priceMap: {} },
  )
  assert.deepEqual(plan.totals, { HKD: 1000 })
  const longRow = plan.rows.find((r) => r.pool === 'long')
  assert.equal(longRow.value, 1000)
  assert.equal(plan.rows.find((r) => r.pool === 'unassigned'), undefined) // rows 只遍历 short/long 两池
  assert.deepEqual(longRow.symbols, ['700.HK'])
})

s.test('rebalancePlan：币种分开统计，缺价按成本价 mark', () => {
  const plan = rebalancePlan(
    state({
      hk: { symbol: '700.HK', pool: 'long', quantity: 10, avgCost: 100, currency: 'HKD' },
      us: { symbol: 'AAPL.US', pool: 'long', quantity: 5, avgCost: 200, currency: 'USD' },
      def: { symbol: '0005.HK', pool: 'long', quantity: 1, avgCost: 50 },
    }),
    { weights: { short: 0, long: 1 }, priceMap: {} },
  )
  assert.deepEqual(Object.keys(plan.totals).sort(), ['HKD', 'USD'])
  assert.equal(plan.totals.HKD, 1050) // 缺 currency 默认 HKD
  assert.equal(plan.totals.USD, 1000)
  const usdRow = plan.rows.find((r) => r.currency === 'USD' && r.pool === 'long')
  assert.ok(Math.abs(usdRow.share - 1) < 1e-12)
})

s.test('rebalancePlan：shorts 用 avgPrice 兜底、shadow 与零数量被忽略、空账本无行', () => {
  const plan = rebalancePlan(
    state(
      { p: long({ book: 'shadow', quantity: 10 }), z: long({ quantity: 0 }) },
      { q: short({ book: 'shadow', quantity: 5 }) },
    ),
    { priceMap: {} },
  )
  assert.deepEqual(plan.rows, [])
  assert.deepEqual(plan.totals, {})
  // 空头缺价时用 avgPrice 作 mark。
  const fallback = rebalancePlan(state({}, { q: short({ quantity: 2, avgPrice: 50 }) }), {
    weights: { short: 1, long: 0 },
    priceMap: {},
  })
  assert.deepEqual(fallback.totals, { HKD: -100 })
})

// 净空头组合：total 与 value 同为负数，share 仍是正的比例（曾经恒为 0，
// 于是空头池被标成 ADD 而不是 TRIM，amount 还成了负数）。
s.test('rebalancePlan：净空头组合按市值占比给出 TRIM', () => {
  const plan = rebalancePlan(state({}, { q: short({ quantity: 10, avgPrice: 100 }) }), {
    weights: { short: 0.4, long: 0.6 },
    priceMap: {},
  })
  assert.deepEqual(plan.totals, { HKD: -1000 })
  const shortRow = plan.rows.find((r) => r.pool === 'short')
  assert.equal(shortRow.value, -1000)
  assert.equal(shortRow.share, 1)
  assert.equal(shortRow.action, 'TRIM')
  assert.equal(shortRow.amount, 600)
})

s.test('rebalancePlan：weights 缺项的池被跳过，不再产出 NaN 行', () => {
  const plan = rebalancePlan(state({ p: long({ quantity: 1, avgCost: 100 }) }), { weights: { long: 1 }, priceMap: {} })
  assert.equal(plan.rows.some((r) => r.pool === 'short'), false)
  assert.equal(plan.rows.every((r) => Number.isFinite(r.target) && Number.isFinite(r.drift)), true)
})

await s.run()

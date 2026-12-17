import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { suite } from './_harness.mjs'
import { managedPaperShape, PaperLedger } from '../../lib/paper.js'
import { paperPeriodReport, paperWindow } from '../../lib/paper-period-report.js'
import { collectPaperWeek, comparePaperWeek, reconcilePaperWeek } from '../../lib/paper-week-reconcile.js'
import { reviewPaperCycleFees } from '../../lib/paper-cycle-fees.js'
import { createWatchHistory } from '../../lib/watch-history.js'

const s = suite('reconcile-paper-week')
const DAY = 86_400_000, HOUR = 3_600_000
const monday = Date.parse('2027-01-04T00:00:00+08:00')
const weekStart = monday - 7 * DAY
const now = monday + 2 * HOUR
const t1 = Date.parse('2026-12-28T10:00:00+08:00')
const t2 = Date.parse('2027-01-03T15:00:00+08:00')
const t3 = Date.parse('2027-01-04T01:00:00+08:00')
const mid = Date.parse('2026-12-30T10:00:00+08:00')
const midIso = new Date(mid).toISOString()
const MINUTE = 60_000
const cliRoot = realpathSync(s.dir('lb-reconcile-week'))

function ledger(...orders) {
  const state = {
    version: 3, createdAt: '2026-01-01T00:00:00.000Z', seq: orders.length,
    cash: { HKD: 1_000_000 }, positions: {}, shorts: {}, adjustments: [],
    orders: orders.map(order => ({
      symbol: '700.HK', mode: 'paper', book: 'paper', pipeline: 'a', currency: 'HKD', side: 'Buy',
      status: 'Filled', filledAt: new Date(weekStart).toISOString(), createdAt: '2026-12-01T00:00:00.000Z',
      filledQuantity: 10, notional: 100, fees: { total: 1 }, realizedPnl: 0, ...order,
    })),
  }
  assert.equal(managedPaperShape(state), true)
  return Object.assign(Object.create(PaperLedger.prototype), { state })
}

function grouped(withThird) {
  const rows = [
    { first: t1, last: t1, owner: 'a', quantity: 100, notional: 10000, fees: 2, realized: 5 },
    { first: t2, last: t2, owner: 'a', quantity: 150, notional: 15000, fees: 3, realized: 15 },
  ]
  if (withThird) rows.push({ first: t3, last: t3, owner: 'a', quantity: 50, notional: 5000, fees: 4, realized: 7 })
  return {
    id: 'P1', pipeline: 'b', side: 'Sell', status: withThird ? 'Filled' : 'New',
    createdAt: new Date(weekStart - 3 * DAY).toISOString(),
    filledAt: withThird ? new Date(t3).toISOString() : undefined,
    partialAt: new Date(withThird ? t3 : t2).toISOString(),
    filledQuantity: withThird ? 300 : 250, filledNotional: withThird ? 30000 : 25000,
    feesTotal: withThird ? 9 : 5, fees: { total: withThird ? 9 : 5 },
    realizedPnl: withThird ? 27 : 20, realizedByPipeline: { a: withThird ? 27 : 20 },
    fillDays: { submitter: 'b', rows },
  }
}

const boundaryOrders = [
  { id: 'P2', filledAt: new Date(weekStart).toISOString() },
  { id: 'P3', filledAt: new Date(monday - 1).toISOString() },
  { id: 'P4', filledAt: new Date(weekStart - 1).toISOString() },
  { id: 'P5', filledAt: new Date(monday).toISOString() },
]

s.test('previous week uses seven contiguous closed windows and matches paperPeriodReport.previousWeek', () => {
  for (const withThird of [false, true]) {
    const paper = ledger(grouped(withThird), ...boundaryOrders)
    const before = structuredClone(paper.state)
    const week = paperWindow(paper.state, weekStart, now, monday - 1)
    const previous = paperPeriodReport(paper, { now, period: 'previous' })
    assert.deepEqual(week, previous.previousWeek)
    const days = Array.from({ length: 7 }, (_, i) => {
      const start = weekStart + i * DAY, end = start + DAY - 1
      const report = paperWindow(paper.state, start, now, end)
      assert.equal(report.start, new Date(start + 8 * HOUR).toISOString().slice(0, 10))
      assert.equal(report.end, report.start)
      return { start, end, report }
    })
    for (let i = 1; i < days.length; i++) assert.equal(days[i - 1].end + 1, days[i].start)
    assert.equal(days[0].start, weekStart)
    assert.equal(days.at(-1).end + 1, monday)
    assert.deepEqual(days.map(day => day.report.start), [
      '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
    ])
    const amounts = key => days.reduce((sum, day) => sum + (day.report.byCurrency[0]?.[key] ?? 0), 0)
    for (const key of ['turnover', 'fees', 'realized']) assert.ok(Math.abs(amounts(key) - week.byCurrency[0][key]) < 1e-9, key)
    assert.equal(days.reduce((sum, day) => sum + day.report.byCurrency.length, 0), 2)
    assert.deepEqual(days[0].report.byCurrency[0], {
      currency: 'HKD', fills: 2, buys: 1, sells: 1, turnover: 10100, fees: 3, realized: 5,
    })
    assert.deepEqual(days[6].report.byCurrency[0], {
      currency: 'HKD', fills: 2, buys: 1, sells: 1, turnover: 15100, fees: 4, realized: 15,
    })
    assert.equal(days[0].report.byCurrency[0].fills + days[6].report.byCurrency[0].fills, 4)
    assert.equal(week.byCurrency[0].fills, 3)
    assert.deepEqual(paper.state, before)
  }
})

s.test('fills after the week do not alter the previous week or its daily windows', () => {
  const before = paperPeriodReport(ledger(grouped(false), ...boundaryOrders), { now, period: 'previous' })
  const afterPaper = ledger(grouped(true), ...boundaryOrders)
  const after = paperPeriodReport(afterPaper, { now, period: 'previous' })
  assert.deepEqual(after.previousWeek, before.previousWeek)
  assert.deepEqual(after.previousDay, before.previousDay)
  assert.deepEqual(after.previousWeek.byCurrency[0], {
    currency: 'HKD', fills: 3, buys: 2, sells: 1, turnover: 25200, fees: 7, realized: 20,
  })
  const days1 = [], days2 = []
  for (let i = 0; i < 7; i++) {
    const start = weekStart + i * DAY, end = start + DAY - 1
    days1.push(paperWindow(ledger(grouped(false), ...boundaryOrders).state, start, now, end))
    days2.push(paperWindow(afterPaper.state, start, now, end))
  }
  assert.deepEqual(days2, days1)
  assert.deepEqual(days1[0].details.map(row => [row.id, row.quantity]), [['P1', 100], ['P2', 10]])
  assert.deepEqual(days1[6].details.map(row => [row.id, row.quantity]), [['P3', 10], ['P1', 150]])
  assert.deepEqual(days1[6].warnings, [])
  assert.deepEqual(after.previousWeek.warnings, [])
})

s.test('the existing public reports keep their exact fields', () => {
  const paper = ledger(grouped(false), ...boundaryOrders)
  const current = paperPeriodReport(paper, { now })
  const previous = paperPeriodReport(paper, { now, period: 'previous' })
  assert.deepEqual(Object.keys(current).sort(), ['asOf', 'available', 'day', 'notes', 'timeZone', 'week'])
  assert.deepEqual(Object.keys(previous).sort(), [
    'asOf', 'available', 'notes', 'period', 'previousDay', 'previousWeek', 'timeZone',
  ])
  const partKeys = ['byCurrency', 'byPipeline', 'details', 'end', 'omitted', 'start', 'warnings']
  for (const part of [current.day, current.week, previous.previousDay, previous.previousWeek]) {
    assert.deepEqual(Object.keys(part).sort(), partKeys)
  }
  assert.doesNotMatch(JSON.stringify(previous), /differences|identities|reasons|status/)
})

function r3Orders() {
  return [
    {
      id: 'P1', pipeline: 'b', side: 'Sell', currency: 'HKD', status: 'Filled',
      filledAt: midIso, filledQuantity: 10, notional: 130, filledNotional: 130,
      fees: { total: 5 }, feesTotal: 5, realizedPnl: 20, realizedByPipeline: { a: 20 },
    },
    {
      id: 'P2', pipeline: 'a', side: 'Buy', currency: 'USD', status: 'Filled',
      filledAt: midIso, filledQuantity: 1, notional: 20, filledNotional: 20,
      fees: { total: 1 }, feesTotal: 1, realizedPnl: -2,
    },
    {
      id: 'P3', book: 'shadow', pipeline: 'a', side: 'Sell', currency: 'HKD', status: 'Filled',
      filledAt: midIso, filledQuantity: 1, notional: 999, filledNotional: 999,
      fees: { total: 999 }, feesTotal: 999, realizedPnl: 999,
    },
    {
      id: 'P4', pipeline: null, side: 'Buy', currency: 'USD', status: 'Filled',
      filledAt: midIso, filledQuantity: 1, notional: 10, filledNotional: 10,
      fees: { total: 0 }, feesTotal: 0, realizedPnl: 0,
    },
  ]
}

s.test('R3 separates currency and pipeline amounts, excludes shadow, keeps the null plan and does not charge fees twice', () => {
  const paper = ledger(...r3Orders())
  const result = reconcilePaperWeek(paper, { now, ledgerSha256: 'a'.repeat(64) })
  assert.equal(result.mode, 'paper')
  assert.equal(result.timeZone, 'Asia/Shanghai')
  assert.equal(result.start, '2026-12-28T00:00:00+08:00')
  assert.equal(result.until, '2027-01-04T00:00:00+08:00')
  assert.equal(result.ledgerSha256, 'a'.repeat(64))
  const { ledger: audit } = result
  assert.equal(audit.status, 'matched')
  assert.deepEqual(audit.reasons, [])
  assert.deepEqual(audit.differences, [])
  assert.equal(audit.days.length, 7)
  assert.deepEqual(audit.days[2], {
    date: '2026-12-30',
    byCurrency: [
      { currency: 'HKD', fills: 1, buys: 0, sells: 1, turnover: 130, fees: 5, realized: 20 },
      { currency: 'USD', fills: 2, buys: 2, sells: 0, turnover: 30, fees: 1, realized: -2 },
    ],
    byPipeline: [
      { currency: 'HKD', pipeline: 'P1', fills: 0, buys: 0, sells: 0, turnover: 0, fees: 0, realized: 20 },
      { currency: 'HKD', pipeline: 'P2', fills: 1, buys: 0, sells: 1, turnover: 130, fees: 5, realized: 0 },
      { currency: 'USD', pipeline: 'P1', fills: 1, buys: 1, sells: 0, turnover: 20, fees: 1, realized: -2 },
      { currency: 'USD', pipeline: null, fills: 1, buys: 1, sells: 0, turnover: 10, fees: 0, realized: 0 },
    ],
  })
  assert.deepEqual(audit.week, { byCurrency: audit.days[2].byCurrency, byPipeline: audit.days[2].byPipeline })
  for (const index of [0, 1, 3, 4, 5, 6]) {
    assert.deepEqual(audit.days[index].byCurrency, [])
    assert.deepEqual(audit.days[index].byPipeline, [])
  }
  assert.doesNotMatch(JSON.stringify(result), /999|shadow|realizedByPipeline|"b"|"a"/)
  assert.equal(audit.week.byCurrency[0].realized, 20, 'realized P&L already contains costs')
})

s.test('R3 locates attribution-only differences and missing keys and compares amounts below 0.000001', () => {
  const paper = ledger(...r3Orders())
  const sides = collectPaperWeek(paper.state, now)
  assert.deepEqual(comparePaperWeek(sides.days, sides.week).differences, [])

  const moved = structuredClone(sides)
  const owner = moved.week.report.byPipeline.find(row => row.currency === 'HKD' && row.pipeline === 'a')
  const submitter = moved.week.report.byPipeline.find(row => row.currency === 'HKD' && row.pipeline === 'b')
  assert.ok(owner && submitter)
  owner.realized = 0
  submitter.realized = 20
  assert.deepEqual(comparePaperWeek(moved.days, moved.week).differences, [
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P1', field: 'realized', day: 20, week: 0 },
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P2', field: 'realized', day: 0, week: 20 },
  ])

  const tolerance = structuredClone(sides)
  const nullPlan = tolerance.week.report.byPipeline.find(row => row.currency === 'USD' && row.pipeline === null)
  nullPlan.realized = 0.0000009
  assert.deepEqual(comparePaperWeek(tolerance.days, tolerance.week).differences, [])
  nullPlan.realized = 0.000001
  assert.deepEqual(comparePaperWeek(tolerance.days, tolerance.week).differences, [
    { scope: 'pipeline', currency: 'USD', pipeline: null, field: 'realized', day: 0, week: 0.000001 },
  ])

  const missing = structuredClone(sides)
  for (const day of missing.days) {
    day.report.byCurrency = day.report.byCurrency.filter(row => row.currency !== 'USD')
    day.report.byPipeline = day.report.byPipeline.filter(row => row.currency !== 'USD')
    day.orders = day.orders.filter(order => order.currency !== 'USD')
  }
  const gap = comparePaperWeek(missing.days, missing.week).differences
  assert.ok(gap.some(diff => diff.scope === 'currency' && diff.currency === 'USD' && diff.field === 'turnover' && diff.day === null && diff.week === 30))
  assert.ok(gap.some(diff => diff.scope === 'currency' && diff.currency === 'USD' && diff.field === 'realized' && diff.day === null && diff.week === -2))
  assert.ok(gap.some(diff => diff.scope === 'currency' && diff.currency === 'USD' && diff.field === 'identities' && diff.missing === 2 && diff.extra === 0))
  assert.ok(!gap.some(diff => diff.field === 'turnover' && diff.day === 0))
})

function restOrder() {
  return {
    id: 'P1', pipeline: 'a', side: 'Buy', currency: 'HKD', status: 'Cancelled',
    createdAt: new Date(weekStart - 8 * DAY).toISOString(),
    partialAt: new Date(t2).toISOString(), filledQuantity: 250, filledNotional: 250,
    fees: { total: 5 }, feesTotal: 5, realizedPnl: 0,
    fillDays: {
      submitter: 'a',
      rows: [
        { first: t1, last: t1, owner: null, quantity: 100, notional: 100, fees: 2, realized: 0 },
        { first: t2, last: t2, owner: null, quantity: 150, notional: 150, fees: 3, realized: 0 },
      ],
    },
  }
}

s.test('R4 counts a two-day rest order once and keeps the partially cancelled fills', () => {
  const paper = ledger(restOrder())
  const before = structuredClone(paper.state)
  const result = reconcilePaperWeek(paper, { now })
  const { ledger: audit } = result
  assert.equal(audit.status, 'matched')
  assert.deepEqual(audit.differences, [])
  assert.deepEqual(audit.week.byCurrency, [
    { currency: 'HKD', fills: 1, buys: 1, sells: 0, turnover: 250, fees: 5, realized: 0 },
  ])
  assert.deepEqual(audit.week.byPipeline, [
    { currency: 'HKD', pipeline: 'P1', fills: 1, buys: 1, sells: 0, turnover: 250, fees: 5, realized: 0 },
  ])
  assert.deepEqual(audit.days[0].byCurrency, [
    { currency: 'HKD', fills: 1, buys: 1, sells: 0, turnover: 100, fees: 2, realized: 0 },
  ])
  assert.deepEqual(audit.days[6].byCurrency, [
    { currency: 'HKD', fills: 1, buys: 1, sells: 0, turnover: 150, fees: 3, realized: 0 },
  ])
  for (const index of [1, 2, 3, 4, 5]) assert.deepEqual(audit.days[index].byCurrency, [])
  assert.deepEqual(paper.state, before)
})

function manyOrders() {
  return Array.from({ length: 51 }, (_, i) => ({
    id: `P${100 + i}`,
    filledAt: new Date(weekStart + 9 * HOUR + i * 60_000).toISOString(),
    filledQuantity: 1, notional: 10, filledNotional: 10,
    fees: { total: 0 }, feesTotal: 0, realizedPnl: 0,
  }))
}

s.test('R4 compares all 51 identities even when the report keeps only 50 details', () => {
  const paper = ledger(...manyOrders())
  const sides = collectPaperWeek(paper.state, now)
  assert.equal(sides.week.report.details.length, 50)
  assert.equal(sides.week.report.omitted, 1)
  assert.equal(sides.week.orders.length, 51)
  assert.equal(sides.days[0].orders.length, 51)
  assert.equal(new Set(sides.days.flatMap(day => day.orders.map(order => order.id))).size, 51)
  assert.deepEqual(comparePaperWeek(sides.days, sides.week).differences, [])

  const replaced = structuredClone(sides)
  assert.equal(replaced.week.orders[0].id, 'P100')
  replaced.week.orders[0].id = 'P999'
  assert.deepEqual(comparePaperWeek(replaced.days, replaced.week).differences, [
    { scope: 'currency', currency: 'HKD', field: 'identities', missing: 1, extra: 1 },
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P1', field: 'identities', missing: 1, extra: 1 },
  ])
})

s.test('R4 reports direction, currency and plan identity changes without detail truncation', () => {
  const paper = ledger({ id: 'P200', filledAt: midIso })
  const sides = collectPaperWeek(paper.state, now)
  assert.deepEqual(comparePaperWeek(sides.days, sides.week).differences, [])

  const direction = structuredClone(sides)
  direction.week.orders[0].side = 'Sell'
  direction.week.report.byCurrency[0].buys = 0
  direction.week.report.byCurrency[0].sells = 1
  direction.week.report.byPipeline[0].buys = 0
  direction.week.report.byPipeline[0].sells = 1
  assert.deepEqual(comparePaperWeek(direction.days, direction.week).differences, [
    { scope: 'currency', currency: 'HKD', field: 'buys', day: 1, week: 0 },
    { scope: 'currency', currency: 'HKD', field: 'sells', day: 0, week: 1 },
    { scope: 'currency', currency: 'HKD', field: 'identities', missing: 1, extra: 1 },
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P1', field: 'buys', day: 1, week: 0 },
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P1', field: 'sells', day: 0, week: 1 },
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P1', field: 'identities', missing: 1, extra: 1 },
  ])

  const currency = structuredClone(sides)
  currency.week.orders[0].currency = 'USD'
  currency.week.report.byCurrency[0].currency = 'USD'
  currency.week.report.byPipeline[0].currency = 'USD'
  const currencyDiff = comparePaperWeek(currency.days, currency.week).differences
  assert.equal(currencyDiff.length, 28)
  assert.ok(currencyDiff.some(diff => diff.scope === 'currency' && diff.currency === 'HKD'
    && diff.field === 'fills' && diff.day === 1 && diff.week === null))
  assert.ok(currencyDiff.some(diff => diff.scope === 'currency' && diff.currency === 'USD'
    && diff.field === 'fills' && diff.day === null && diff.week === 1))
  assert.ok(currencyDiff.some(diff => diff.scope === 'currency' && diff.currency === 'HKD'
    && diff.field === 'identities' && diff.missing === 0 && diff.extra === 1))
  assert.ok(currencyDiff.some(diff => diff.scope === 'currency' && diff.currency === 'USD'
    && diff.field === 'identities' && diff.missing === 1 && diff.extra === 0))

  const plan = structuredClone(sides)
  plan.week.orders[0].pipeline = 'b'
  plan.week.report.byPipeline[0].pipeline = 'b'
  const planDiff = comparePaperWeek(plan.days, plan.week).differences
  assert.equal(planDiff.length, 15)
  assert.ok(planDiff.some(diff => diff.scope === 'currency' && diff.currency === 'HKD'
    && diff.field === 'identities' && diff.missing === 1 && diff.extra === 1))
  assert.ok(planDiff.some(diff => diff.scope === 'pipeline' && diff.pipeline === 'P1'
    && diff.field === 'fills' && diff.day === 1 && diff.week === null))
  assert.ok(planDiff.some(diff => diff.scope === 'pipeline' && diff.pipeline === 'P2'
    && diff.field === 'fills' && diff.day === null && diff.week === 1))
  assert.ok(planDiff.some(diff => diff.scope === 'pipeline' && diff.pipeline === 'P1'
    && diff.field === 'identities' && diff.missing === 0 && diff.extra === 1))
  assert.ok(planDiff.some(diff => diff.scope === 'pipeline' && diff.pipeline === 'P2'
    && diff.field === 'identities' && diff.missing === 1 && diff.extra === 0))
})

s.test('R5 reports an empty ledger as empty, and shadow-only stays empty', () => {
  const empty = reconcilePaperWeek(ledger(), { now })
  assert.equal(empty.ledger.status, 'empty')
  assert.deepEqual(empty.ledger.reasons, [])
  assert.deepEqual(empty.ledger.differences, [])
  assert.deepEqual(empty.ledger.week, { byCurrency: [], byPipeline: [] })
  assert.equal(empty.ledger.days.length, 7)
  assert.ok(empty.ledger.days.every(day => day.byCurrency.length === 0 && day.byPipeline.length === 0))

  const shadow = reconcilePaperWeek(ledger({
    id: 'P300', book: 'shadow', filledAt: midIso, filledQuantity: 1, notional: 999, filledNotional: 999,
    fees: { total: 999 }, feesTotal: 999, realizedPnl: 999,
  }), { now })
  assert.equal(shadow.ledger.status, 'empty')
  assert.deepEqual(shadow.ledger.reasons, [])
  assert.deepEqual(shadow.ledger.differences, [])
  assert.deepEqual(shadow.ledger.week, { byCurrency: [], byPipeline: [] })
})

s.test('R5 reports a mid-week start as incomplete and keeps the valid subtotal', () => {
  const paper = ledger({ id: 'P400', filledAt: new Date(Date.parse('2026-12-31T10:00:00+08:00')).toISOString() })
  paper.state.createdAt = '2026-12-30T12:00:00+08:00'
  const result = reconcilePaperWeek(paper, { now })
  assert.equal(result.ledger.status, 'incomplete')
  assert.deepEqual(result.ledger.reasons, ['coverage-unknown'])
  assert.deepEqual(result.ledger.differences, [])
  assert.deepEqual(result.ledger.week.byCurrency, [
    { currency: 'HKD', fills: 1, buys: 1, sells: 0, turnover: 100, fees: 1, realized: 0 },
  ])
  assert.deepEqual(result.ledger.days[3].byCurrency, result.ledger.week.byCurrency)
  assert.deepEqual(result.ledger.days[0].byCurrency, [])
})

s.test('R5 keeps duplicate orders and unknown fees in incomplete, with null instead of zero', () => {
  const duplicate = reconcilePaperWeek(ledger(
    { id: 'P500', filledAt: midIso },
    { id: 'P500', filledAt: midIso },
  ), { now })
  assert.equal(duplicate.ledger.status, 'incomplete')
  assert.deepEqual(duplicate.ledger.reasons, ['order-id'])
  assert.deepEqual(duplicate.ledger.week, { byCurrency: [], byPipeline: [] })
  assert.deepEqual(duplicate.ledger.differences, [])

  const withValid = reconcilePaperWeek(ledger(
    { id: 'P505', filledAt: midIso },
    { id: 'P506', filledAt: midIso },
    { id: 'P506', filledAt: midIso },
  ), { now })
  assert.equal(withValid.ledger.status, 'incomplete')
  assert.deepEqual(withValid.ledger.reasons, ['order-id'])
  assert.deepEqual(withValid.ledger.week.byCurrency, [
    { currency: 'HKD', fills: 1, buys: 1, sells: 0, turnover: 100, fees: 1, realized: 0 },
  ])
  assert.deepEqual(withValid.ledger.differences, [])

  const unknown = reconcilePaperWeek(ledger({ id: 'P501', filledAt: midIso, fees: {} }), { now })
  assert.equal(unknown.ledger.status, 'incomplete')
  assert.deepEqual(unknown.ledger.reasons, ['amount-missing'])
  assert.deepEqual(unknown.ledger.differences, [])
  assert.deepEqual(unknown.ledger.week.byCurrency, [
    { currency: 'HKD', fills: 1, buys: 1, sells: 0, turnover: 100, fees: null, realized: 0 },
  ])
  assert.equal(unknown.ledger.days[2].byCurrency[0].fees, null)
})

s.test('R5 flags a legacy cross-day order as incomplete while keeping valid records alongside', () => {
  const legacy = {
    id: 'P600', pipeline: 'a', side: 'Buy', currency: 'HKD', status: 'New',
    createdAt: new Date(weekStart + 10 * HOUR).toISOString(),
    partialAt: new Date(weekStart + DAY + 10 * HOUR).toISOString(),
    filledQuantity: 10, filledNotional: 100, fees: { total: 1 }, feesTotal: 1, realizedPnl: 0,
  }
  const result = reconcilePaperWeek(ledger(legacy), { now })
  assert.equal(result.ledger.status, 'incomplete')
  assert.deepEqual(result.ledger.reasons, ['cross-period'])
  assert.deepEqual(result.ledger.week.byCurrency, [
    { currency: 'HKD', fills: 1, buys: 1, sells: 0, turnover: 100, fees: 1, realized: 0 },
  ])
  assert.deepEqual(result.ledger.days[0].byCurrency, [])
  assert.deepEqual(result.ledger.days[1].byCurrency, [])
  assert.ok(result.ledger.differences.some(diff => diff.scope === 'currency' && diff.currency === 'HKD'
    && diff.field === 'turnover' && diff.day === null && diff.week === 100))
  assert.ok(result.ledger.differences.some(diff => diff.scope === 'currency' && diff.currency === 'HKD'
    && diff.field === 'identities' && diff.missing === 1 && diff.extra === 0))
  assert.ok(!result.ledger.differences.some(diff => diff.field === 'turnover' && diff.day === 0))

  const mixed = reconcilePaperWeek(ledger(
    { id: 'P601', filledAt: midIso },
    { id: 'P602', filledAt: midIso, fees: {} },
  ), { now })
  assert.equal(mixed.ledger.status, 'incomplete')
  assert.deepEqual(mixed.ledger.reasons, ['amount-missing'])
  assert.deepEqual(mixed.ledger.differences, [])
  assert.deepEqual(mixed.ledger.week.byCurrency, [
    { currency: 'HKD', fills: 2, buys: 2, sells: 0, turnover: 200, fees: null, realized: 0 },
  ])
})

s.test('CLI reconciles the previous week against one check receipt and stays read-only', () => {
  const clock = Date.now()
  const midnight = Math.floor((clock + 8 * HOUR) / DAY) * DAY - 8 * HOUR
  const currentMonday = midnight - ((new Date(midnight + 8 * HOUR).getUTCDay() + 6) % 7) * DAY
  const start = currentMonday - 7 * DAY, end = currentMonday
  const dateOf = ms => new Date(ms + 8 * HOUR).toISOString().slice(0, 10)
  const minuteOf = ms => new Date(ms + 8 * HOUR).toISOString().slice(0, 16) + '+08:00'
  const isoOf = ms => new Date(ms + 8 * HOUR).toISOString().slice(0, 19) + '+08:00'
  const paperPath = join(cliRoot, 'ledger-private.json')
  const dbPath = join(cliRoot, 'watch-private.sqlite')
  const createdAt = new Date(start - 10 * DAY).toISOString()
  const state = {
    version: 3, createdAt, seq: 1, cash: { HKD: 1_000_000 }, positions: {}, shorts: {}, adjustments: [],
    orders: [{
      id: 'P1', symbol: '700.HK', mode: 'paper', book: 'paper', pipeline: 'secret-plan-sentinel',
      currency: 'HKD', side: 'Buy', status: 'Filled', filledAt: new Date(start + 10 * HOUR).toISOString(),
      createdAt: new Date(start - DAY).toISOString(), filledQuantity: 10, notional: 100,
      fees: { total: 1 }, realizedPnl: 0, note: 'private-ledger-note-sentinel', ticket: 'ticket-sentinel',
    }],
    note: 'private-top-note',
  }
  assert.equal(managedPaperShape(state), true)
  writeFileSync(paperPath, JSON.stringify(state, null, 2))
  const db = createWatchHistory({ file: dbPath, markets: ['HK', 'US'], holidays: {}, identity: () => [paperPath, createdAt] })
  const openMinutes = [...Array(150).keys()].map(i => 570 + i).concat([...Array(180).keys()].map(i => 780 + i))
  for (let day = 0; day < 7; day++) for (const offset of openMinutes) {
    if (day === 0 && offset >= 570 && offset < 610) continue
    db.tick({ mode: 'paper', at: start + day * DAY + offset * MINUTE + 1000, ...(day === 1 && offset === 600 ? { invalid: 1 } : {}) })
  }
  db.close()
  const cutoff = minuteOf(end)
  const checkScript = fileURLToPath(new URL('../../scripts/check-paper-watch.mjs', import.meta.url))
  const ledgerScript = fileURLToPath(new URL('../../scripts/reconcile-paper-week.mjs', import.meta.url))
  const run = (script, ...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true })
  const listing = () => readdirSync(cliRoot).sort()
  const bytes = () => ({ paper: readFileSync(paperPath), db: readFileSync(dbPath) })
  const beforeListing = listing(), beforeBytes = bytes()
  const originalRun = run(checkScript, paperPath, dbPath, cutoff, '--hk-week')
  assert.equal(originalRun.status, 0, originalRun.stderr)
  const original = JSON.parse(originalRun.stdout)
  assert.match(original.sourceSha256, /^[a-f0-9]{64}$/)
  const digest = createHash('sha256').update(readFileSync(paperPath)).digest('hex')
  const ok = result => {
    assert.equal(result.status, 0, result.stderr)
    assert.doesNotMatch(result.stdout, /secret-plan-sentinel|private-ledger-note-sentinel|ticket-sentinel|private-top-note|ledger-private|watch-private|lb-reconcile-week/)
    return JSON.parse(result.stdout)
  }
  const first = ok(run(ledgerScript, paperPath, dbPath, original.sourceSha256))
  assert.deepEqual(Object.keys(first), ['mode', 'timeZone', 'start', 'until', 'asOf', 'ledgerSha256', 'watch', 'ledger', 'summary'])
  assert.deepEqual([first.mode, first.timeZone, first.start, first.until], ['paper', 'Asia/Shanghai', isoOf(start), isoOf(end)])
  assert.equal(first.ledgerSha256, digest)
  assert.ok(Number.isFinite(Date.parse(first.asOf)))
  assert.deepEqual(first.watch, original)
  assert.equal(first.summary.watch, original.summary)
  assert.match(first.summary.ledger, /账本（全币种）：一致/)
  assert.match(first.summary.ledger, /不含影子单/)
  const audit = first.ledger
  assert.equal(audit.status, 'matched')
  assert.deepEqual(audit.reasons, [])
  assert.deepEqual(audit.differences, [])
  assert.equal(audit.days.length, 7)
  assert.deepEqual(audit.days.map(day => day.date), Array.from({ length: 7 }, (_, i) => dateOf(start + i * DAY)))
  assert.deepEqual(audit.week.byCurrency, [{ currency: 'HKD', fills: 1, buys: 1, sells: 0, turnover: 100, fees: 1, realized: 0 }])
  assert.deepEqual(audit.week.byPipeline, [{ currency: 'HKD', pipeline: 'P1', fills: 1, buys: 1, sells: 0, turnover: 100, fees: 1, realized: 0 }])
  assert.deepEqual(first.watch.phases.open, { minutes: 1650, checked: 1610, missing: 40, failed: 0, flagged: 1 })
  assert.deepEqual(first.watch.longestOpenGap, { from: dateOf(start) + 'T09:30+08:00', until: dateOf(start) + 'T10:10+08:00', minutes: 40 })
  assert.match(first.watch.summary, /盘中检查 1610\/1650 分钟，未核实 40 分钟/)
  assert.match(first.watch.summary, new RegExp(`未核实日期：${dateOf(start)} 40 分钟`))
  assert.match(first.watch.summary, /订单异常 1 分钟/)
  assert.match(first.watch.summary, /周已结束/)
  const again = ok(run(ledgerScript, paperPath, dbPath, original.sourceSha256))
  assert.deepEqual({ ...again, asOf: first.asOf }, first)
  const wrong = run(ledgerScript, paperPath, dbPath, '0'.repeat(64))
  assert.equal(wrong.status, 1)
  assert.equal(wrong.stdout, '')
  assert.match(wrong.stderr, /复验指纹不符/)
  assert.doesNotMatch(wrong.stderr, /secret-plan-sentinel|ledger-private|watch-private|lb-reconcile-week/)
  const corrected = ok(run(ledgerScript, paperPath, dbPath, original.sourceSha256))
  assert.deepEqual({ ...corrected, asOf: first.asOf }, first)
  assert.deepEqual(listing(), beforeListing)
  assert.deepEqual(bytes(), beforeBytes)
})

s.test('CLI rejects bad arguments, bad sources and internal contradictions without output or writes', () => {
  const clock = Date.now()
  const midnight = Math.floor((clock + 8 * HOUR) / DAY) * DAY - 8 * HOUR
  const currentMonday = midnight - ((new Date(midnight + 8 * HOUR).getUTCDay() + 6) % 7) * DAY
  const start = currentMonday - 7 * DAY
  const rejectRoot = join(cliRoot, 'reject')
  mkdirSync(rejectRoot)
  const paperPath = join(rejectRoot, 'ledger.json')
  const dbPath = join(rejectRoot, 'watch.sqlite')
  const otherPath = join(rejectRoot, 'other.json')
  const emptyDb = join(rejectRoot, 'empty.sqlite')
  const brokenDb = join(rejectRoot, 'broken.sqlite')
  const brokenLedger = join(rejectRoot, 'broken-ledger.json')
  const shapeLedger = join(rejectRoot, 'shape-ledger.json')
  const dateLedger = join(rejectRoot, 'date-ledger.json')
  const futureLedger = join(rejectRoot, 'future-ledger.json')
  const createdAt = new Date(start - 10 * DAY).toISOString()
  const state = () => ({
    version: 3, createdAt, seq: 1, cash: { HKD: 1_000_000 }, positions: {}, shorts: {}, adjustments: [],
    orders: [{
      id: 'P1', symbol: '700.HK', mode: 'paper', book: 'paper', pipeline: 'secret-plan-sentinel',
      currency: 'HKD', side: 'Buy', status: 'Filled', filledAt: new Date(start + 10 * HOUR).toISOString(),
      createdAt: new Date(start - DAY).toISOString(), filledQuantity: 10, notional: 100,
      fees: { total: 1 }, realizedPnl: 0, note: 'private-ledger-note-sentinel', ticket: 'ticket-sentinel',
    }],
    note: 'private-top-note',
  })
  writeFileSync(paperPath, JSON.stringify(state(), null, 2))
  writeFileSync(otherPath, JSON.stringify({ ...state(), note: 'other-private-note' }, null, 2))
  writeFileSync(brokenLedger, '{not-json private-ledger-sentinel')
  writeFileSync(shapeLedger, JSON.stringify({ createdAt, orders: [] }))
  writeFileSync(dateLedger, JSON.stringify({ ...state(), createdAt: 'not-a-date' }))
  writeFileSync(futureLedger, JSON.stringify({ ...state(), createdAt: new Date(clock + 2 * DAY).toISOString() }))
  writeFileSync(brokenDb, 'private-db-sentinel')
  const db = createWatchHistory({ file: dbPath, markets: ['HK', 'US'], holidays: {}, identity: () => [paperPath, createdAt] })
  db.tick({ mode: 'paper', at: start + 10 * HOUR + 5000 })
  db.close()
  const blank = createWatchHistory({ file: emptyDb, markets: ['HK', 'US'], holidays: {}, identity: () => [otherPath, createdAt] })
  blank.tick({ mode: 'paper', at: start + 10 * HOUR + 5000 })
  blank.close()
  const ledgerScript = fileURLToPath(new URL('../../scripts/reconcile-paper-week.mjs', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [ledgerScript, ...args], { encoding: 'utf8', windowsHide: true })
  const snapshot = () => {
    const listing = readdirSync(rejectRoot).sort()
    return { listing, bytes: Object.fromEntries(listing.map(name => [name, readFileSync(join(rejectRoot, name))])) }
  }
  const sensitive = /secret-plan-sentinel|private-ledger-note-sentinel|ticket-sentinel|private-top-note|other-private-note|private-db-sentinel|lb-reconcile-week/
  const base = run(paperPath, dbPath)
  assert.equal(base.status, 0, base.stderr)
  assert.doesNotMatch(base.stdout, sensitive)
  const digest = JSON.parse(base.stdout).ledgerSha256
  assert.match(digest, /^[a-f0-9]{64}$/)
  assert.deepEqual(Object.keys(JSON.parse(base.stdout)), ['mode', 'timeZone', 'start', 'until', 'asOf', 'ledgerSha256', 'watch', 'ledger', 'summary'])
  const reject = (args, reason) => {
    const before = snapshot()
    const res = run(...args)
    assert.equal(res.status, 1)
    assert.equal(res.stdout, '')
    assert.match(res.stderr, reason)
    assert.doesNotMatch(res.stderr, sensitive)
    assert.doesNotMatch(res.stderr, /lb-reconcile-week|\.sqlite|\.json|[a-f0-9]{64}/i)
    assert.deepEqual(snapshot(), before)
  }
  reject([], /用法/)
  reject([paperPath], /用法/)
  reject([paperPath, dbPath, digest, 'extra'], /用法/)
  reject(['ledger.json', dbPath], /用法/)
  reject([paperPath, 'watch.sqlite'], /用法/)
  reject([paperPath, dbPath, 'xyz'], /用法/)
  reject([paperPath, dbPath, 'A'.repeat(64)], /用法/)
  reject([join(rejectRoot, 'absent.json'), dbPath], /本地模拟账本不可用；未核实/)
  reject([brokenLedger, dbPath], /本地模拟账本不可用；未核实/)
  reject([shapeLedger, dbPath], /本地模拟账本不可用；未核实/)
  reject([dateLedger, dbPath], /本地模拟账本不可用；未核实/)
  reject([futureLedger, dbPath], /本地模拟账本不可用；未核实/)
  reject([paperPath, join(rejectRoot, 'absent.sqlite')], /本地模拟检查记录不可用；未核实/)
  reject([paperPath, brokenDb], /本地模拟检查记录不可用；未核实/)
  reject([otherPath, dbPath], /本周无匹配检查记录/)
  reject([paperPath, emptyDb], /本周无匹配检查记录/)
  reject([paperPath, dbPath, '0'.repeat(64)], /复验指纹不符；不能沿用原结论/)
  const fault = `import {registerHooks} from 'node:module';registerHooks({load(url,ctx,next){
    if(!url.endsWith('/lib/watch-history.js')) return next(url,ctx);
    const source='import {paperWatchReceipt as read} from "./watch-history.js?original";'+
      'export function paperWatchReceipt(...args){const r=read(...args);'+
      'const item=r.week.markets.find(entry=>entry.market==="HK");item.periods[0].checked++;return r}'
    return {format:'module',shortCircuit:true,source}
  }})`
  const preload = 'data:text/javascript;base64,' + Buffer.from(fault).toString('base64')
  const beforeBroken = snapshot()
  const contradiction = spawnSync(process.execPath, ['--import', preload, ledgerScript, paperPath, dbPath], { encoding: 'utf8', windowsHide: true })
  assert.equal(contradiction.status, 1)
  assert.equal(contradiction.stdout, '')
  assert.match(contradiction.stderr, /上周核对证据不一致；未核实/)
  assert.doesNotMatch(contradiction.stderr, sensitive)
  assert.deepEqual(snapshot(), beforeBroken)
  const change = `import {registerHooks} from 'node:module';registerHooks({load(url,ctx,next){
    const result=next(url,ctx);
    if(!url.endsWith('/scripts/reconcile-paper-week.mjs')) return result;
    const target=${JSON.stringify('const last = readLedger(paper)')};
    const source=String(result.source);
    if(!source.includes(target)) throw new Error('probe target missing');
    return {...result, source: source.replace(target,
      ${JSON.stringify("const last = (process.getBuiltinModule('node:fs').appendFileSync(paper, ' '), readLedger(paper))")})};
  }})`
  const changePreload = 'data:text/javascript;base64,' + Buffer.from(change).toString('base64')
  const beforeChange = snapshot()
  const changed = spawnSync(process.execPath, ['--import', changePreload, ledgerScript, paperPath, dbPath], { encoding: 'utf8', windowsHide: true })
  assert.equal(changed.status, 1)
  assert.equal(changed.stdout, '')
  assert.match(changed.stderr, /本地模拟账本在读取期间发生变化；未核实/)
  assert.doesNotMatch(changed.stderr, sensitive)
  const afterChange = snapshot()
  assert.deepEqual(afterChange.listing, beforeChange.listing)
  assert.deepEqual(afterChange.bytes['ledger.json'], Buffer.concat([beforeChange.bytes['ledger.json'], Buffer.from(' ')]))
  for (const name of afterChange.listing) {
    if (name !== 'ledger.json') assert.deepEqual(afterChange.bytes[name], beforeChange.bytes[name], name)
  }
  writeFileSync(paperPath, beforeChange.bytes['ledger.json'])
})

function singleSideFault(mutate) {
  const paper = ledger({ id: 'P700', filledAt: midIso })
  const sides = collectPaperWeek(paper.state, now)
  const before = {
    days: sides.days.map(day => ({ orders: structuredClone(day.orders), reasons: [...day.reasons] })),
    week: { orders: structuredClone(sides.week.orders), reasons: [...sides.week.reasons] },
  }
  mutate(sides)
  assert.deepEqual(
    sides.days.map(day => ({ orders: day.orders, reasons: day.reasons })),
    before.days,
  )
  assert.deepEqual({ orders: sides.week.orders, reasons: sides.week.reasons }, before.week)
  return comparePaperWeek(sides.days, sides.week)
}

s.test('F1 positive control: fee 1->99 remains one confirmed currency difference', () => {
  const result = singleSideFault(sides => {
    sides.week.report.byCurrency[0].fees = 99
  })
  assert.deepEqual(result.differences, [
    { scope: 'currency', currency: 'HKD', field: 'fees', day: 1, week: 99 },
  ])
})

s.test('F1 locates a week fills 1->99 conflict instead of matched', () => {
  const result = singleSideFault(sides => {
    sides.week.report.byCurrency[0].fills = 99
  })
  assert.deepEqual(result.differences, [
    { scope: 'currency', currency: 'HKD', window: 'week', field: 'fills', reported: 99, verified: 1 },
  ])
  assert.equal(result.status, 'different')
  assert.deepEqual(result.reasons, [])
  assert.doesNotMatch(JSON.stringify(result), /P700|"a"/)
})

s.test('F1 locates a day plan buys 1->0 conflict instead of matched', () => {
  const result = singleSideFault(sides => {
    sides.days[2].report.byPipeline[0].buys = 0
  })
  assert.deepEqual(result.differences, [
    {
      scope: 'pipeline', currency: 'HKD', pipeline: 'P1',
      window: '2026-12-30', field: 'buys', reported: 0, verified: 1,
    },
  ])
  assert.equal(result.status, 'different')
  assert.deepEqual(result.reasons, [])
})

s.test('F1 locates simultaneous week fills and buys tampering', () => {
  const result = singleSideFault(sides => {
    for (const row of [sides.week.report.byCurrency[0], sides.week.report.byPipeline[0]]) {
      row.fills = 99
      row.buys = 99
    }
  })
  assert.deepEqual(result.differences, [
    { scope: 'currency', currency: 'HKD', window: 'week', field: 'fills', reported: 99, verified: 1 },
    { scope: 'currency', currency: 'HKD', window: 'week', field: 'buys', reported: 99, verified: 1 },
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P1', window: 'week', field: 'fills', reported: 99, verified: 1 },
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P1', window: 'week', field: 'buys', reported: 99, verified: 1 },
  ])
  assert.equal(result.status, 'different')
  assert.deepEqual(result.reasons, [])
})

s.test('F2 marks a missing plan row incomplete instead of matched', () => {
  const result = singleSideFault(sides => {
    sides.week.report.byPipeline = sides.week.report.byPipeline.filter(row => row.pipeline !== 'a')
  })
  assert.deepEqual(result.differences, [])
  assert.equal(result.status, 'incomplete')
  assert.deepEqual(result.reasons, ['missing-group'])
})

s.test('F2 marks an unknown weekly fee incomplete and keeps null, not zero', () => {
  const result = singleSideFault(sides => {
    sides.week.report.byCurrency[0].fees = null
    sides.week.report.byPipeline[0].fees = null
  })
  assert.deepEqual(result.differences, [])
  assert.equal(result.week.byCurrency[0].fees, null)
  assert.equal(result.week.byPipeline[0].fees, null)
  assert.equal(result.status, 'incomplete')
  assert.deepEqual(result.reasons, ['amount-missing'])
})

s.test('F2 marks a duplicate currency row incomplete instead of matched', () => {
  const result = singleSideFault(sides => {
    sides.week.report.byCurrency.push(structuredClone(sides.week.report.byCurrency[0]))
  })
  assert.deepEqual(result.differences, [])
  assert.equal(result.status, 'incomplete')
  assert.deepEqual(result.reasons, ['duplicate-group'])
})

s.test('F2 marks a duplicate plan row and a same-day missing row incomplete', () => {
  const duplicate = singleSideFault(sides => {
    sides.week.report.byPipeline.push(structuredClone(sides.week.report.byPipeline[0]))
  })
  assert.deepEqual(duplicate.differences, [])
  assert.equal(duplicate.status, 'incomplete')
  assert.deepEqual(duplicate.reasons, ['duplicate-group'])
  const missing = singleSideFault(sides => {
    sides.days[2].report.byPipeline = sides.days[2].report.byPipeline.filter(row => row.pipeline !== 'a')
  })
  assert.deepEqual(missing.differences, [])
  assert.equal(missing.status, 'incomplete')
  assert.deepEqual(missing.reasons, ['missing-group'])
})

s.test('F1 rejects negative and fractional display counts without confirming the polluted field', () => {
  for (const [field, bad] of [['fills', -1], ['buys', 1.5], ['sells', 0.25]]) {
    const result = singleSideFault(sides => {
      sides.week.report.byCurrency[0][field] = bad
    })
    assert.deepEqual(result.differences, [])
    assert.equal(result.status, 'incomplete')
    assert.deepEqual(result.reasons, ['invalid-count'])
    assert.equal(result.week.byCurrency[0][field], bad)
  }
  const dayPlan = singleSideFault(sides => {
    sides.days[2].report.byPipeline[0].buys = -3
  })
  assert.deepEqual(dayPlan.differences, [])
  assert.equal(dayPlan.status, 'incomplete')
  assert.deepEqual(dayPlan.reasons, ['invalid-count'])
})

s.test('F2 keeps a confirmed fee difference in another scope alongside duplicate and invalid counts', () => {
  const duplicate = singleSideFault(sides => {
    sides.week.report.byCurrency.push(structuredClone(sides.week.report.byCurrency[0]))
    sides.week.report.byPipeline[0].fees = 99
  })
  assert.deepEqual(duplicate.differences, [
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P1', field: 'fees', day: 1, week: 99 },
  ])
  assert.equal(duplicate.status, 'incomplete')
  assert.deepEqual(duplicate.reasons, ['duplicate-group'])
  const invalid = singleSideFault(sides => {
    sides.week.report.byCurrency[0].fills = -1
    sides.week.report.byPipeline[0].fees = 99
  })
  assert.deepEqual(invalid.differences, [
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P1', field: 'fees', day: 1, week: 99 },
  ])
  assert.equal(invalid.status, 'incomplete')
  assert.deepEqual(invalid.reasons, ['invalid-count'])
})

s.test('F2 treats a week-only fee change as a confirmed difference, not incompleteness', () => {
  const result = singleSideFault(sides => {
    sides.week.report.byPipeline[0].fees = 99
  })
  assert.deepEqual(result.differences, [
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P1', field: 'fees', day: 1, week: 99 },
  ])
  assert.equal(result.status, 'different')
  assert.deepEqual(result.reasons, [])
})

function i5Fault(mutate) {
  const paper = ledger({ id: 'P700', filledAt: midIso })
  const sides = collectPaperWeek(paper.state, now)
  const before = {
    dayOrders: sides.days.map(day => structuredClone(day.orders)),
    weekOrders: structuredClone(sides.week.orders),
    dayLengths: sides.days.map(day => day.orders.length),
    weekLength: sides.week.orders.length,
    reasons: { days: sides.days.map(day => [...day.reasons]), week: [...sides.week.reasons] },
  }
  mutate(sides)
  sides.days.forEach((day, index) => {
    assert.deepEqual(day.orders.slice(0, before.dayLengths[index]), before.dayOrders[index])
  })
  assert.deepEqual(sides.week.orders.slice(0, before.weekLength), before.weekOrders)
  assert.deepEqual(sides.days.map(day => day.reasons), before.reasons.days)
  assert.deepEqual(sides.week.reasons, before.reasons.week)
  return comparePaperWeek(sides.days, sides.week)
}

s.test('I5 day and week rows reject invalid currencies, hide sentinels and keep valid plan codes', () => {
  const baseline = singleSideFault(() => {})
  assert.equal(baseline.status, 'matched')
  assert.deepEqual(baseline.reasons, [])
  assert.deepEqual(baseline.differences, [])

  const variants = [
    ['sentinel currency', row => { row.currency = 'SENTINEL-USD' }],
    ['null currency', row => { row.currency = null }],
    ['missing currency', row => { delete row.currency }],
  ]
  const targets = [
    ['day', sides => sides.days[2]],
    ['week', sides => sides.week],
  ]
  const kinds = [
    ['currency row', (target, apply) => {
      const row = structuredClone(target.report.byCurrency[0])
      apply(row)
      row.fees = 777
      row.turnover = 999
      target.report.byCurrency.push(row)
    }],
    ['plan row', (target, apply) => {
      const row = structuredClone(target.report.byPipeline[0])
      row.pipeline = '0-SENTINEL-PLAN'
      apply(row)
      row.fees = 777
      target.report.byPipeline.push(row)
    }],
    ['identity', (target, apply) => {
      const row = structuredClone(target.orders[0])
      row.id = 'P900'
      row.pipeline = '0-SENTINEL-PLAN'
      apply(row)
      target.orders.push(row)
    }],
  ]

  for (const [targetLabel, pick] of targets) {
    for (const [kindLabel, build] of kinds) {
      for (const [variantLabel, apply] of variants) {
        const result = i5Fault(sides => build(pick(sides), apply))
        const label = `${targetLabel} ${kindLabel} ${variantLabel}`
        assert.equal(result.status, 'incomplete', label)
        assert.deepEqual(result.reasons, ['type-unknown'], label)
        assert.deepEqual(result.days, baseline.days, label)
        assert.deepEqual(result.week, baseline.week, label)
        assert.deepEqual(result.differences, [], label)
        assert.doesNotMatch(JSON.stringify(result), /SENTINEL/, label)
      }
    }
  }
})

s.test('I5 a confirmed fee difference survives alongside an invalid-currency row', () => {
  const result = i5Fault(sides => {
    sides.week.report.byPipeline[0].fees = 99
    const row = structuredClone(sides.week.report.byPipeline[0])
    row.pipeline = '0-SENTINEL-PLAN'
    row.currency = 'SENTINEL-USD'
    sides.week.report.byPipeline.push(row)
  })
  assert.equal(result.status, 'incomplete')
  assert.deepEqual(result.reasons, ['type-unknown'])
  assert.deepEqual(result.differences, [
    { scope: 'pipeline', currency: 'HKD', pipeline: 'P1', field: 'fees', day: 1, week: 99 },
  ])
  assert.doesNotMatch(JSON.stringify(result), /SENTINEL/)

  const restored = singleSideFault(() => {})
  assert.equal(restored.status, 'matched')
  assert.deepEqual(restored.reasons, [])
  assert.deepEqual(restored.differences, [])
  assert.deepEqual(restored.week.byPipeline.map(row => row.pipeline), ['P1'])
})

function i5SourcePaper() {
  const order = (id, side, amount, fee, when, extra = {}) => ({
    id, symbol: '700.HK', currency: 'HKD', mode: 'paper', book: 'paper', status: 'Filled', pipeline: 'a',
    createdAt: when, filledAt: when, side, quantity: 1, filledQuantity: 1, avgFillPrice: amount,
    fees: { total: fee }, notional: amount, effect: side === 'Buy' ? 'Buy' : 'Sell', ...extra,
  })
  const orders = [
    order('P1', 'Buy', 100, 2, new Date(mid).toISOString()),
    order('P2', 'Sell', 110, 3, new Date(t2).toISOString(), { realizedPnl: 5 }),
  ]
  return {
    initialCash: { HKD: 1000 },
    state: {
      version: 3, seq: orders.length, createdAt: '2026-11-01T00:00:00+08:00',
      orders, cash: { HKD: 1005 }, adjustments: [], positions: {}, shorts: {},
    },
  }
}

s.test('I5 window-source injection propagates type-unknown through the week conclusion and fee review', () => {
  const paper = i5SourcePaper()
  const week = reconcilePaperWeek(paper, { now })
  assert.equal(week.ledger.status, 'matched')
  assert.deepEqual(week.ledger.reasons, [])
  assert.deepEqual(week.ledger.week.byCurrency.map(row => ({ currency: row.currency, fees: row.fees })), [
    { currency: 'HKD', fees: 5 },
  ])
  const fees = reviewPaperCycleFees(paper, { now })
  assert.equal(fees.status, 'verified')
  assert.deepEqual(fees.byCurrency, [{
    currency: 'HKD', status: 'verified', openingFees: 0, tradedFees: 5, closingFees: 0,
    closed: 1, closedFees: 5, beforeFees: 10, netPnl: 5, feeReversals: 0,
  }])

  const preload = 'data:text/javascript;base64,' + Buffer.from(`import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, next) {
    if (!url.endsWith('/lib/paper-week-reconcile.js')) return next(url, context)
    const result = next(url, context)
    const marker = 'const sides = collectPaperWeek(paper.state, ms)'
    const source = String(result.source)
    if (source.split(marker).length !== 2) throw new Error('marker count')
    const injected = marker + "; sides.week.report.byCurrency.push({ ...sides.week.report.byCurrency[0], currency: 'SENTINEL-USD', fees: 777, turnover: 999 });"
    return { ...result, source: source.replace(marker, injected) }
  },
})`).toString('base64')
  const weekModule = JSON.stringify(new URL('../../lib/paper-week-reconcile.js', import.meta.url).href)
  const feesModule = JSON.stringify(new URL('../../lib/paper-cycle-fees.js', import.meta.url).href)
  const script = `import assert from 'node:assert/strict'
import { reconcilePaperWeek } from ${weekModule}
import { reviewPaperCycleFees } from ${feesModule}
const order = (id, side, amount, fee, when, extra = {}) => ({
  id, symbol: '700.HK', currency: 'HKD', mode: 'paper', book: 'paper', status: 'Filled', pipeline: 'a',
  createdAt: when, filledAt: when, side, quantity: 1, filledQuantity: 1, avgFillPrice: amount,
  fees: { total: fee }, notional: amount, effect: side === 'Buy' ? 'Buy' : 'Sell', ...extra,
})
const orders = [
  order('P1', 'Buy', 100, 2, ${JSON.stringify(new Date(mid).toISOString())}),
  order('P2', 'Sell', 110, 3, ${JSON.stringify(new Date(t2).toISOString())}, { realizedPnl: 5 }),
]
const paper = {
  initialCash: { HKD: 1000 },
  state: {
    version: 3, seq: 2, createdAt: '2026-11-01T00:00:00+08:00',
    orders, cash: { HKD: 1005 }, adjustments: [], positions: {}, shorts: {},
  },
}
const now = ${JSON.stringify(now)}
const week = reconcilePaperWeek(paper, { now })
assert.equal(week.ledger.status, 'incomplete')
assert.deepEqual(week.ledger.reasons, ['type-unknown'])
assert.deepEqual(week.ledger.week.byCurrency.map(row => ({ currency: row.currency, fees: row.fees })), [
  { currency: 'HKD', fees: 5 },
])
assert.deepEqual(week.ledger.week.byPipeline.map(row => row.pipeline), ['P1'])
assert.doesNotMatch(JSON.stringify(week), /SENTINEL/)
const fees = reviewPaperCycleFees(paper, { now })
assert.equal(fees.status, 'incomplete')
assert.deepEqual(fees.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'type-unknown' }])
assert.doesNotMatch(JSON.stringify(fees), /SENTINEL/)
assert.match(fees.summary, /账本类型、币种或成交字段无法确认/)
assert.doesNotMatch(fees.summary, /已核实（费用勾稽相符）/)`
  const child = spawnSync(process.execPath, ['--import', preload, '--input-type=module', '-e', script], {
    encoding: 'utf8', windowsHide: true,
  })
  assert.equal(child.status, 0, child.stderr)
})

process.once('exit', () => {
  assert.equal(dirname(cliRoot), realpathSync(tmpdir()))
  assert.match(basename(cliRoot), /^lb-reconcile-week-[a-zA-Z0-9]{6}$/)
  rmSync(cliRoot, { recursive: true, force: true })
})

await s.run()

// C01 cycle-fee review. F3 is the shared hand-calculated ledger: an opening
// fee from the week before last (2), a sell that closes it in the previous
// week (fee 3), a buy in the previous week (fee 4) that closes this week (fee 1).
// Trade-week fees and closed-cycle fees answer different questions and must not
// be compared directly: 7 (traded in the week) vs 5 (cycles closed in the week)
// differ by carried-in 2 and carried-out 4, not by an error.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { suite } from './_harness.mjs'
import { paperPeriodReport } from '../../lib/paper-period-report.js'
import { paperEvaluation } from '../../lib/paper-evaluation.js'
import { describePaperCycleFees, reviewPaperCycleFees } from '../../lib/paper-cycle-fees.js'

const s = suite('paper-cycle-fees')
const now = Date.parse('2026-12-15T10:00:00+08:00')

function order(id, side, amount, fee, when, extra = {}) {
  return {
    id, symbol: '700.HK', currency: 'HKD', mode: 'paper', book: 'paper', status: 'Filled',
    createdAt: when, filledAt: when, side, quantity: 1, filledQuantity: 1, avgFillPrice: amount,
    fees: { total: fee }, notional: amount, effect: side === 'Buy' ? 'Buy' : 'Sell', ...extra,
  }
}

function f3() {
  const orders = [
    order('P1', 'Buy', 100, 2, '2026-12-04T10:00:00+08:00'),
    order('P2', 'Sell', 110, 3, '2026-12-08T10:00:00+08:00', { realizedPnl: 5 }),
    order('P3', 'Buy', 90, 4, '2026-12-11T10:00:00+08:00'),
    order('P4', 'Sell', 94, 1, '2026-12-14T10:00:00+08:00', { realizedPnl: -1 }),
  ]
  return {
    initialCash: { HKD: 1000 },
    state: {
      version: 3, seq: orders.length, createdAt: '2026-11-01T00:00:00+08:00',
      orders, cash: { HKD: 1004 }, adjustments: [], positions: {}, shorts: {},
    },
  }
}

s.test('F3 baseline: trade-week fees and closed-cycle fees both match the hand calculation', () => {
  const paper = f3()
  const before = structuredClone(paper)

  const previous = paperPeriodReport(paper, { now, period: 'previous' })
  const lastWeek = previous.previousWeek.byCurrency.find(row => row.currency === 'HKD')
  assert.deepEqual(
    { fills: lastWeek.fills, buys: lastWeek.buys, sells: lastWeek.sells, turnover: lastWeek.turnover, fees: lastWeek.fees, realized: lastWeek.realized },
    { fills: 2, buys: 1, sells: 1, turnover: 200, fees: 7, realized: 5 },
  )

  const current = paperPeriodReport(paper, { now, period: 'current' })
  const thisWeek = current.week.byCurrency.find(row => row.currency === 'HKD')
  assert.deepEqual(
    { fills: thisWeek.fills, buys: thisWeek.buys, sells: thisWeek.sells, turnover: thisWeek.turnover, fees: thisWeek.fees, realized: thisWeek.realized },
    { fills: 1, buys: 0, sells: 1, turnover: 94, fees: 1, realized: -1 },
  )

  const evaluation = paperEvaluation(paper, { now })
  const row = evaluation.byCurrency.find(item => item.currency === 'HKD')
  assert.equal(row.available, true)
  const closedLastWeek = row.review.weeks.find(week => week.monday === '2026-12-07')
  assert.deepEqual(
    { closed: closedLastWeek.closed, carried: closedLastWeek.carried, beforeFees: closedLastWeek.beforeFees, fees: closedLastWeek.fees, netPnl: closedLastWeek.netPnl },
    { closed: 1, carried: 1, beforeFees: 10, fees: 5, netPnl: 5 },
  )
  const closedThisWeek = row.review.weeks.find(week => week.monday === '2026-12-14')
  assert.deepEqual(
    { closed: closedThisWeek.closed, carried: closedThisWeek.carried, beforeFees: closedThisWeek.beforeFees, fees: closedThisWeek.fees, netPnl: closedThisWeek.netPnl },
    { closed: 1, carried: 1, beforeFees: 4, fees: 5, netPnl: -1 },
  )
  assert.equal(row.review.beforeFees, 14)
  assert.equal(row.review.fees, 10)
  assert.equal(row.review.netPnl, 4)
  assert.equal(row.completedCycles, 2)
  assert.equal(row.lossCycles, 1)
  assert.equal(row.positiveToLossAfterFees, 1)
  assert.equal(row.unfinishedCycleFees, 0)

  assert.deepEqual(paper, before)
})

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze)
    Object.freeze(value)
  }
  return value
}

s.test('F5 normal, cash/position corruption and restore keep the verified result per currency', () => {
  const paper = f3()
  const before = structuredClone(paper)
  const first = reviewPaperCycleFees(paper, { now })
  assert.equal(first.status, 'verified')
  assert.deepEqual(first.byCurrency, [{
    currency: 'HKD', status: 'verified', openingFees: 2, tradedFees: 7, closingFees: 4,
    closed: 1, closedFees: 5, beforeFees: 10, netPnl: 5, feeReversals: 0,
  }])
  assert.deepEqual(Object.keys(first), ['start', 'until', 'asOf', 'status', 'byCurrency', 'summary'])
  assert.equal(describePaperCycleFees(first), first.summary)
  assert.match(first.summary, /2 \+ 7 = 5 \+ 4/)

  const wrongCash = structuredClone(paper)
  wrongCash.state.cash.HKD = 1005
  const badCash = reviewPaperCycleFees(wrongCash, { now })
  assert.equal(badCash.status, 'incomplete')
  assert.deepEqual(badCash.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'replay' }])
  assert.match(badCash.summary, /资料不足/)
  assert.doesNotMatch(badCash.summary, /HKD：已核实/)

  const wrongPosition = structuredClone(paper)
  wrongPosition.state.positions = {
    '700.HK': { symbol: '700.HK', currency: 'HKD', book: 'paper', quantity: 1 },
  }
  const badPosition = reviewPaperCycleFees(wrongPosition, { now })
  assert.equal(badPosition.status, 'incomplete')
  assert.deepEqual(badPosition.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'replay' }])

  assert.deepEqual(reviewPaperCycleFees(paper, { now }), first)
  assert.deepEqual(paper, before)
})

s.test('F5 rejects missing seed, mid-week start, partial fills, shadow records, file objects and bad time', () => {
  const base = f3()

  const noSeed = structuredClone(base)
  delete noSeed.initialCash.HKD
  const noSeedResult = reviewPaperCycleFees(noSeed, { now })
  assert.equal(noSeedResult.status, 'incomplete')
  assert.deepEqual(noSeedResult.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'initial-cash' }])
  assert.match(noSeedResult.summary, /缺少可信的初始资金快照/)

  const noInitial = { state: structuredClone(base.state) }
  assert.deepEqual(reviewPaperCycleFees(noInitial, { now }).byCurrency, [
    { currency: 'HKD', status: 'incomplete', reason: 'initial-cash' },
  ])

  const midWeek = {
    initialCash: { HKD: 1000 },
    state: {
      version: 3, seq: 2, createdAt: '2026-12-10T00:00:00+08:00',
      orders: [
        order('P1', 'Buy', 100, 2, '2026-12-10T10:00:00+08:00'),
        order('P2', 'Sell', 110, 3, '2026-12-11T10:00:00+08:00', { realizedPnl: 5 }),
      ],
      cash: { HKD: 1005 }, adjustments: [], positions: {}, shorts: {},
    },
  }
  const midWeekResult = reviewPaperCycleFees(midWeek, { now })
  assert.equal(midWeekResult.status, 'incomplete')
  assert.deepEqual(midWeekResult.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'coverage-unknown' }])

  const partial = structuredClone(base)
  partial.state.orders[1] = { ...partial.state.orders[1], status: 'PartiallyFilled' }
  assert.deepEqual(reviewPaperCycleFees(partial, { now }).byCurrency, [
    { currency: 'HKD', status: 'incomplete', reason: 'order-execution' },
  ])

  const shadow = structuredClone(base)
  shadow.state.orders[1] = { ...shadow.state.orders[1], book: 'shadow' }
  const shadowResult = reviewPaperCycleFees(shadow, { now })
  assert.equal(shadowResult.status, 'incomplete')
  assert.deepEqual(shadowResult.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'mixed' }])

  const withFile = structuredClone(base)
  Object.defineProperty(withFile, 'file', { get() { throw new Error('must not touch the file') } })
  const fileResult = reviewPaperCycleFees(withFile, { now })
  assert.equal(fileResult.status, 'incomplete')
  assert.deepEqual(fileResult.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'snapshot-file' }])

  const badTime = reviewPaperCycleFees(base, { now: 'not-a-time' })
  assert.deepEqual(
    { start: badTime.start, until: badTime.until, asOf: badTime.asOf, status: badTime.status, byCurrency: badTime.byCurrency },
    { start: null, until: null, asOf: null, status: 'incomplete', byCurrency: [] },
  )
  assert.match(badTime.summary, /读取时间无效/)

  const empty = {
    initialCash: { HKD: 1000 },
    state: {
      version: 3, seq: 0, createdAt: '2026-11-01T00:00:00+08:00',
      orders: [], cash: { HKD: 1000 }, adjustments: [], positions: {}, shorts: {},
    },
  }
  const emptyResult = reviewPaperCycleFees(empty, { now })
  assert.deepEqual({ status: emptyResult.status, byCurrency: emptyResult.byCurrency }, { status: 'empty', byCurrency: [] })
  assert.match(emptyResult.summary, /完整为空/)
  assert.doesNotMatch(emptyResult.summary, /零收益/)
  assert.deepEqual(reviewPaperCycleFees(empty, { now }), emptyResult)
})

s.test('F5 one failing currency never hides a healthy one; verified rows never leak sentinels', () => {
  const paper = f3()
  paper.state.orders.push(
    order('P5', 'Buy', 100, 0, '2026-12-09T10:00:00+08:00', { symbol: 'AAPL.US', currency: 'USD' }),
    order('P6', 'Sell', 100, 0, '2026-12-10T10:00:00+08:00', { symbol: 'AAPL.US', currency: 'USD', realizedPnl: 0 }),
  )
  paper.state.seq = 6
  paper.state.cash.USD = 500
  paper.initialCash.USD = 500
  paper.state.orders[0] = { ...paper.state.orders[0], pipeline: 'PL-SENTINEL-NAME', note: 'SENTINEL-NOTE' }
  paper.memo = 'SENTINEL-MEMO'
  deepFreeze(paper)

  const healthy = reviewPaperCycleFees(paper, { now })
  assert.equal(healthy.status, 'verified')
  assert.deepEqual(healthy.byCurrency.map(row => row.currency), ['HKD', 'USD'])
  const usd = healthy.byCurrency[1]
  assert.deepEqual(usd, {
    currency: 'USD', status: 'verified', openingFees: 0, tradedFees: 0, closingFees: 0,
    closed: 1, closedFees: 0, beforeFees: 0, netPnl: 0, feeReversals: 0,
  })
  assert.match(healthy.summary, /USD：已核实。周初未结束回合费用 0，本周成交费用 0，周内结束 1 轮回合费用 0/)
  assert.doesNotMatch(JSON.stringify(healthy), /SENTINEL|PL-SENTINEL/)

  const broken = structuredClone(paper)
  broken.state.cash.USD = 501
  const mixed = reviewPaperCycleFees(broken, { now })
  assert.equal(mixed.status, 'incomplete')
  assert.deepEqual(mixed.byCurrency[0], healthy.byCurrency[0])
  assert.deepEqual(mixed.byCurrency[1], { currency: 'USD', status: 'incomplete', reason: 'replay' })
  assert.deepEqual(Object.keys(mixed.byCurrency[1]).sort(), ['currency', 'reason', 'status'])
  assert.match(mixed.summary, /HKD：已核实/)
  assert.match(mixed.summary, /USD：资料不足/)
  assert.equal(describePaperCycleFees(mixed), mixed.summary)
  assert.doesNotMatch(JSON.stringify(mixed), /SENTINEL|PL-SENTINEL/)
})

function withFault(paperJson, fault) {
  const preload = 'data:text/javascript;base64,' + Buffer.from(fault).toString('base64')
  const script = `import { readFileSync } from 'node:fs'
import { reviewPaperCycleFees } from ${JSON.stringify(new URL('../../lib/paper-cycle-fees.js', import.meta.url).href)}
const paper = JSON.parse(readFileSync(${JSON.stringify(paperJson)}, 'utf8'))
process.stdout.write(JSON.stringify(reviewPaperCycleFees(paper, { now: ${now} })))`
  const child = spawnSync(process.execPath, ['--import', preload, '--input-type=module', '-e', script], { encoding: 'utf8', windowsHide: true })
  assert.equal(child.status, 0, child.stderr)
  return JSON.parse(child.stdout)
}

const weekFault = delta => `import {registerHooks} from 'node:module';registerHooks({load(url,ctx,next){
  if(!url.endsWith('/lib/paper-week-reconcile.js')) return next(url,ctx);
  const source='import * as original from "./paper-week-reconcile.js?original";'+
    'export const collectPaperWeek=original.collectPaperWeek, comparePaperWeek=original.comparePaperWeek, weekBounds=original.weekBounds;'+
    'export function reconcilePaperWeek(...args){const r=original.reconcilePaperWeek(...args);'+
    'const row=r.ledger.week.byCurrency.find(x=>x.currency==="HKD");if(row)row.fees+=(${delta});return r}'
  return {format:'module',shortCircuit:true,source}
}})`

const closingFault = `import {registerHooks} from 'node:module';registerHooks({load(url,ctx,next){
  if(!url.endsWith('/lib/paper-evaluation.js')) return next(url,ctx);
  const source='import * as original from "./paper-evaluation.js?original";'+
    'export const replayInputs=original.replayInputs, replay=original.replay, paperEvaluation=original.paperEvaluation;'+
    'export function paperCycleTrace(...args){const r=original.paperCycleTrace(...args);'+
    'for(const row of r.byCurrency??[]){let target=null;'+
    'for(const p of row.trace?.positions??[]) if(p.at<Date.parse("2026-12-14T00:00:00+08:00")) target=p;'+
    'if(target&&!target.flat) target.fees-=1} return r}'
  return {format:'module',shortCircuit:true,source}
}})`

const activityHideFault = `import {registerHooks} from 'node:module';registerHooks({load(url,ctx,next){
  if(!url.endsWith('/lib/paper-week-reconcile.js')) return next(url,ctx);
  const source='import * as original from "./paper-week-reconcile.js?original";'+
    'export const collectPaperWeek=original.collectPaperWeek, comparePaperWeek=original.comparePaperWeek, weekBounds=original.weekBounds;'+
    'export function reconcilePaperWeek(...args){const r=original.reconcilePaperWeek(...args);'+
    'r.ledger.week.byCurrency=[];for(const d of r.ledger.days)d.byCurrency=[];return r}'
  return {format:'module',shortCircuit:true,source}
}})`

s.test('F3 independent observations reject single-side drift, enforce the 1e-6 tolerance and keep later trades out', () => {
  const fixture = s.json('f3-independent.json', f3())
  const base = reviewPaperCycleFees(f3(), { now })
  const hkd = base.byCurrency[0]
  assert.deepEqual(
    [hkd.openingFees, hkd.tradedFees, hkd.closedFees, hkd.closingFees],
    [2, 7, 5, 4],
  )
  assert.equal(hkd.openingFees + hkd.tradedFees, hkd.closedFees + hkd.closingFees)

  for (const delta of [1, -1]) {
    const result = withFault(fixture, weekFault(delta))
    assert.equal(result.status, 'different')
    assert.deepEqual(result.byCurrency, [{ currency: 'HKD', status: 'different', reason: 'fee-mismatch' }])
    assert.match(result.summary, /存在差异/)
    assert.doesNotMatch(JSON.stringify(result), /openingFees|tradedFees|netPnl/)
  }
  const closing = withFault(fixture, closingFault)
  assert.equal(closing.status, 'different')
  assert.deepEqual(closing.byCurrency, [{ currency: 'HKD', status: 'different', reason: 'fee-mismatch' }])

  const within = withFault(fixture, weekFault(0.0000009))
  assert.equal(within.status, 'verified')
  assert.equal(within.byCurrency[0].tradedFees, 7.0000009)
  assert.equal(within.byCurrency[0].netPnl, 5)
  const at = withFault(fixture, weekFault(0.000001))
  assert.equal(at.status, 'different')
  assert.deepEqual(at.byCurrency, [{ currency: 'HKD', status: 'different', reason: 'fee-mismatch' }])

  const later = f3()
  later.state.orders.push(order('P5', 'Buy', 80, 10, '2026-12-14T11:00:00+08:00'))
  later.state.cash.HKD = 914
  later.state.seq = 5
  later.state.positions = {
    '700.HK': { symbol: '700.HK', currency: 'HKD', book: 'paper', quantity: 1 },
  }
  const after = reviewPaperCycleFees(later, { now })
  assert.equal(after.status, 'verified')
  assert.deepEqual(after, base)
  assert.equal(after.byCurrency[0].closingFees, 4)
})

function paperOf(orders, cash, initialCash = cash) {
  return {
    initialCash,
    state: {
      version: 3, seq: orders.length, createdAt: '2026-11-01T00:00:00+08:00',
      orders, cash, adjustments: [], positions: {}, shorts: {},
    },
  }
}

s.test('F4 same-week cycles report gross, fees and fee reversals without confusing break-even', () => {
  const build = last => paperOf([
    order('P1', 'Buy', 100, 2, '2026-12-07T10:00:00+08:00'),
    order('P2', 'Sell', 110, 3, '2026-12-08T10:00:00+08:00', { realizedPnl: 5 }),
    order('P3', 'Buy', 90, 4, '2026-12-09T10:00:00+08:00'),
    order('P4', 'Sell', last, 1, '2026-12-11T12:00:00+08:00', { realizedPnl: last - 95 }),
  ], { HKD: 910 + last }, { HKD: 1000 })
  const reversed = build(94)
  reversed.memo = 'SENTINEL-F4'
  reversed.state.orders[0].note = 'SENTINEL-NOTE'
  deepFreeze(reversed)
  const before = JSON.stringify(reversed)

  const result = reviewPaperCycleFees(reversed, { now })
  assert.equal(result.status, 'verified')
  assert.deepEqual(result.byCurrency, [{
    currency: 'HKD', status: 'verified', openingFees:0, tradedFees:10, closingFees:0,
    closed:2, closedFees:10, beforeFees:14, netPnl:4, feeReversals:1,
  }])
  assert.match(result.summary, /0 \+ 10 = 10 \+ 0/)
  assert.match(result.summary, /结束回合扣费前损益 14，扣费后损益 4，扣费导致由盈转亏 1 轮/)
  assert.doesNotMatch(JSON.stringify(result), /SENTINEL/)
  assert.equal(JSON.stringify(reversed), before)

  const flat = reviewPaperCycleFees(build(95), { now })
  assert.equal(flat.status, 'verified')
  assert.deepEqual(flat.byCurrency, [{
    currency: 'HKD', status: 'verified', openingFees:0, tradedFees:10, closingFees:0,
    closed:2, closedFees:10, beforeFees:15, netPnl:5, feeReversals:0,
  }])
  assert.match(flat.summary, /扣费导致由盈转亏 0 轮/)
})

s.test('F4 same-millisecond symbol switch and weekly boundary are judged after all fills at that timestamp', () => {
  const build = sellAt => paperOf([
    order('P1', 'Buy', 100, 2, '2026-12-07T10:00:00+08:00'),
    order('P2', 'Sell', 110, 3, '2026-12-13T10:00:00+08:00', { realizedPnl: 5 }),
    order('P3', 'Buy', 50, 4, '2026-12-13T10:00:00+08:00', { symbol: '9988.HK' }),
    order('P4', 'Sell', 56, 1, sellAt, { symbol: '9988.HK', realizedPnl: 6 }),
  ], { HKD: 1006 }, { HKD: 1000 })

  const early = reviewPaperCycleFees(build('2026-12-13T23:59:59.999+08:00'), { now })
  assert.equal(early.status, 'verified')
  assert.deepEqual(early.byCurrency, [{
    currency: 'HKD', status: 'verified', openingFees:0, tradedFees:10, closingFees:0,
    closed:1, closedFees:10, beforeFees:16, netPnl:6, feeReversals:0,
  }])
  assert.match(early.summary, /0 \+ 10 = 10 \+ 0/)

  for (const sellAt of ['2026-12-14T00:00:00.000+08:00', '2026-12-14T00:00:00.001+08:00']) {
    const late = reviewPaperCycleFees(build(sellAt), { now })
    assert.equal(late.status, 'verified')
    assert.deepEqual(late.byCurrency, [{
      currency: 'HKD', status: 'verified', openingFees:0, tradedFees:9, closingFees:9,
      closed:0, closedFees:null, beforeFees:null, netPnl:null, feeReversals:null,
    }])
    assert.match(late.summary, /周内无回合结束（结束回合费用、扣费前后损益和由盈转亏数不提供）/)
    assert.match(late.summary, /费用核对 0 \+ 9 = 0 \+ 9/)
  }
})

s.test('F4 an open holding week keeps nulls while another currency shows real zeroes without mixing coins', () => {
  const paper = paperOf([
    order('P1', 'Buy', 100, 2, '2026-12-04T10:00:00+08:00'),
    order('P2', 'Sell', 110, 3, '2026-12-14T10:00:00+08:00', { realizedPnl: 5 }),
    order('P3', 'Buy', 100, 0, '2026-12-08T10:00:00+08:00', { symbol: 'AAPL.US', currency: 'USD' }),
    order('P4', 'Sell', 100, 0, '2026-12-09T10:00:00+08:00', { symbol: 'AAPL.US', currency: 'USD', realizedPnl: 0 }),
  ], { HKD: 1005, USD: 500 }, { HKD: 1000, USD: 500 })
  paper.memo = 'SENTINEL-F4'
  paper.state.orders[0].note = 'SENTINEL-NOTE'
  deepFreeze(paper)
  const before = JSON.stringify(paper)

  const result = reviewPaperCycleFees(paper, { now })
  assert.equal(result.status, 'verified')
  assert.deepEqual(result.byCurrency, [
    { currency: 'HKD', status: 'verified', openingFees:2, tradedFees:0, closingFees:2, closed:0, closedFees:null, beforeFees:null, netPnl:null, feeReversals:null },
    { currency: 'USD', status: 'verified', openingFees:0, tradedFees:0, closingFees:0, closed:1, closedFees:0, beforeFees:0, netPnl:0, feeReversals:0 },
  ])
  assert.match(result.summary, /费用核对 2 \+ 0 = 0 \+ 2/)
  assert.match(result.summary, /周内结束 1 轮回合费用 0/)
  assert.match(result.summary, /不构成收益率、券商对账或实盘能力证明/)
  assert.doesNotMatch(JSON.stringify(result), /SENTINEL/)
  assert.equal(JSON.stringify(paper), before)
})

s.test('I1 empty-ledger money checks cover cash, seed and tolerance without inventing rows', () => {
  const empty = (cash, initialCash = { HKD: 1000 }) => paperOf([], cash, initialCash)
  const base = reviewPaperCycleFees(empty({ HKD: 1000 }), { now })
  assert.equal(base.status, 'empty')
  assert.deepEqual(base.byCurrency, [])
  assert.match(base.summary, /完整为空/)

  const short = reviewPaperCycleFees(empty({ HKD: 999 }), { now })
  assert.equal(short.status, 'incomplete')
  assert.deepEqual(short.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'replay' }])
  assert.match(short.summary, /现金/)
  assert.doesNotMatch(JSON.stringify(short), /openingFees|tradedFees|netPnl/)

  for (const initialCash of [{}, { HKD: 0 }, { HKD: -1 }]) {
    const result = reviewPaperCycleFees(empty({ HKD: 1000 }, initialCash), { now })
    assert.equal(result.status, 'incomplete')
    assert.deepEqual(result.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'initial-cash' }])
    assert.match(result.summary, /缺少可信的初始资金快照/)
    assert.doesNotMatch(JSON.stringify(result), /openingFees|tradedFees|netPnl/)
  }

  const onlySeedUsd = reviewPaperCycleFees(empty({ HKD: 1000 }, { HKD: 1000, USD: 500 }), { now })
  assert.equal(onlySeedUsd.status, 'incomplete')
  assert.deepEqual(onlySeedUsd.byCurrency, [{ currency: 'USD', status: 'incomplete', reason: 'replay' }])
  assert.doesNotMatch(JSON.stringify(onlySeedUsd.byCurrency), /verified|openingFees/)

  const within = reviewPaperCycleFees(empty({ HKD: 1000.000009 }), { now })
  assert.equal(within.status, 'empty')
  assert.deepEqual(within.byCurrency, [])
  const outside = reviewPaperCycleFees(empty({ HKD: 1000.000011 }), { now })
  assert.equal(outside.status, 'incomplete')
  assert.deepEqual(outside.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'replay' }])
  assert.deepEqual(reviewPaperCycleFees(empty({ HKD: 1000 }), { now }), base)
})

s.test('I2 active HKD stays verified while idle USD cash drift rejects and restores', () => {
  const orders = [
    order('P1', 'Buy', 100, 0, '2026-12-07T10:00:00+08:00'),
    order('P2', 'Sell', 100, 0, '2026-12-08T10:00:00+08:00', { realizedPnl: 0 }),
  ]
  const hkdRow = {
    currency: 'HKD', status: 'verified', openingFees: 0, tradedFees: 0, closingFees: 0,
    closed: 1, closedFees: 0, beforeFees: 0, netPnl: 0, feeReversals: 0,
  }
  const build = (usdCash, reverse = false) => paperOf(
    orders,
    reverse ? { USD: usdCash, HKD: 1000 } : { HKD: 1000, USD: usdCash },
    reverse ? { USD: 500, HKD: 1000 } : { HKD: 1000, USD: 500 },
  )
  const baseline = reviewPaperCycleFees(build(500), { now })
  assert.equal(baseline.status, 'verified')
  assert.deepEqual(baseline.byCurrency, [hkdRow])
  assert.deepEqual(reviewPaperCycleFees(build(500, true), { now }), baseline)

  const short = reviewPaperCycleFees(build(499), { now })
  assert.equal(short.status, 'incomplete')
  assert.deepEqual(short.byCurrency, [hkdRow, { currency: 'USD', status: 'incomplete', reason: 'replay' }])
  assert.deepEqual(Object.keys(short.byCurrency[1]), ['currency', 'status', 'reason'])
  assert.match(short.summary, /USD：资料不足（固定原因：持仓、时间、费用或现金无法与流水核对）。不提供已核实的费用或损益数字。/)
  assert.deepEqual(reviewPaperCycleFees(build(500), { now }), baseline)

  const unknown = reviewPaperCycleFees(
    paperOf([], { HKD: 1000, EUR: 1000 }, { HKD: 1000, EUR: 1000 }), { now },
  )
  assert.equal(unknown.status, 'incomplete')
  assert.deepEqual(unknown.byCurrency, [])
  assert.doesNotMatch(JSON.stringify(unknown), /EUR/)

  const activeUnknown = reviewPaperCycleFees(
    paperOf(orders, { HKD: 1000, EUR: 1000 }, { HKD: 1000, EUR: 1000 }), { now },
  )
  assert.equal(activeUnknown.status, 'incomplete')
  assert.equal(activeUnknown.byCurrency.some(row => row.status === 'verified'), false)
  assert.doesNotMatch(JSON.stringify(activeUnknown), /EUR/)
})

s.test('I3 trades only before or after the target week verify as empty while bad evidence still rejects', () => {
  const roundTrip = (id, buyAt, sellAt, amount = 100, fee = 0) => paperOf([
    order(`${id}1`, 'Buy', amount, fee, buyAt),
    order(`${id}2`, 'Sell', amount, fee, sellAt, { realizedPnl: 0 }),
  ], { HKD: 1000 }, { HKD: 1000 })

  const past = reviewPaperCycleFees(roundTrip('P', '2026-12-03T10:00:00+08:00', '2026-12-04T10:00:00+08:00'), { now })
  assert.equal(past.status, 'empty')
  assert.deepEqual(past.byCurrency, [])
  assert.match(past.summary, /完整为空/)
  assert.doesNotMatch(past.summary, /HKD：已核实|零收益/)

  const future = reviewPaperCycleFees(roundTrip('P', '2026-12-14T10:00:00+08:00', '2026-12-15T10:00:00+08:00'), { now })
  assert.equal(future.status, 'empty')
  assert.deepEqual(future.byCurrency, [])
  assert.match(future.summary, /完整为空/)

  const profitableOrders = [
    order('P1', 'Buy', 100, 2, '2026-12-03T10:00:00+08:00'),
    order('P2', 'Sell', 110, 3, '2026-12-04T10:00:00+08:00', { realizedPnl: 5 }),
  ]
  const profit = reviewPaperCycleFees(paperOf(profitableOrders, { HKD: 1005 }, { HKD: 1000 }), { now })
  assert.equal(profit.status, 'empty')
  assert.deepEqual(profit.byCurrency, [])
  assert.match(profit.summary, /完整为空/)
  assert.doesNotMatch(profit.summary, /HKD：已核实|零收益/)

  const wrong = reviewPaperCycleFees(paperOf(profitableOrders, { HKD: 1004 }, { HKD: 1000 }), { now })
  assert.equal(wrong.status, 'incomplete')
  assert.deepEqual(wrong.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'replay' }])
  assert.match(wrong.summary, /资料不足/)
  assert.doesNotMatch(wrong.summary, /HKD：已核实/)

  const midWeek = {
    initialCash: { HKD: 1000 },
    state: {
      version: 3, seq: 2, createdAt: '2026-12-10T00:00:00+08:00',
      orders: [
        order('P1', 'Buy', 100, 2, '2026-12-10T10:00:00+08:00'),
        order('P2', 'Sell', 110, 3, '2026-12-11T10:00:00+08:00', { realizedPnl: 5 }),
      ],
      cash: { HKD: 1005 }, adjustments: [], positions: {}, shorts: {},
    },
  }
  const midResult = reviewPaperCycleFees(midWeek, { now })
  assert.equal(midResult.status, 'incomplete')
  assert.deepEqual(midResult.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'coverage-unknown' }])

  const recovered = { ...structuredClone(paperOf(profitableOrders, { HKD: 1005 }, { HKD: 1000 })), recovered: true }
  const recoveredResult = reviewPaperCycleFees(recovered, { now })
  assert.equal(recoveredResult.status, 'incomplete')
  assert.deepEqual(recoveredResult.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'ledger' }])
  assert.doesNotMatch(JSON.stringify(recoveredResult), /openingFees|tradedFees|netPnl/)
})

s.test('I4 boundary holdings and real zeroes follow position facts, not fee amounts', () => {
  const held = sellAt => paperOf([
    order('P1', 'Buy', 100, 0, '2026-12-03T10:00:00+08:00'),
    order('P2', 'Sell', 100, 0, sellAt, { realizedPnl: 0 }),
  ], { HKD: 1000 }, { HKD: 1000 })

  const before = reviewPaperCycleFees(held('2026-12-13T23:59:59.999+08:00'), { now })
  assert.equal(before.status, 'verified')
  assert.deepEqual(before.byCurrency, [{
    currency: 'HKD', status: 'verified', openingFees: 0, tradedFees: 0, closingFees: 0,
    closed: 1, closedFees: 0, beforeFees: 0, netPnl: 0, feeReversals: 0,
  }])

  for (const sellAt of ['2026-12-14T00:00:00.000+08:00', '2026-12-14T00:00:00.001+08:00']) {
    const result = reviewPaperCycleFees(held(sellAt), { now })
    assert.equal(result.status, 'verified')
    assert.deepEqual(result.byCurrency, [{
      currency: 'HKD', status: 'verified', openingFees: 0, tradedFees: 0, closingFees: 0,
      closed: 0, closedFees: null, beforeFees: null, netPnl: null, feeReversals: null,
    }])
    assert.match(result.summary, /周内无回合结束（结束回合费用、扣费前后损益和由盈转亏数不提供）/)
    assert.match(result.summary, /费用核对 0 \+ 0 = 0 \+ 0/)
  }

  const position = {
    '700.HK': { symbol: '700.HK', currency: 'HKD', book: 'paper', quantity: 1 },
  }
  const holding = paperOf([order('P1', 'Buy', 100, 0, '2026-12-03T10:00:00+08:00')], { HKD: 900 }, { HKD: 1000 })
  holding.state.positions = structuredClone(position)
  const holdResult = reviewPaperCycleFees(holding, { now })
  assert.equal(holdResult.status, 'verified')
  assert.deepEqual(holdResult.byCurrency, [{
    currency: 'HKD', status: 'verified', openingFees: 0, tradedFees: 0, closingFees: 0,
    closed: 0, closedFees: null, beforeFees: null, netPnl: null, feeReversals: null,
  }])
  assert.match(holdResult.summary, /周内无回合结束（结束回合费用、扣费前后损益和由盈转亏数不提供）/)

  const openBoundary = paperOf([order('P1', 'Buy', 100, 0, '2026-12-14T00:00:00+08:00')], { HKD: 900 }, { HKD: 1000 })
  openBoundary.state.positions = structuredClone(position)
  const openResult = reviewPaperCycleFees(openBoundary, { now })
  assert.equal(openResult.status, 'empty')
  assert.deepEqual(openResult.byCurrency, [])
  assert.match(openResult.summary, /完整为空/)
  assert.doesNotMatch(openResult.summary, /HKD：已核实|零收益/)

  const flat = reviewPaperCycleFees(paperOf([
    order('P1', 'Buy', 100, 0, '2026-12-08T10:00:00+08:00'),
    order('P2', 'Sell', 100, 0, '2026-12-09T10:00:00+08:00', { realizedPnl: 0 }),
  ], { HKD: 1000 }, { HKD: 1000 }), { now })
  assert.equal(flat.status, 'verified')
  assert.deepEqual(flat.byCurrency, [{
    currency: 'HKD', status: 'verified', openingFees: 0, tradedFees: 0, closingFees: 0,
    closed: 1, closedFees: 0, beforeFees: 0, netPnl: 0, feeReversals: 0,
  }])
})

s.test('I4 contradictory fill evidence is reported instead of downgraded to empty', () => {
  const fixture = s.json('i4-evidence.json', paperOf([
    order('P1', 'Buy', 100, 0, '2026-12-08T10:00:00+08:00'),
    order('P2', 'Sell', 100, 0, '2026-12-09T10:00:00+08:00', { realizedPnl: 0 }),
  ], { HKD: 1000 }, { HKD: 1000 }))
  const result = withFault(fixture, activityHideFault)
  assert.equal(result.status, 'different')
  assert.deepEqual(result.byCurrency, [{
    currency: 'HKD', status: 'different', reason: 'evaluation-mismatch',
  }])
  assert.match(result.summary, /存在差异/)
  assert.doesNotMatch(JSON.stringify(result), /openingFees|tradedFees|netPnl/)
})

s.test('I6 frozen snapshots, repeated review, unread file getters and recovery', () => {
  const paper = paperOf([
    order('P1', 'Buy', 100, 2, '2026-12-07T10:00:00+08:00'),
    order('P2', 'Sell', 110, 3, '2026-12-08T10:00:00+08:00', { realizedPnl: 5 }),
  ], { HKD: 1005 }, { HKD: 1000 })
  const snapshot = JSON.stringify(paper)
  deepFreeze(paper)

  const first = reviewPaperCycleFees(paper, { now })
  const second = reviewPaperCycleFees(paper, { now })
  assert.equal(first.status, 'verified')
  assert.deepEqual(first.byCurrency, [{
    currency: 'HKD', status: 'verified', openingFees: 0, tradedFees: 5, closingFees: 0,
    closed: 1, closedFees: 5, beforeFees: 10, netPnl: 5, feeReversals: 0,
  }])
  assert.deepEqual(second, first)
  assert.equal(JSON.stringify(paper), snapshot)

  const broken = paperOf([
    order('P1', 'Buy', 100, 2, '2026-12-07T10:00:00+08:00'),
    order('P2', 'Sell', 110, 3, '2026-12-08T10:00:00+08:00', { realizedPnl: 5 }),
  ], { HKD: 1009 }, { HKD: 1000 })
  assert.deepEqual(reviewPaperCycleFees(broken, { now }).byCurrency, [{
    currency: 'HKD', status: 'incomplete', reason: 'replay',
  }])
  const recovered = reviewPaperCycleFees(paper, { now })
  assert.equal(recovered.status, 'verified')
  assert.deepEqual(recovered, first)

  const withFileGetter = paperOf([
    order('P1', 'Buy', 100, 2, '2026-12-07T10:00:00+08:00'),
    order('P2', 'Sell', 110, 3, '2026-12-08T10:00:00+08:00', { realizedPnl: 5 }),
  ], { HKD: 1005 }, { HKD: 1000 })
  Object.defineProperty(withFileGetter, 'file', {
    get() { throw new Error('file must not be read') },
  })
  deepFreeze(withFileGetter)
  const rejected = reviewPaperCycleFees(withFileGetter, { now })
  assert.equal(rejected.status, 'incomplete')
  assert.deepEqual(rejected.byCurrency, [{
    currency: 'HKD', status: 'incomplete', reason: 'snapshot-file',
  }])
})

s.test('G0 zero-fill orders are omitted only after replay checks and missing seed names known currencies', () => {
  const zeroFill = (id, status, when, extra = {}) => order(id, 'Buy', 100, 0, when, {
    status, filledQuantity: 0, filledAt: null, filledNotional: 0, fees: { total: 0 }, ...extra,
  })
  const healthy = paperOf([], { HKD: 1000 }, { HKD: 1000 })
  for (const status of ['New', 'Rejected', 'Cancelled', 'Expired']) {
    const paper = paperOf([zeroFill('P1', status, '2026-12-08T10:00:00+08:00')], { HKD: 1000 }, { HKD: 1000 })
    const result = reviewPaperCycleFees(paper, { now })
    assert.equal(result.status, 'empty')
    assert.deepEqual(result.byCurrency, [])
    assert.match(result.summary, /完整为空/)
  }

  const other = paperOf([
    zeroFill('P1', 'Cancelled', '2026-12-08T10:00:00+08:00'),
    order('P2', 'Buy', 100, 0, '2026-12-07T10:00:00+08:00', { symbol: 'AAPL.US', currency: 'USD' }),
    order('P3', 'Sell', 100, 0, '2026-12-08T10:00:00+08:00', { symbol: 'AAPL.US', currency: 'USD', realizedPnl: 0 }),
  ], { HKD: 1000, USD: 1000 }, { HKD: 1000, USD: 1000 })
  const otherResult = reviewPaperCycleFees(other, { now })
  assert.equal(otherResult.status, 'verified')
  assert.deepEqual(otherResult.byCurrency, [{
    currency: 'USD', status: 'verified', openingFees: 0, tradedFees: 0, closingFees: 0,
    closed: 1, closedFees: 0, beforeFees: 0, netPnl: 0, feeReversals: 0,
  }])

  const missingAll = paperOf([], { HKD: 1000 })
  delete missingAll.initialCash
  const missingAllResult = reviewPaperCycleFees(missingAll, { now })
  assert.equal(missingAllResult.status, 'incomplete')
  assert.deepEqual(missingAllResult.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'initial-cash' }])

  const missingKey = paperOf([], { HKD: 1000 }, {})
  const missingKeyResult = reviewPaperCycleFees(missingKey, { now })
  assert.equal(missingKeyResult.status, 'incomplete')
  assert.deepEqual(missingKeyResult.byCurrency, [{ currency: 'HKD', status: 'incomplete', reason: 'initial-cash' }])

  const short = paperOf([zeroFill('P1', 'New', '2026-12-08T10:00:00+08:00')], { HKD: 999 }, { HKD: 1000 })
  assert.deepEqual(reviewPaperCycleFees(short, { now }).byCurrency, [{
    currency: 'HKD', status: 'incomplete', reason: 'replay',
  }])
  const mixed = paperOf([zeroFill('P1', 'New', '2026-12-08T10:00:00+08:00', { book: 'shadow' })], { HKD: 1000 }, { HKD: 1000 })
  assert.deepEqual(reviewPaperCycleFees(mixed, { now }).byCurrency, [{
    currency: 'HKD', status: 'incomplete', reason: 'mixed',
  }])
  const recovered = reviewPaperCycleFees(healthy, { now })
  assert.equal(recovered.status, 'empty')
  assert.deepEqual(recovered.byCurrency, [])
})

await s.run()

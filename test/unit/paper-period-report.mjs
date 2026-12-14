import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { managedPaperShape, PaperLedger } from '../../lib/paper.js'
import { paperPeriodReport } from '../../lib/paper-period-report.js'

const s = suite('paper-period-report')
const today = '2026-12-12T16:00:00.000Z' // Sunday midnight in Shanghai
const monday = '2026-12-06T16:00:00.000Z'
const now = Date.parse('2026-12-13T02:00:00.000Z')

// In-memory ledger only: bypass the constructor (it writes on first load).
function ledger(...orders) {
  const state = {
    version: 3, createdAt: '2026-01-01T00:00:00.000Z', seq: orders.length,
    cash: { HKD: 1_000_000 }, positions: {}, shorts: {}, realized: { short: 9901 },
    adjustments: [{ kind: 'dividend', at: today, records: [{ currency: 'HKD', net: 9900 }] }],
    orders: orders.map((order, i) => ({
      id: `P${i + 1}`, symbol: '700.HK', mode: 'paper', book: 'paper', pipeline: 'a', currency: 'HKD',
      side: 'Buy', status: 'Filled', filledAt: today, createdAt: today, filledQuantity: 10,
      notional: 100, fees: { total: 5, commission: 1 }, commission: 1, realizedPnl: 0, ...order,
    })),
  }
  assert.equal(managedPaperShape(state), true)
  return Object.assign(Object.create(PaperLedger.prototype), { state })
}

s.test('Shanghai midnight, Monday inclusive, as-of inclusive; no rolling seven days', () => {
  const at = ms => ({ createdAt: new Date(ms).toISOString(), filledAt: new Date(ms).toISOString() })
  const paper = ledger(at(Date.parse(monday) - 1), at(monday), at(Date.parse(today) - 1), at(today), at(now), at(now + 1))
  const report = paperPeriodReport(paper, { now })
  assert.equal(report.timeZone, 'Asia/Shanghai')
  assert.equal(report.day.start, '2026-12-13')
  assert.equal(report.week.start, '2026-12-07')
  assert.equal(report.week.end, report.day.start)
  assert.equal(report.day.byCurrency[0].fills, 2)
  assert.equal(report.week.byCurrency[0].fills, 4)
  const next = paperPeriodReport(ledger(), { now: new Date('2027-01-01T00:00:00+08:00') })
  assert.equal(next.week.start, '2026-12-28')
})

s.test('keep currencies separate; use full fees, never re-deduct from realized; attribute cross-pipeline exits', () => {
  const paper = ledger({},
    { side: 'Sell', pipeline: 'b', realizedPnl: 20, realizedByPipeline: { a: 20 }, notional: 130 },
    { symbol: 'X.US', currency: 'USD', effect: 'CloseShort', realizedPnl: -2, realizedByPipeline: { c: -2 } },
    { symbol: 'X.SZ', currency: 'CNH', pipeline: null },
    { book: 'shadow', realizedPnl: 300 }, { status: 'New', filledQuantity: 0 },
    { status: 'Rejected', filledQuantity: undefined }, { status: 'Cancelled', filledQuantity: 0 })
  const before = structuredClone(paper.state)
  const { day } = paperPeriodReport(paper, { now })
  assert.deepEqual(day.warnings, [])
  assert.deepEqual(day.byCurrency[0], { currency: 'HKD', fills: 2, buys: 1, sells: 1, turnover: 230, fees: 10, realized: 20 })
  assert.deepEqual(day.byCurrency.map(row => row.currency), ['HKD', 'USD', 'CNH'])
  assert.deepEqual(day.byPipeline.map(row => [row.currency, row.pipeline, row.fills, row.realized]), [
    ['HKD', 'a', 1, 20], ['HKD', 'b', 1, 0], ['USD', 'a', 1, 0], ['USD', 'c', 0, -2], ['CNH', null, 1, 0],
  ])
  assert.deepEqual(paper.state, before)
  assert.deepEqual(paperPeriodReport(paper, { now: new Date(now) }).day, day)
})

s.test('partial then cancelled, expired, still open or completed: count cumulative execution once, not reservation', () => {
  const rows = ['New', 'Cancelled', 'Expired', 'Filled'].map(status => ({
    status, partialAt: today, filledAt: status === 'Filled' ? new Date(now).toISOString() : undefined,
    notional: 3000, filledNotional: 50, feesTotal: 8, fees: { total: 2 }, effect: 'Buy', realizedPnl: undefined,
  }))
  const { day } = paperPeriodReport(ledger(...rows), { now })
  assert.deepEqual(day.byCurrency[0], { currency: 'HKD', buys: 4, sells: 0, fills: 4, turnover: 200, fees: 32, realized: 0 })
  assert.deepEqual(day.warnings, [])
})

s.test('cross-midnight slices omitted from day but known in week; single fills use filledAt not placement', () => {
  const { day, week } = paperPeriodReport(ledger(
    { createdAt: monday, partialAt: monday, filledNotional: 60, feesTotal: 4 }, { createdAt: monday },
  ), { now })
  assert.equal(day.byCurrency[0].turnover, 100)
  assert.match(day.warnings.join(''), /跨期/)
  assert.equal(week.byCurrency[0].turnover, 160)
  assert.deepEqual(week.warnings, [])
})

s.test('unknown fees, turnover or P&L poison only affected totals; missing times/books/currencies are not guessed', () => {
  const { day } = paperPeriodReport(ledger({},
    { side: 'Sell', realizedPnl: null, partialAt: today, feesTotal: undefined, filledNotional: null },
    { filledAt: null }, { filledAt: '2026-12-13T01:00' }, { currency: null }, { book: undefined }, { mode: 'live' },
    { symbol: 'X.US', currency: 'USD', pipeline: '__proto__' },
  ), { now })
  assert.deepEqual(day.byCurrency[0], { currency: 'HKD', fills: 2, buys: 1, sells: 1, fees: null, realized: null, turnover: null })
  assert.equal(day.byCurrency[1].fees, 5)
  assert.equal(day.byPipeline[1].pipeline, '__proto__')
  assert.ok(day.warnings.length >= 3)
})

s.test('inconsistent pipeline split never fabricates line-level profits', () => {
  const { day } = paperPeriodReport(ledger({ side: 'Sell', realizedPnl: 10, realizedByPipeline: { a: 20 } }), { now })
  assert.equal(day.byCurrency[0].realized, 10)
  assert.deepEqual(day.byPipeline.map(row => [row.pipeline, row.realized]), [['a', 0], [null, 10]])
  assert.match(day.warnings.join(''), /未归属/)
})

s.test('missing, invalid or recovered ledger differs from empty and recently reset ledger; invalid clock rejected', () => {
  for (const paper of [null, {}, { ...ledger({}), loadProblem: 'PAPER_LEDGER_INVALID' }, { ...ledger({}), recovered: 'private' }]) {
    const report = paperPeriodReport(paper, { now })
    assert.equal(report.available, false)
    assert.deepEqual(report.week.byCurrency, [])
    assert.ok(!JSON.stringify(report).includes('private'))
  }
  const empty = ledger()
  empty.state.createdAt = today
  const report = paperPeriodReport(empty, { now })
  assert.equal(report.available, true)
  assert.deepEqual(report.day.byCurrency, [])
  assert.match(report.week.warnings.join(''), /起始/)
  assert.throws(() => paperPeriodReport(empty), RangeError)
  assert.throws(() => paperPeriodReport(empty, { now: new Date(NaN) }), RangeError)
})

s.test('exclude all conflicting versions of the same order, not whichever happened to come last', () => {
  const { week } = paperPeriodReport(ledger(
    { id: 'P000100', realizedPnl: 15 }, { id: 'P000100', realizedPnl: 35 }, { id: '' }, {},
  ), { now })
  assert.equal(week.byCurrency[0].fills, 1)
  assert.equal(week.byCurrency[0].realized, 0)
  assert.match(week.warnings.join(''), /重复/)
})

s.test('details match qualifying orders only, newest first with an explicit limit and no private fields', () => {
  const orders = Array.from({ length: 52 }, (_, i) => ({
    filledAt: new Date(now - i * 1000).toISOString(), note: 'private', confirmCode: 'private',
    fees: { total: 3 }, realizedPnl: -i,
  }))
  const { day } = paperPeriodReport(ledger(...orders, { book: 'shadow' }, { createdAt:monday, partialAt:today }), { now })
  assert.equal(day.byCurrency[0].fills, 52)
  assert.equal(day.omitted, 2)
  assert.equal(day.details.length, 50)
  assert.deepEqual(day.details.map(x => x.id), orders.slice(0, 50).map((_, i) => `P${i+1}`))
  assert.equal(day.details[1].realized, -1)
  assert.equal(day.details[1].fees, 3)
  assert.doesNotMatch(JSON.stringify(day), /private/)
})

s.test('previous day and week use Shanghai midnight, including across years, not the most recent trading session',()=>{
  const monday=Date.parse('2027-01-04T00:00:00+08:00'), sunday=monday-86400000, prior=monday-7*86400000
  const at=ms=>({createdAt:new Date(ms).toISOString(),filledAt:new Date(ms).toISOString()})
  const paper=ledger(...[prior-1,prior,sunday-1,sunday,monday-1,monday].map(at))
  const previous=paperPeriodReport(paper,{now:monday,period:'previous'})
  assert.equal(previous.period,'previous')
  const {previousDay:d,previousWeek:w}=previous
  assert.deepEqual([d.start,d.end,w.start,w.end],['2027-01-03','2027-01-03','2026-12-28','2027-01-03'])
  assert.deepEqual(d.details.map(x=>x.id),['P5','P4'])
  assert.deepEqual(w.details.map(x=>x.id),['P5','P4','P3','P2'])
  assert.deepEqual([...d.warnings,...w.warnings],[])
  assert.equal(previous.day,undefined)
  assert.equal(paperPeriodReport(paper,{now:monday}).previousWeek,undefined)
  assert.throws(()=>paperPeriodReport(paper,{now:monday,period:'rolling'}),/period/)
})
s.test('a legacy order possibly crossing the end is withheld, not charged in full or silently ignored',()=>{
  const paper=ledger({createdAt:monday,partialAt:monday,filledAt:today,feesTotal:8,filledNotional:50},
    {createdAt:today,partialAt:today,filledAt:today,feesTotal:8,filledNotional:50})
  const report=paperPeriodReport(paper,{now,period:'previous'})
  assert.match(report.previousDay?.warnings.join('') ?? '',/跨期/)
  assert.deepEqual(report.previousDay.details,[])
  assert.deepEqual(report.previousWeek.warnings,[])
  const recovered=paperPeriodReport({...paper,recovered:true},{now,period:'previous'})
  assert.equal(recovered.available,false)
  assert.deepEqual(recovered.previousDay.details,[])
})
s.test('an unknown state, invalid execution or duplicate unfilled row is not silent, even without a positive fill',()=>{
  for(const bad of [{status:'private',filledQuantity:0},{status:'Cancelled',filledQuantity:-1},
    {status:'New',filledQuantity:'0'},{status:'Filled',filledQuantity:0},{status:'Expired',filledQuantity:null},
    {status:'Expired',filledQuantity:0,filledNotional:10}]) {
    const paper=ledger({},bad), before=structuredClone(paper.state)
    for(const part of [paperPeriodReport(paper,{now}).day,paperPeriodReport(paper,{now}).week]) {
      assert.deepEqual(part.details.map(x=>x.id),['P1'])
      assert.match(part.warnings.join(''),/状态或成交量/)
      assert.doesNotMatch(JSON.stringify(part),/private/)
    }
    assert.deepEqual(paper.state,before)
    assert.deepEqual(paperPeriodReport(paper,{now,period:'previous'}).previousDay.warnings,[])
  }
  const rest={status:'New',id:'P3',filledQuantity:0}
  assert.match(paperPeriodReport(ledger(rest,rest),{now}).day.warnings.join(''),/重复/)
  assert.deepEqual(paperPeriodReport(ledger(rest,{...rest,book:'shadow'}),{now}).day.warnings,[])
})
await s.run()

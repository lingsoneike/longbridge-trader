import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import { PaperLedger } from '../../lib/paper.js'
import { paperPeriodReport } from '../../lib/paper-period-report.js'

const s = suite('paper-fill-days')
const dir = mkdtempSync(join(tmpdir(),'lb-fill-days-'))
let seq = 0
const midnight = Date.parse('2026-12-14T16:00:00Z') // Tue 00:00 Shanghai, Mon 11:00 New York
const friday = Date.parse('2026-12-11T20:55:00Z')
const monday = Date.parse('2026-12-14T14:35:00Z')
const symbol = 'ABC.US'
const reload = file => new PaperLedger(file, {}, { strict:true, expectExisting:true })
function fixture({ at=midnight-120000, side='Buy', short=false, book='paper', ttl=8*3600000 }={}) {
  const file = join(dir, `paper-${++seq}.json`)
  const paper = new PaperLedger(file, {}, { strict:true })
  paper.state.createdAt='2026-01-01T00:00:00Z'
  if (side === 'Sell' || short) {
    const pos = {symbol, quantity:10, currency:'USD', book, pool:'unassigned', pipeline:'owner'}
    if (short) paper.state.shorts[symbol]={ ...pos, avgPrice:115, feesPaid:3, margin:500 }
    else paper.state.positions[symbol]={ ...pos, avgCost:95, realizedPnl:0 }
  }
  const placed = paper.place({ symbol, side, quantity:10, price:100, orderType:'LO', now:at-1000,
    pipeline:'submitter', book, orderTtlMs:ttl, reason:'private', ticketId:'secret' })
  assert.equal(placed.order.status,'New')
  return paper
}
function fill(paper, now, volume, lastDone=99) {
  const touched = paper.sweep({ [symbol]:{ lastDone, volume, timestamp:now } },{now,slippageBps:0,participationRate:1})
  assert.equal(touched.length,1)
  return structuredClone(touched[0])
}
const near = (a,b) => assert.ok(Math.abs(a-b)<1e-8, `${a} != ${b}`)
s.test('real US session: three fills, midnight, restart, one order in the week; reading the report is passive',()=>{
  const paper=fixture()
  const first=fill(paper,midnight-120000,3)
  assert.equal(first.filledQuantity,3)
  const resumed=reload(paper.file)
  fill(resumed,midnight,7,98)
  const final=fill(resumed,midnight+1000,10,97)
  assert.equal(final.status,'Filled')
  assert.equal(final.fillDays.rows.length,2)
  const before=readFileSync(paper.file)
  const report=paperPeriodReport(reload(paper.file),{ now:midnight+1000 })
  const {day,week}=report
  assert.equal(day.details[0]?.quantity,7,'only the seven shares filled since midnight belong in the daily report')
  assert.equal(day.details[0].last,midnight+1000)
  assert.equal(day.byCurrency[0].turnover,4*98+3*97)
  near(day.byCurrency[0].fees,final.feesTotal-first.feesTotal)
  assert.equal(day.byCurrency[0].realized,0)
  assert.equal(week.details[0].quantity,10)
  assert.equal(week.byCurrency[0].turnover,final.filledNotional)
  near(week.byCurrency[0].fees,final.feesTotal)
  assert.deepEqual([day.byCurrency[0].fills,week.byCurrency[0].fills],[1,1])
  assert.deepEqual([...day.warnings,...week.warnings],[])
  assert.doesNotMatch(JSON.stringify(report),/private|secret|fillDays/)
  assert.deepEqual(readFileSync(paper.file),before)
})
s.test('Friday to Monday: sell fees follow submitting plan, only Monday realized profit follows position owner',()=>{
  const paper=fixture({side:'Sell',at:friday,ttl:4*86400000})
  const first=fill(paper,friday,4,101)
  const final=fill(reload(paper.file),monday,6,102)
  assert.equal(final.status,'Filled')
  const { day,week }=paperPeriodReport(reload(paper.file),{now:monday})
  for(const part of [day,week]) {
    assert.equal(part.details[0]?.quantity,6)
    assert.equal(part.byCurrency[0].turnover,612)
    near(part.byCurrency[0].realized,final.realizedPnl-first.realizedPnl)
    assert.deepEqual(part.byPipeline.map(r=>[r.pipeline,r.fills]),[['submitter',1],['owner',0]])
    near(part.byPipeline[0].fees,final.feesTotal-first.feesTotal)
    near(part.byPipeline[1].realized,part.byCurrency[0].realized)
    assert.deepEqual(part.warnings,[])
  }
})
s.test('partial open, cancellation and expiry retain only executions, not reservations or expiry time',()=>{
  for (const end of ['New','Cancelled','Expired']) {
    const paper=fixture({ttl:180000})
    const first=fill(paper,midnight-120000,3)
    const last=fill(paper,midnight,5,98)
    if (end==='Cancelled') assert.equal(paper.cancel(last.id).ok,true)
    if (end==='Expired') paper.sweep({}, {now:midnight+60000})
    const saved=reload(paper.file)
    assert.equal(saved.state.orders[0].status,end)
    const {day,week}=paperPeriodReport(saved,{now:midnight+60000})
    assert.deepEqual([day.details[0].quantity,week.details[0].quantity],[2,5])
    assert.equal(day.details[0].partial,true)
    assert.equal(day.details[0].last,midnight)
    assert.equal(day.byCurrency[0].turnover,196)
    near(day.byCurrency[0].fees,last.feesTotal-first.feesTotal)
    assert.deepEqual([...day.warnings,...week.warnings],[])
  }
})
s.test('short covers keep original submitting plan even when sweep assigns the order to the owner',()=>{
  const paper=fixture({short:true})
  const first=fill(paper,midnight-120000,3)
  const final=fill(reload(paper.file),midnight,10,98)
  assert.equal(final.pipeline,'owner')
  const {day,week}=paperPeriodReport(reload(paper.file),{now:midnight})
  assert.deepEqual(day.byPipeline.map(x=>[x.pipeline,x.fills]),[['submitter',1],['owner',0]])
  near(day.byPipeline[0].fees,final.feesTotal-first.feesTotal)
  near(day.byPipeline[1].realized,7*(115-98)-day.byPipeline[0].fees-2.1)
  near(week.byPipeline[1].realized,final.realizedPnl)
  assert.deepEqual([...day.warnings,...week.warnings],[])
})
s.test('split adjusts counts in the same units as resting orders but does not rescale historical money',()=>{
  const paper=fixture()
  const first=fill(paper,midnight-120000,3)
  assert.equal(paper.applySplit(symbol,{ratio:2,now:new Date(midnight-1000)}).ok,true)
  const resumed=reload(paper.file)
  const final=fill(resumed,midnight,30,49)
  const {day,week}=paperPeriodReport(reload(paper.file),{now:midnight})
  assert.deepEqual([day.details[0]?.quantity,week.details[0]?.quantity],[14,20])
  assert.equal(week.byCurrency[0].turnover,first.filledNotional+14*49)
  near(week.byCurrency[0].fees,final.feesTotal)
  assert.deepEqual([...day.warnings,...week.warnings],[])
})
s.test('missing legacy history stays unknown across days; a shadow ledger produces no rows',()=>{
  for(const book of ['paper','shadow']) {
    const paper=fixture({book})
    fill(paper,midnight-120000,3)
    if(book==='paper') delete paper.state.orders[0].fillDays
    const final=fill(paper,midnight,10,98)
    assert.equal(Object.hasOwn(final,'fillDays'),false)
    const {day,week}=paperPeriodReport(reload(paper.file),{now:midnight})
    assert.equal(day.details.length,0)
    if(book==='paper') {
      assert.match(day.warnings.join(''),/缺少逐笔时间/)
      assert.equal(week.details[0].quantity,10)
    } else assert.deepEqual([...day.warnings,...week.warnings,...week.details],[])
  }
})
s.test('bad supplemental timestamps cannot be papered over by later fills, or prevent matching',()=>{
  const paper=fixture()
  fill(paper,midnight-120000,3)
  paper.state.orders[0].partialAt='invalid'
  const final=fill(paper,midnight,10,98)
  assert.equal(final.status,'Filled')
  assert.equal(final.filledQuantity,10)
  const {day,week}=paperPeriodReport(reload(paper.file),{now:midnight})
  for(const part of [day,week]) {
    assert.equal(part.details.length,0)
    assert.match(part.warnings.join(''),/无法核对/)
  }
})
s.test('inconsistent prior-day amounts, attribution, quantity or times exclude the whole order with a warning',()=>{
  const paper=fixture({side:'Sell'})
  fill(paper,midnight-120000,3,101)
  fill(paper,midnight,10,102)
  for (const corrupt of [o=>o.fillDays.rows[0].fees++,o=>o.fillDays.rows[0].quantity++,o=>o.fillDays.rows[0].notional++,
    o=>o.fillDays.rows[0].realized++,o=>o.fillDays.rows[0].owner='wrong',o=>o.fillDays.submitter='wrong',
    o=>o.fillDays.rows[0].last=midnight,o=>o.partialAt='invalid',o=>o.fillDays=null,o=>o.fillDays.rows=[null],
    o=>o.fillDays.rows.reverse(),o=>o.fillDays.rows[1].last+=1]) {
    const state=structuredClone(paper.state)
    corrupt(state.orders[0])
    const {day,week}=paperPeriodReport({state},{now:midnight})
    for (const part of [day,week]) {
      assert.deepEqual([...part.byCurrency,...part.byPipeline,...part.details],[])
      assert.match(part.warnings.join(''),/无法核对/)
    }
  }
})
s.test('a completed order shows just the earlier fills and their last time in the previous period',()=>{
  const paper=fixture({side:'Sell',at:friday,ttl:4*86400000})
  const first=fill(paper,friday,4,101)
  fill(reload(paper.file),monday,6,102)
  const saved=reload(paper.file)
  const prior=paperPeriodReport(saved,{now:monday,period:'previous'})
  assert.equal(prior.previousWeek?.details[0]?.quantity,4)
  const {previousWeek:w,previousDay:d}=prior
  assert.deepEqual([w.details[0].last,w.details[0].partial],[friday,true])
  near(w.byCurrency[0].fees,first.feesTotal)
  near(w.byPipeline[1].realized,first.realizedPnl)
  assert.equal(w.byPipeline[0].turnover,404)
  assert.deepEqual([...d.details,...d.warnings,...w.warnings],[],'Sunday had no execution, not a damaged ledger')
  saved.state.orders[0].fillDays.rows[1].fees++
  const again=paperPeriodReport(saved,{now:monday,period:'previous'})
  assert.match(again.previousWeek.warnings.join(''),/无法核对/)
  assert.deepEqual(again.previousWeek.details,[])
})
try { await s.run() } finally {
  assert.ok(dir.startsWith(join(tmpdir(),'lb-fill-days-')) && /[A-Za-z0-9]{6}$/.test(dir))
  rmSync(dir,{recursive:true,force:true})
}

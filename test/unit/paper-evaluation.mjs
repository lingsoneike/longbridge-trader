import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import { PaperLedger } from '../../lib/paper.js'
import { paperEvaluation, describePaperEvaluation } from '../../lib/paper-evaluation.js'
import { createObserveTool } from '../../lib/tools/observe.js'

const s = suite('paper-evaluation')
const now = Date.parse('2026-12-13T16:01:00Z')
const time = seconds => new Date(now - 64000 + seconds * 1000).toISOString()
function order(index, side, amount, extra = {}) {
  return { id:`P${index}`, symbol:'700.HK', currency:'HKD', mode:'paper', book:'paper', status:'Filled',
    createdAt:time(index), filledAt:time(index), side, quantity:1, filledQuantity:1, avgFillPrice:amount,
    fees:{total:1}, notional:amount, note:'SECRET', ticketId:'SECRET', ...extra }
}
function ledger(orders = [order(1,'Buy',100),order(2,'Sell',112),order(3,'Buy',100),order(4,'Sell',101)], balance = 1009) {
  return { initialCash:{HKD:1000,USD:500}, state:{ version:3, seq:orders.length, createdAt:time(0), orders,
    cash:{HKD:balance,USD:500}, adjustments:[], positions:{}, shorts:{} } }
}
const evaluate = p => paperEvaluation(p,{now})
const first = p => evaluate(p).byCurrency[0]
s.test('flat points only, correct fee erosion and Shanghai midnight; no secrets or writes', () => {
  const paper = ledger(), before = structuredClone(paper)
  const data = evaluate(paper), r = data.byCurrency[0]
  assert.equal(r.currentReturn,9/1000)
  assert.equal(r.fees,4)
  assert.equal(r.completedCycles,2)
  assert.equal(r.lossCycles,1)
  assert.equal(r.sameDayCycles,1)
  assert.equal(r.positiveToLossAfterFees,1)
  assert.equal(r.observedFlatDrawdown,1/1010)
  assert.equal(r.markToMarketDrawdown,null)
  assert.equal(r.grossTurnoverToSeed,413/1000)
  assert.equal(r.review.beforeFees,13)
  assert.equal(r.review.fees,4)
  assert.equal(r.review.netPnl,9)
  assert.equal(r.unfinishedCycleFees,0)
  assert.match(describePaperEvaluation(data),/扣费前 13.00，费用 4.00，扣费后 9.00/)
  assert.doesNotMatch(JSON.stringify(data),/SECRET/)
  assert.match(describePaperEvaluation(data),/不能代替持仓期间最大回撤/)
  assert.deepEqual(paper,before)
})
s.test('short proceeds never count as profit, currencies never pooled', () => {
  const p = ledger()
  const us = { symbol:'TEST.US',currency:'USD' }
  p.state.orders.push(order(5,'Sell',100,{...us,effect:'OpenShort'}),order(6,'Buy',120,{...us,effect:'CloseShort'}))
  p.state.cash.USD = 478
  const [hk, usd] = evaluate(p).byCurrency
  assert.equal(hk.currentReturn,0.009)
  assert.equal(usd.currentReturn,-22/500)
  assert.equal(usd.observedFlatDrawdown,22/500)
  assert.equal(usd.review.beforeFees,-20)
  assert.equal(usd.review.netPnl,-22)
  assert.equal(usd.intraday.trips,1)
  p.state.orders[4].book='shadow'
  assert.equal(evaluate(p).byCurrency[1].code,'MIXED')
  assert.equal(first(p).currentReturn,0.009)
})
s.test('open position suspends current return, prior flat point keeps its own timestamp', () => {
  const p = ledger()
  p.state.orders.push(order(5,'Buy',90))
  p.state.cash.HKD-=91
  p.state.positions['700.HK']={symbol:'700.HK',currency:'HKD',quantity:1,book:'paper',lastPrice:9999999}
  assert.equal(first(p).currentReturn,null)
  assert.equal(first(p).lastFlatAt,time(4))
  assert.equal(first(p).vsCashAtLastFlat,.009)
  assert.equal(first(p).completedCycles,2)
  assert.equal(first(p).fees,5)
  assert.equal(first(p).review.fees,4)
  assert.equal(first(p).unfinishedCycleFees,1)
  assert.equal(first(p).review.netPnl,9)
  assert.match(describePaperEvaluation(evaluate(p)),/未结束回合另有费用 1.00/)
  p.state.positions['700.HK'].quantity++
  assert.equal(first(p).code,'REPLAY')
})
s.test('one open buy is neither a drawdown nor a loss; no activity is not a zero return', () => {
  const p = ledger([order(1,'Buy',100)],899)
  p.state.positions['700.HK']={symbol:'700.HK',currency:'HKD',quantity:1,book:'paper'}
  assert.equal(first(p).observedFlatDrawdown,null)
  assert.equal(first(p).vsCashAtLastFlat,null)
  assert.equal(first(p).lossCycles,0)
  assert.equal(first(p).review.netPnl,null)
  assert.equal(first(p).review.fees,null)
  assert.equal(first(p).review.beforeFees,null)
  assert.equal(first(p).review.weeksWithCloses,0)
  assert.equal(first(p).unfinishedCycleFees,1)
  assert.equal(evaluate(ledger([],1000)).code,'EMPTY')
})
s.test('tied executions form a single checkpoint; sorts a copy; nonfills stay separate', () => {
  const p = ledger()
  for (const r of p.state.orders) r.filledAt = time(6)
  p.state.orders.push({id:'P5',currency:'HKD',book:'paper',mode:'paper',status:'Rejected'})
  const r=first(p)
  assert.equal(r.completedCycles,1)
  assert.equal(r.intraday.trips,1)
  assert.equal(r.intraday.repeats,0)
  assert.equal(r.currentReturn,.009)
  assert.equal(r.rejected,1)
  const q=ledger()
  q.state.orders.reverse()
  assert.equal(first(q).completedCycles,2)
  assert.equal(q.state.orders[0].id,'P4')
})
s.test('Shanghai Monday boundary assigns a carried cycle once; empty and pre-ledger weeks stay unknown',()=>{
  const p = ledger(), summary = first(p).review
  assert.equal(summary.weeks.length,8)
  assert.equal(summary.weeksWithCloses,2)
  assert.equal(summary.prior,0)
  assert.deepEqual(summary.weeks.slice(-2),[
    {monday:'2026-12-07',current:false,ledgerStart:'within',closed:1,carried:0,beforeFees:12,fees:2,netPnl:10},
    {monday:'2026-12-14',current:true,ledgerStart:'by-start',closed:1,carried:1,beforeFees:1,fees:2,netPnl:-1},
  ])
  assert.ok(summary.weeks.slice(0,-2).every(w=>w.ledgerStart==='later' && w.closed===0 && w.netPnl===null && w.beforeFees===null && w.fees===null))
  const later = n => paperEvaluation(p,{now:now+n*7*86400000}).byCurrency[0].review
  assert.equal(later(7).prior,1)
  assert.equal(later(7).weeks[0].carried,1)
  const old = later(8)
  assert.equal(old.prior,2)
  assert.equal(old.weeksWithCloses,0)
  assert.equal(old.netPnl,9)
  assert.ok(old.weeks.every(w=>w.ledgerStart==='by-start' && !w.closed && w.netPnl===null))
})
s.test('same-symbol repeats are visible even while the currency stays invested; distinguish symbols and midnight',()=>{
  const other = {symbol:'9988.HK'}
  const p=ledger([order(1,'Buy',50,other),order(4,'Buy',100),order(5,'Sell',105),order(6,'Buy',90),order(7,'Sell',91),
    order(8,'Buy',102),order(9,'Sell',104)],951)
  p.state.positions[other.symbol]={...other,currency:'HKD',quantity:1,book:'paper'}
  const r=first(p)
  assert.equal(r.completedCycles,0)
  assert.equal(r.unfinishedCycleFees,7)
  assert.equal(r.review.netPnl,null)
  assert.deepEqual(r.intraday,{trips:3,repeats:2,repeatedSymbolDays:1,maxPerSymbolDay:3})
  assert.match(describePaperEvaluation(evaluate(p)),/第二次及以后 2 次/)
  assert.doesNotMatch(JSON.stringify(r),/700\.HK|9988\.HK/)
  for(const row of p.state.orders.slice(-2)) row.symbol='2801.HK'
  assert.equal(first(p).intraday.repeats,1)
  for(const row of p.state.orders.slice(1,3)) row.createdAt=row.filledAt=time(+row.id.slice(1)-2)
  assert.equal(first(p).intraday.repeats,0)
  assert.doesNotMatch(describePaperEvaluation(evaluate(p)),/第二次及以后/)
})
s.test('missing fees, future fills, partial fills, mixed cash, drift and corrupt ledger fail closed', () => {
  for(const mutate of [p=>delete p.state.orders[0].fees, p=>p.state.orders[0].filledAt=time(70),
    p=>p.state.orders[0].partialAt=time(1),p=>p.state.orders[0].mode='broker-paper',
    p=>p.state.orders[0].id='P2',p=>p.state.cash.HKD+=.01,p=>p.state.adjustments.push({}),
    p=>p.recovered=true,p=>p.initialCash.HKD=0,p=>p.state.orders[0].notional=12,
    p=>Object.assign(p.state.orders[0],{feesTotal:1,fees:{total:0}}),
    p=>Object.assign(p.state.orders[0],{filledNotional:100,notional:999})]) {
    const p=ledger();mutate(p)
    const data=evaluate(p)
    assert.equal(data.available,false)
    assert.doesNotMatch(describePaperEvaluation(data),/相对现金|SECRET/)
  }
})
s.test('recheck the durable source without repairing or trusting a changed file',()=>{
  const source=ledger(), dir=s.dir(), file=s.json('paper.json',source.state,dir)
  const p=new PaperLedger(file,source.initialCash,{strict:true}), before=structuredClone(p.state)
  assert.equal(first(p).review.netPnl,9)
  const reverse=x=>Object.fromEntries(Object.entries(x).reverse())
  writeFileSync(file,JSON.stringify({...reverse(source.state),orders:source.state.orders.map(reverse)}))
  assert.equal(first(p).review.netPnl,9)
  for(const mutate of [x=>x.cash.HKD++,x=>x.createdAt=time(-1),x=>x.seq++,x=>x.orders.reverse(),
      x=>x.orders[0].pipeline='PL000001',x=>x.orders[1].fees.total++,x=>x.adjustments.push({}),
      x=>x.shorts['700.HK']={},x=>x.positions['700.HK']={},x=>delete x.orders]) {
    const x=structuredClone(source.state); mutate(x)
    const bytes=JSON.stringify(x); writeFileSync(file,bytes)
    assert.deepEqual(evaluate(p),{available:false,code:'DIVERGED'})
    assert.equal(readFileSync(file,'utf8'),bytes)
  }
  writeFileSync(file,'{')
  assert.equal(evaluate(p).code,'DIVERGED')
  assert.equal(readFileSync(file,'utf8'),'{')
  assert.deepEqual(p.state,before)
  assert.equal(evaluate({...p,file:join(dir,'missing.json')}).code,'DIVERGED')
  assert.deepEqual(readdirSync(dir),['paper.json'])
  writeFileSync(file,JSON.stringify(source.state));assert.equal(first(p).review.netPnl,9)
})
s.test('loader defaults and persisted JSON omissions do not break evaluation of an open position',()=>{
  const source=ledger([order(1,'Buy',100)],899)
  source.state.positions['700.HK']={symbol:'700.HK',currency:'HKD',quantity:1}
  const file=s.json('open.json',source.state), bytes=readFileSync(file)
  const p=new PaperLedger(file,source.initialCash,{strict:true})
  p.state.orders[0].optional=undefined
  assert.equal(first(p).openSymbols,1)
  assert.deepEqual(readFileSync(file),bytes)
  source.state.positions['700.HK'].quantity++
  writeFileSync(file,JSON.stringify(source.state))
  assert.equal(evaluate(p).code,'DIVERGED')
})
s.test('team summary isolates current configuration and withholds ambiguous, unfinished and unreconciled results', () => {
  const pipeline='PL000001', digest='a'.repeat(64), currency='HKD'
  const spec={pipeline,digest,generation:2,currency,mode:'paper',pool:'short',capital:1000,symbols:['700.HK'],maxOrderNotional:500,maxDailyNotional:1000,maxOrdersPerDay:2}
  const roster=()=>[{id:pipeline,currency,pool:'short',capital:{amount:1000},symbols:['700.HK'],caps:{maxOrderNotional:500,maxDailyNotional:1000,maxDailyOrders:2}}]
  const plan={...spec,spec,unresolved:0}
  const first={pipeline,digest,currency,netProceeds:111,buyCost:101,netPnl:10,fees:2,openedAt:Date.parse(time(1)),closedAt:Date.parse(time(2))}
  const second={...first,netProceeds:100,netPnl:-1,openedAt:Date.parse(time(3)),closedAt:Date.parse(time(4)),protectionEvents:[{id:'SECRET'}]}
  const report={pipeline,mode:'local-paper',quality:{complete:true},episodes:[{...first,digest:'b'.repeat(64)},second]}
  const p=ledger(), pilots={list:()=>[plan],learnReport:()=>report}
  const summary=()=>paperEvaluation(p,{now,pilots,roster})
  const row=()=>summary().pilots.rows[0]
  // The second round spans Shanghai midnight, unlike the prior configuration.
  const {review,...verified} = row()
  assert.deepEqual(verified,{pipeline,currency,generation:2,code:'VERIFIED',closed:1,netPnl:-1,fees:2,sameDay:0,protectedExits:1,feeReversals:1})
  assert.equal(review.weeksWithCloses,1)
  assert.equal(review.weeks.at(-2).netPnl,null)
  assert.equal(review.weeks.at(-1).carried,1)
  assert.equal(review.beforeFees,1)
  assert.equal(review.netPnl,-1)
  assert.match(describePaperEvaluation(summary()),/PL000001 第 2 版 HKD：1 回合/)
  assert.doesNotMatch(JSON.stringify(summary()),/SECRET|digest|aaaaaa/)
  for (const delta of [{currency:'USD'},{openedAt:Date.parse(time(-1))},{closedAt:now+1},{netPnl:100},{pipeline:'PL000002'}]) {
    report.episodes=[{...second,...delta}];assert.equal(row().code,'UNVERIFIED');assert.equal(row().netPnl,undefined)
    assert.equal(row().review,undefined)
  }
  report.episodes=[first]; report.quality.complete=false;assert.equal(row().code,'UNVERIFIED')
  report.quality.complete=true; plan.unresolved=1;assert.equal(row().code,'UNVERIFIED')
  assert.equal(row().needsReconciliation,true)
  assert.match(describePaperEvaluation(summary()),/PL000001 第 2 版 HKD：仍需核对订单，不要重复提交/)
  p.file=join(s.dir(),'missing.json')
  assert.equal(summary().code,'DIVERGED')
  assert.match(describePaperEvaluation(summary()),/PL000001 第 2 版 HKD：仍需核对订单，不要重复提交/)
  assert.equal(row().needsReconciliation,true)
  delete p.file
  plan.unresolved=0; p.state.cash.HKD++;assert.equal(row().code,'UNVERIFIED')
  p.state.cash.HKD--; pilots.learnReport=()=>{throw Error('SECRET')}
  assert.deepEqual(summary().pilots,{available:false});assert.equal(summary().available,true)
  assert.doesNotMatch(describePaperEvaluation(summary()),/SECRET/)
})
s.test('retained pilots are not enabled teams, even with an empty account or pending orders',()=>{
  const roster=()=>[{id:'PL000005',name:'SECRET'},{id:'PL000006',name:'SECRET'}]
  const plans=[{pipeline:'PL000002',spec:{},unresolved:0},{pipeline:'PL000003',spec:{},unresolved:1}]
  let calls=0
  const pilots={list:()=>plans,learnReport:()=>{calls++; throw Error('must not run')}}
  for(const paper of [ledger(),ledger([],1000)]) {
    const result=paperEvaluation(paper,{now,pilots,roster})
    assert.deepEqual(result.pilots.rows,[])
    assert.deepEqual(result.pilots.withoutPilot,['PL000005','PL000006'])
    assert.equal(result.pilots.excludedPending,1)
    assert.doesNotMatch(JSON.stringify(result),/SECRET/)
    assert.doesNotMatch(JSON.stringify(result.pilots),/netPnl|review/)
    if (paper.state.orders.length) assert.equal(result.byCurrency[0].review.netPnl,9)
    const text=describePaperEvaluation(result)
    assert.match(text,/已启用团队 PL000005、PL000006 尚未登记/)
    assert.match(text,/历史或停用试点 PL000003、PL000002/)
    assert.match(text,/核对订单（PL000003），不要重复提交/)
  }
  plans.push({pipeline:'PL000005',spec:{pipeline:'PL000005',currency:'USD'},unresolved:0},{pipeline:'PL000006',spec:null,unresolved:0})
  const view=paperEvaluation(ledger(),{now,pilots,roster}).pilots
  assert.deepEqual(view.withoutPilot,[])
  assert.deepEqual(view.excluded.map(x=>x.code),['NOT_ON_ROSTER','CONFIG_MISMATCH','SPEC_REMOVED','NOT_ON_ROSTER'])
  plans.unshift(...Array.from({length:23},(_,i)=>({pipeline:`PL0001${String(i).padStart(2,'0')}`,unresolved:0})))
  const truncated=paperEvaluation(ledger(),{now,pilots,roster}).pilots
  assert.equal(truncated.excluded.length,20)
  assert.equal(truncated.excludedOmitted,7)
  assert.deepEqual(truncated.excluded.slice(0,3).map(x=>x.pipeline),['PL000003','PL000005','PL000006'])
  assert.equal(calls,0)
  assert.deepEqual(paperEvaluation(ledger(),{now,pilots}).pilots,{available:false})
  assert.deepEqual(paperEvaluation(ledger(),{now,pilots,roster:()=>[{id:'SECRET'}]}).pilots,{available:false})
})
s.test('evaluation accessible only under a local paper lock, no invocation in other modes', async () => {
  let calls=0
  for (const [mode, paperOnly] of [['live',false],['broker-paper',true],['paper',false],['paper',true]]) {
    const tool=createObserveTool({ effectiveMode:()=>mode, settings:{paperOnly}, evaluation:()=>{calls++;return evaluate(ledger())} })
    for (const format of ['text','json']) {
      const read=()=>tool({view:'evaluation',format})
      if(mode!=='paper'||!paperOnly) await assert.rejects(read,/仅支持本地模拟/)
      else if(format==='json') assert.deepEqual(JSON.parse(await read()).data,evaluate(ledger()))
      else assert.equal(await read(),describePaperEvaluation(evaluate(ledger())))
    }
  }
  assert.equal(calls,2)
})
await s.run()

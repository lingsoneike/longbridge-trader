import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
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
  p.state.positions['700.HK'].quantity++
  assert.equal(first(p).code,'REPLAY')
})
s.test('one open buy is neither a drawdown nor a loss; no activity is not a zero return', () => {
  const p = ledger([order(1,'Buy',100)],899)
  p.state.positions['700.HK']={symbol:'700.HK',currency:'HKD',quantity:1,book:'paper'}
  assert.equal(first(p).observedFlatDrawdown,null)
  assert.equal(first(p).vsCashAtLastFlat,null)
  assert.equal(first(p).lossCycles,0)
  assert.equal(evaluate(ledger([],1000)).code,'EMPTY')
})
s.test('tied executions form a single checkpoint; sorts a copy; nonfills stay separate', () => {
  const p = ledger()
  for (const r of p.state.orders) r.filledAt = time(6)
  p.state.orders.push({id:'P5',currency:'HKD',book:'paper',mode:'paper',status:'Rejected'})
  const r=first(p)
  assert.equal(r.completedCycles,1)
  assert.equal(r.currentReturn,.009)
  assert.equal(r.rejected,1)
  const q=ledger()
  q.state.orders.reverse()
  assert.equal(first(q).completedCycles,2)
  assert.equal(q.state.orders[0].id,'P4')
})
s.test('missing fees, future fills, partial fills, mixed cash, drift and corrupt ledger fail closed', () => {
  for(const mutate of [p=>delete p.state.orders[0].fees, p=>p.state.orders[0].filledAt=time(70),
    p=>p.state.orders[0].partialAt=time(1),p=>p.state.orders[0].mode='broker-paper',
    p=>p.state.orders[0].id='P2',p=>p.state.cash.HKD+=.01,p=>p.state.adjustments.push({}),
    p=>p.recovered=true,p=>p.initialCash.HKD=0,p=>p.state.orders[0].notional=12]) {
    const p=ledger();mutate(p)
    const data=evaluate(p)
    assert.equal(data.available,false)
    assert.doesNotMatch(describePaperEvaluation(data),/相对现金|SECRET/)
  }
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
  assert.deepEqual(row(),{pipeline,currency,generation:2,code:'VERIFIED',closed:1,netPnl:-1,fees:2,sameDay:0,protectedExits:1,feeReversals:1})
  assert.match(describePaperEvaluation(summary()),/PL000001 第 2 版 HKD：1 回合/)
  assert.doesNotMatch(JSON.stringify(summary()),/SECRET|digest|aaaaaa/)
  for (const delta of [{currency:'USD'},{closedAt:now+1},{netPnl:100},{pipeline:'PL000002'}]) {
    report.episodes=[{...second,...delta}];assert.equal(row().code,'UNVERIFIED');assert.equal(row().netPnl,undefined)
  }
  report.episodes=[first]; report.quality.complete=false;assert.equal(row().code,'UNVERIFIED')
  report.quality.complete=true; plan.unresolved=1;assert.equal(row().code,'UNVERIFIED')
  assert.equal(row().needsReconciliation,true)
  assert.match(describePaperEvaluation(summary()),/PL000001 第 2 版 HKD：仍需核对订单，不要重复提交/)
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
    assert.doesNotMatch(JSON.stringify(result),/SECRET|netPnl/)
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

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import { PaperLedger } from '../../lib/paper.js'
import { paperEvaluation, describePaperEvaluation, paperCycleTrace } from '../../lib/paper-evaluation.js'
import { reviewPaperCycleFees } from '../../lib/paper-cycle-fees.js'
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
  const first={pipeline,digest,currency,symbol:'700.HK',netProceeds:111,buyCost:101,netPnl:10,fees:2,openedAt:Date.parse(time(1)),closedAt:Date.parse(time(2))}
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

// Repeat-cost matrices (R1-R3). Rows are [filledAt, side, symbol, notional,
// fee, extra?]; every order is fully filled. Only synthetic ledgers are used.
function tickLedger(rows, { createdAt, cash, positions = {}, shorts = {} } = {}) {
  const currencyOfSymbol = symbol => symbol.endsWith('.HK') ? 'HKD' : 'USD'
  const orders = rows.map(([at, side, symbol, amount, fee, extra = {}], i) => {
    const quantity = extra.quantity ?? 1
    return {
      id: `P${i + 1}`, symbol, currency: currencyOfSymbol(symbol), mode: 'paper', book: 'paper', status: 'Filled',
      createdAt: new Date(at).toISOString(), filledAt: new Date(at).toISOString(), side,
      quantity, filledQuantity: quantity, avgFillPrice: amount, fees: { total: fee }, notional: amount,
      effect: extra.effect ?? (side === 'Buy' ? 'Buy' : 'Sell'),
      note: 'SECRET', ticketId: 'SECRET', ...extra,
    }
  })
  const balances = { HKD: 1000, USD: 1000 }
  for (const [, side, symbol, amount, fee] of rows) balances[currencyOfSymbol(symbol)] += (side === 'Buy' ? -amount : amount) - fee
  return { initialCash: { HKD: 1000, USD: 1000 }, state: { version: 3, seq: orders.length,
    createdAt: new Date(createdAt ?? rows[0][0]).toISOString(), orders, cash: { ...balances, ...(cash ?? {}) },
    adjustments: [], positions, shorts } }
}
const shares = (quantity, price) => ({ quantity, avgFillPrice: price })
const bj = (date, h, m = 0, s = 0, ms = 0) => Date.parse(`${date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}+08:00`)
const closeTo = (actual, expected) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-9,
  `expected ${expected}, got ${actual}`)

s.test('R1 swapped repeat fees differ by round while the account view stays identical', () => {
  const created = bj('2026-12-08', 10)
  const rows = fees => [
    [created, 'Buy', '9988.HK', 50, fees[0]],
    [created + 1000, 'Buy', '700.HK', 100, fees[1]],
    [created + 2000, 'Sell', '700.HK', 103, fees[2]],
    [created + 3000, 'Buy', '700.HK', 100, fees[3]],
    [created + 4000, 'Sell', '700.HK', 103, fees[4]],
  ]
  const other = { '9988.HK': { symbol: '9988.HK', currency: 'HKD', quantity: 1, book: 'paper' } }
  const a = tickLedger(rows([1, 0, 0, 2, 2]), { positions: { ...other } })
  const b = tickLedger(rows([1, 2, 2, 0, 0]), { positions: { ...other } })
  const beforeA = structuredClone(a), beforeB = structuredClone(b)
  const eva = evaluate(a), evb = evaluate(b), ra = eva.byCurrency[0], rb = evb.byCurrency[0]
  const withoutCosts = data => {
    const copy = structuredClone(data)
    for (const row of copy.byCurrency) delete row.repeatCosts
    return copy
  }
  assert.deepEqual(withoutCosts(eva), withoutCosts(evb))
  const textA = describePaperEvaluation(eva), textB = describePaperEvaluation(evb)
  const line = row => `HKD 第二次及以后往返：扣费前 ${row.repeatCosts.beforeFees.toFixed(2)}，费用 ${row.repeatCosts.fees.toFixed(2)}，扣费后 ${row.repeatCosts.netPnl.toFixed(2)}，由盈转亏 ${row.repeatCosts.feeReversals} 次。已包含在账户流水中，请勿相加。`
  assert.notEqual(textA, textB)
  for (const r of [ra, rb]) {
    assert.equal(r.available, true)
    assert.equal(r.fills, 5)
    assert.equal(r.fees, 5)
    assert.equal(r.completedCycles, 0)
    assert.equal(r.unfinishedCycleFees, 5)
    assert.equal(r.currentReturn, null)
    assert.equal(r.openSymbols, 1)
    assert.deepEqual(r.intraday, { trips: 2, repeats: 1, repeatedSymbolDays: 1, maxPerSymbolDay: 2 })
  }
  assert.equal(a.state.cash.HKD, 951)
  assert.equal(b.state.cash.HKD, 951)
  assert.deepEqual(ra.repeatCosts, { beforeFees: 3, fees: 4, netPnl: -1, feeReversals: 1 })
  assert.deepEqual(rb.repeatCosts, { beforeFees: 3, fees: 0, netPnl: 3, feeReversals: 0 })
  const linesA = textA.split('\n'), linesB = textB.split('\n')
  assert.equal(linesA.length, linesB.length)
  assert.deepEqual(linesA.map((text, i) => text === linesB[i] ? null : [text, linesB[i]]).filter(Boolean),
    [[line(ra), line(rb)]])
  assert.ok(linesA.includes('HKD 第二次及以后往返：扣费前 3.00，费用 4.00，扣费后 -1.00，由盈转亏 1 次。已包含在账户流水中，请勿相加。'))
  assert.ok(linesB.includes('HKD 第二次及以后往返：扣费前 3.00，费用 0.00，扣费后 3.00，由盈转亏 0 次。已包含在账户流水中，请勿相加。'))
  assert.ok(linesA.includes('按单个标的另计：日内往返 2 次，其中同一标的同日第二次及以后 1 次。建议核对交易理由和费用，不据此判定过度交易。'))
  assert.ok(linesA.includes('未结束回合另有费用 5.00，不计入已结束回合。当前仍有持仓，缺少完整估值，不计算当前收益率。'))
  assert.match(textA, /HKD 成交订单 5，拒单 0，费用 5\.00/)
  assert.doesNotMatch(JSON.stringify({ eva, evb, textA, textB }), /SECRET|700\.HK|9988\.HK/)
  assert.deepEqual(a, beforeA)
  assert.deepEqual(b, beforeB)
})

s.test('R2 repeat costs add every actual fee and judge reversals per round', () => {
  const t = n => bj('2026-12-08', 10) + n * 1000
  const p = tickLedger([
    [t(0), 'Buy', '700.HK', 100, 1], [t(1), 'Sell', '700.HK', 101, 1],
    [t(2), 'Buy', '700.HK', 100, 1], [t(3), 'Sell', '700.HK', 102, 1],
    [t(4), 'Buy', '700.HK', 100, 1], [t(5), 'Sell', '700.HK', 98, 1],
    [t(6), 'Buy', '700.HK', 100, 1], [t(7), 'Sell', '700.HK', 101, 1],
    [t(8), 'Buy', '700.HK', 100, 1], [t(9), 'Sell', '700.HK', 109, 1],
    [t(10), 'Buy', '700.HK', 4000, 1, shares(40, 100)], [t(11), 'Buy', '700.HK', 6000, 1, shares(60, 100)],
    [t(12), 'Sell', '700.HK', 10100, 1, shares(100, 101)],
    [t(13), 'Sell', '700.HK', 4000, 1, { ...shares(40, 100), effect: 'OpenShort' }],
    [t(14), 'Sell', '700.HK', 6000, 1, { ...shares(60, 100), effect: 'OpenShort' }],
    [t(15), 'Buy', '700.HK', 9500, 1, { ...shares(100, 95), effect: 'CloseShort' }],
    [t(16), 'Buy', '700.HK', 100, 7],
  ], { createdAt: t(0), positions: { '700.HK': { symbol: '700.HK', currency: 'HKD', quantity: 1, book: 'paper' } } })
  const r = first(p)
  assert.equal(r.available, true)
  assert.equal(r.completedCycles, 7)
  assert.equal(r.unfinishedCycleFees, 7)
  assert.equal(r.openSymbols, 1)
  assert.equal(r.currentReturn, null)
  assert.equal(r.fees, 23)
  assert.deepEqual(r.intraday, { trips: 7, repeats: 6, repeatedSymbolDays: 1, maxPerSymbolDay: 7 })
  assert.deepEqual(r.repeatCosts, { beforeFees: 610, fees: 14, netPnl: 596, feeReversals: 1 })
})

s.test('R2 repeat thresholds are strict for gross and net on each round', () => {
  const t = n => bj('2026-12-08', 11) + n * 1000
  const p = tickLedger([
    [t(0), 'Buy', '700.HK', 100, 0], [t(1), 'Sell', '700.HK', 100, 0],
    [t(2), 'Buy', '700.HK', 0.000000005, 1], [t(3), 'Sell', '700.HK', 0.00000001, 0],
    [t(4), 'Buy', '700.HK', 100, 1.000000005], [t(5), 'Sell', '700.HK', 101, 0],
    [t(6), 'Buy', '700.HK', 0.00000001, 1], [t(7), 'Sell', '700.HK', 0.00000002, 0],
    [t(8), 'Buy', '700.HK', 0.00000001, 0.00000002], [t(9), 'Sell', '700.HK', 0.00000003, 0.00000002],
    [t(10), 'Buy', '700.HK', 100, 1.00000002], [t(11), 'Sell', '700.HK', 101, 0],
  ], { createdAt: t(0) })
  const r = first(p)
  assert.equal(r.intraday.repeats, 5)
  assert.equal(r.repeatCosts.feeReversals, 2)
  closeTo(r.repeatCosts.beforeFees, 2.000000035)
  closeTo(r.repeatCosts.fees, 4.000000065)
  assert.equal(r.repeatCosts.netPnl, r.repeatCosts.beforeFees - r.repeatCosts.fees)
  closeTo(r.repeatCosts.netPnl, -2.00000003)
})

s.test('R3 same-millisecond sell-then-rebuy is one repeat round, not two', () => {
  const base = bj('2026-12-08', 12)
  const t = ms => base + ms
  const p = tickLedger([
    [t(0), 'Buy', '700.HK', 100, 1], [t(1000), 'Sell', '700.HK', 105, 1],
    [t(2000), 'Buy', '700.HK', 100, 1],
    [t(3000), 'Sell', '700.HK', 110, 12], [t(3000), 'Buy', '700.HK', 100, 1],
    [t(4000), 'Sell', '700.HK', 120, 1],
  ], { createdAt: t(0) })
  const r = first(p)
  assert.deepEqual(r.intraday, { trips: 2, repeats: 1, repeatedSymbolDays: 1, maxPerSymbolDay: 2 })
  assert.deepEqual(r.repeatCosts, { beforeFees: 30, fees: 15, netPnl: 15, feeReversals: 0 })
  assert.equal(r.completedCycles, 2)
})

s.test('R3 same-millisecond re-open that stays held is excluded and keeps all its fees', () => {
  const base = bj('2026-12-08', 13)
  const t = ms => base + ms
  const p = tickLedger([
    [t(0), 'Buy', '700.HK', 100, 1], [t(1000), 'Sell', '700.HK', 105, 1],
    [t(2000), 'Buy', '700.HK', 100, 1],
    [t(3000), 'Sell', '700.HK', 110, 9], [t(3000), 'Buy', '700.HK', 100, 1],
  ], { createdAt: t(0), positions: { '700.HK': { symbol: '700.HK', currency: 'HKD', quantity: 1, book: 'paper' } } })
  const data = evaluate(p), r = data.byCurrency[0]
  assert.equal(r.intraday.repeats, 0)
  assert.equal('repeatCosts' in r, false)
  assert.equal(r.unfinishedCycleFees, 11)
  assert.equal(r.openSymbols, 1)
  assert.equal(r.completedCycles, 1)
  assert.doesNotMatch(describePaperEvaluation(data), /第二次及以后|请勿相加/)
})

s.test('R3 two flat-to-flat pairs in the same millisecond count once with all fills', () => {
  const base = bj('2026-12-08', 14)
  const t = ms => base + ms
  const p = tickLedger([
    [t(0), 'Buy', '700.HK', 100, 1], [t(1000), 'Sell', '700.HK', 105, 1],
    [t(2000), 'Buy', '700.HK', 100, 2], [t(2000), 'Sell', '700.HK', 110, 12],
    [t(2000), 'Buy', '700.HK', 100, 2], [t(2000), 'Sell', '700.HK', 130, 2],
  ], { createdAt: t(0) })
  const r = first(p)
  assert.deepEqual(r.intraday, { trips: 2, repeats: 1, repeatedSymbolDays: 1, maxPerSymbolDay: 2 })
  assert.deepEqual(r.repeatCosts, { beforeFees: 40, fees: 18, netPnl: 22, feeReversals: 0 })
  assert.equal(r.completedCycles, 2)
})

s.test('R3 consecutive milliseconds are separate complete rounds', () => {
  const base = bj('2026-12-08', 15)
  const p = tickLedger([
    [base, 'Buy', '700.HK', 100, 1], [base + 1, 'Sell', '700.HK', 102, 1],
    [base + 2, 'Buy', '700.HK', 100, 1], [base + 3, 'Sell', '700.HK', 103, 1],
    [base + 4, 'Buy', '700.HK', 100, 1], [base + 5, 'Sell', '700.HK', 101, 1],
  ], { createdAt: base })
  const r = first(p)
  assert.deepEqual(r.intraday, { trips: 3, repeats: 2, repeatedSymbolDays: 1, maxPerSymbolDay: 3 })
  assert.deepEqual(r.repeatCosts, { beforeFees: 4, fees: 4, netPnl: 0, feeReversals: 1 })
})

s.test('R3 interleaved symbols keep independent accumulators while the other stays held', () => {
  const t = n => bj('2026-12-08', 16) + n * 1000
  const p = tickLedger([
    [t(0), 'Buy', '700.HK', 100, 1],
    [t(1), 'Buy', '9988.HK', 200, 2],
    [t(2), 'Sell', '700.HK', 104, 1],
    [t(3), 'Buy', '700.HK', 100, 3],
    [t(4), 'Sell', '9988.HK', 210, 2],
    [t(5), 'Buy', '9988.HK', 200, 1],
    [t(6), 'Sell', '700.HK', 106, 4],
    [t(7), 'Buy', '700.HK', 100, 1],
    [t(8), 'Sell', '9988.HK', 198, 1],
    [t(9), 'Sell', '700.HK', 103, 2],
  ], { createdAt: t(0) })
  const r = first(p)
  assert.equal(r.completedCycles, 1)
  assert.equal(r.unfinishedCycleFees, 0)
  assert.equal(r.fees, 18)
  assert.equal(r.positiveToLossAfterFees, 0)
  assert.equal(r.review.netPnl, 3)
  assert.deepEqual(r.intraday, { trips: 5, repeats: 3, repeatedSymbolDays: 2, maxPerSymbolDay: 3 })
  assert.deepEqual(r.repeatCosts, { beforeFees: 7, fees: 12, netPnl: -5, feeReversals: 1 })
})

s.test('R3 Beijing midnight resets the daily count; no repeats means no new field or text', () => {
  const late = bj('2026-12-08', 23, 59, 59, 999), zero = bj('2026-12-09', 0)
  const p = tickLedger([
    [late, 'Buy', '700.HK', 100, 1], [late, 'Sell', '700.HK', 105, 1],
    [zero, 'Buy', '700.HK', 100, 1], [zero, 'Sell', '700.HK', 107, 1],
  ], { createdAt: late })
  const data = evaluate(p), r = data.byCurrency[0]
  assert.deepEqual(r.intraday, { trips: 2, repeats: 0, repeatedSymbolDays: 0, maxPerSymbolDay: 1 })
  assert.equal('repeatCosts' in r, false)
  assert.doesNotMatch(describePaperEvaluation(data), /第二次及以后|请勿相加/)
})

s.test('R3 midnight boundary keeps the new-day first trip and repeats only after it', () => {
  const late = bj('2026-12-08', 23, 59, 59, 999), zero = bj('2026-12-09', 0)
  const after = bj('2026-12-09', 0, 0, 0, 1)
  const p = tickLedger([
    [late, 'Buy', '700.HK', 100, 1], [late, 'Sell', '700.HK', 105, 1],
    [zero, 'Buy', '700.HK', 100, 1], [zero, 'Sell', '700.HK', 107, 1],
    [after, 'Buy', '700.HK', 100, 1], [after, 'Sell', '700.HK', 109, 1],
  ], { createdAt: late })
  const r = first(p)
  assert.deepEqual(r.intraday, { trips: 3, repeats: 1, repeatedSymbolDays: 1, maxPerSymbolDay: 2 })
  assert.deepEqual(r.repeatCosts, { beforeFees: 9, fees: 2, netPnl: 7, feeReversals: 0 })
})

s.test('R3 overnight clearing is not a new-day first trip and its fees do not carry', () => {
  const eve = bj('2026-12-08', 23, 59, 50), zero = bj('2026-12-09', 0)
  const day2 = bj('2026-12-09', 10)
  const p = tickLedger([
    [eve, 'Buy', '700.HK', 100, 7],
    [zero, 'Sell', '700.HK', 102, 3],
    [day2, 'Buy', '700.HK', 100, 1], [day2 + 1000, 'Sell', '700.HK', 105, 1],
    [day2 + 2000, 'Buy', '700.HK', 100, 2], [day2 + 3000, 'Sell', '700.HK', 104, 3],
  ], { createdAt: eve })
  const r = first(p)
  assert.deepEqual(r.intraday, { trips: 2, repeats: 1, repeatedSymbolDays: 1, maxPerSymbolDay: 2 })
  assert.deepEqual(r.repeatCosts, { beforeFees: 4, fees: 5, netPnl: -1, feeReversals: 1 })
  assert.equal(r.fees, 17)
})

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

s.test('R2 the four repeat rounds match the D3 table and a short covers in two buys', () => {
  const base = bj('2026-12-08', 10), t = n => base + n * 1000
  const four = tickLedger([
    [t(0), 'Buy', '700.HK', 100, 1], [t(1), 'Sell', '700.HK', 100, 1],
    [t(2), 'Buy', '700.HK', 100, 1], [t(3), 'Sell', '700.HK', 102, 1],
    [t(4), 'Buy', '700.HK', 100, 1], [t(5), 'Sell', '700.HK', 98, 1],
    [t(6), 'Buy', '700.HK', 100, 1], [t(7), 'Sell', '700.HK', 101, 1],
    [t(8), 'Buy', '700.HK', 100, 1], [t(9), 'Sell', '700.HK', 109, 1],
  ], { createdAt: t(0) })
  const r = first(four)
  assert.equal(r.available, true)
  assert.equal(r.completedCycles, 5)
  assert.equal(r.fees, 10)
  assert.deepEqual(r.intraday, { trips: 5, repeats: 4, repeatedSymbolDays: 1, maxPerSymbolDay: 5 })
  assert.deepEqual(r.repeatCosts, { beforeFees: 10, fees: 8, netPnl: 2, feeReversals: 1 })

  const short = tickLedger([
    [t(0), 'Buy', '700.HK', 100, 1], [t(1), 'Sell', '700.HK', 101, 1],
    [t(2), 'Sell', '700.HK', 300, 1, { ...shares(3, 100), effect: 'OpenShort' }],
    [t(3), 'Sell', '700.HK', 200, 1, { ...shares(2, 100), effect: 'OpenShort' }],
    [t(4), 'Buy', '700.HK', 140, 1, { ...shares(1, 140), effect: 'CloseShort' }],
    [t(5), 'Buy', '700.HK', 340, 1, { ...shares(4, 85), effect: 'CloseShort' }],
  ], { createdAt: t(0) })
  const rs = first(short)
  assert.equal(rs.available, true)
  assert.equal(rs.completedCycles, 2)
  assert.equal(rs.fees, 6)
  assert.deepEqual(rs.intraday, { trips: 2, repeats: 1, repeatedSymbolDays: 1, maxPerSymbolDay: 2 })
  assert.deepEqual(rs.repeatCosts, { beforeFees: 20, fees: 4, netPnl: 16, feeReversals: 0 })
})

s.test('R4 multi-currency repeats stay separate; other rows, week fees and trace shape are untouched', () => {
  const base = bj('2026-12-08', 10), t = n => base + n * 1000
  const auditNow = Date.parse('2026-12-15T10:00:00+08:00')
  const read = p => paperEvaluation(p, { now: auditNow })
  const paper = tickLedger([
    [t(0), 'Buy', '700.HK', 100, 1], [t(1), 'Sell', '700.HK', 104, 1, { realizedPnl: 2 }],
    [t(2), 'Buy', 'AAPL.US', 200, 1], [t(3), 'Sell', 'AAPL.US', 203, 1, { realizedPnl: 1 }],
    [t(4), 'Buy', '700.HK', 100, 1], [t(5), 'Sell', '700.HK', 106, 2, { realizedPnl: 3 }],
    [t(6), 'Buy', 'AAPL.US', 200, 2], [t(7), 'Sell', 'AAPL.US', 206, 2, { realizedPnl: 2 }],
    [t(8), 'Buy', 'AAPL.US', 200, 2], [t(9), 'Sell', 'AAPL.US', 202, 2, { realizedPnl: -2 }],
  ], { createdAt: bj('2026-12-04', 10) })
  const snapshot = structuredClone(paper)
  deepFreeze(paper)
  const data = read(paper)
  assert.equal(data.available, true)
  assert.deepEqual(data.byCurrency.map(row => row.currency), ['HKD', 'USD'])
  const [hkd, usd] = data.byCurrency
  assert.equal(hkd.available, true)
  assert.equal(usd.available, true)
  assert.equal(hkd.fees, 5)
  assert.equal(usd.fees, 10)
  assert.deepEqual(hkd.intraday, { trips: 2, repeats: 1, repeatedSymbolDays: 1, maxPerSymbolDay: 2 })
  assert.deepEqual(usd.intraday, { trips: 3, repeats: 2, repeatedSymbolDays: 1, maxPerSymbolDay: 3 })
  assert.deepEqual(hkd.repeatCosts, { beforeFees: 6, fees: 3, netPnl: 3, feeReversals: 0 })
  assert.deepEqual(usd.repeatCosts, { beforeFees: 8, fees: 8, netPnl: 0, feeReversals: 1 })
  const text = describePaperEvaluation(data)
  assert.match(text, /HKD 第二次及以后往返：扣费前 6\.00，费用 3\.00，扣费后 3\.00，由盈转亏 0 次。已包含在账户流水中，请勿相加。/)
  assert.match(text, /USD 第二次及以后往返：扣费前 8\.00，费用 8\.00，扣费后 0\.00，由盈转亏 1 次。已包含在账户流水中，请勿相加。/)
  assert.match(text, /按单个标的另计：日内往返 \d+ 次，其中同一标的同日第二次及以后 \d+ 次。建议核对交易理由和费用，不据此判定过度交易。/)
  assert.doesNotMatch(text, /700\.HK|AAPL\.US|SECRET|SENTINEL/)
  assert.equal(hkd.positiveToLossAfterFees, 0)
  assert.equal(usd.positiveToLossAfterFees, 1)
  assert.equal(hkd.review.beforeFees, 10)
  assert.equal(hkd.review.netPnl, 5)
  assert.equal(usd.review.beforeFees, 11)
  assert.equal(usd.review.netPnl, 1)
  assert.deepEqual(read(paper), data)
  assert.deepEqual(paper, snapshot)
  assert.doesNotMatch(JSON.stringify(data), /SECRET|SENTINEL|700\.HK|AAPL\.US/)

  const cycle = reviewPaperCycleFees(paper, { now: auditNow })
  assert.equal(cycle.status, 'verified')
  assert.deepEqual(cycle.byCurrency, [
    { currency: 'HKD', status: 'verified', openingFees: 0, tradedFees: 5, closingFees: 0, closed: 2, closedFees: 5, beforeFees: 10, netPnl: 5, feeReversals: 0 },
    { currency: 'USD', status: 'verified', openingFees: 0, tradedFees: 10, closingFees: 0, closed: 3, closedFees: 10, beforeFees: 11, netPnl: 1, feeReversals: 1 },
  ])
  assert.deepEqual(cycle, reviewPaperCycleFees(structuredClone(snapshot), { now: auditNow }))
  assert.doesNotMatch(JSON.stringify(cycle), /repeatCosts|第二次及以后|700\.HK|AAPL\.US/)

  const trace = paperCycleTrace(paper, { now: auditNow })
  assert.deepEqual(Object.keys(trace), ['available', 'byCurrency'])
  assert.equal(trace.available, true)
  assert.deepEqual(trace.byCurrency.map(row => row.currency), ['HKD', 'USD'])
  for (const row of trace.byCurrency) {
    assert.deepEqual(Object.keys(row), ['currency', 'available', 'code', 'trace'])
    assert.deepEqual(Object.keys(row.trace), ['positions', 'cycles'])
    for (const item of row.trace.cycles) assert.deepEqual(Object.keys(item), ['opened', 'closed', 'gross', 'fees', 'netPnl'])
    for (const item of row.trace.positions) assert.deepEqual(Object.keys(item), ['at', 'flat', 'fees', 'gross', 'opened'])
  }
  assert.deepEqual(trace.byCurrency[0].trace.cycles.map(c => [c.gross, c.fees, c.netPnl]), [[4, 2, 2], [6, 3, 3]])
  assert.deepEqual(trace.byCurrency[1].trace.cycles.map(c => [c.gross, c.fees, c.netPnl]), [[3, 2, 1], [6, 4, 2], [2, 4, -2]])
  assert.doesNotMatch(JSON.stringify(trace), /repeatCosts/)
})

s.test('R4 per-currency failures keep old reject codes, drop repeatCosts and leave the healthy row intact', () => {
  const base = bj('2026-12-14', 10), t = n => base + n * 1000
  const auditNow = Date.parse('2026-12-15T10:00:00+08:00')
  const read = p => paperEvaluation(p, { now: auditNow })
  const rows = [
    [t(0), 'Buy', '700.HK', 100, 1], [t(1), 'Sell', '700.HK', 104, 1],
    [t(2), 'Buy', 'AAPL.US', 200, 1], [t(3), 'Sell', 'AAPL.US', 203, 1],
    [t(4), 'Buy', '700.HK', 100, 1], [t(5), 'Sell', '700.HK', 106, 2],
    [t(6), 'Buy', 'AAPL.US', 200, 2], [t(7), 'Sell', 'AAPL.US', 206, 2],
    [t(8), 'Buy', 'AAPL.US', 200, 2], [t(9), 'Sell', 'AAPL.US', 202, 2],
  ]
  const healthyPaper = tickLedger(rows, { createdAt: t(0) })
  const healthy = read(healthyPaper)
  const usdOrder = (book, code) => book.state.orders.find(o => code ? o.currency === code : o.currency === 'USD')
  const mutations = [
    ['partial', 'PARTIAL', book => { const o = usdOrder(book); o.partialAt = o.createdAt }],
    ['missing fee', 'REPLAY', book => { delete usdOrder(book).fees }],
    ['cash mismatch', 'REPLAY', book => { book.state.cash.USD += 0.01 }],
    ['mixed book', 'MIXED', book => { usdOrder(book).book = 'shadow' }],
  ]
  for (const [label, code, mutate] of mutations) {
    const broken = structuredClone(healthyPaper)
    mutate(broken)
    const data = read(broken)
    assert.equal(data.available, true, label)
    const brokenText = describePaperEvaluation(data)
    assert.match(brokenText, /HKD 第二次及以后往返：扣费前 6\.00，费用 3\.00，扣费后 3\.00，由盈转亏 0 次。已包含在账户流水中，请勿相加。/, label)
    assert.doesNotMatch(brokenText, /USD 第二次及以后往返/, label)
    assert.doesNotMatch(brokenText, /700\.HK|AAPL\.US|SECRET|SENTINEL/, label)
    assert.deepEqual(data.byCurrency[0], healthy.byCurrency[0], label)
    assert.deepEqual(data.byCurrency[0].repeatCosts, { beforeFees: 6, fees: 3, netPnl: 3, feeReversals: 0 }, label)
    assert.deepEqual(data.byCurrency[1], { currency: 'USD', available: false, code }, label)
    assert.equal('repeatCosts' in data.byCurrency[1], false, label)
    assert.deepEqual(Object.keys(data.byCurrency[1]).sort(), ['available', 'code', 'currency'], label)
    assert.doesNotMatch(JSON.stringify(data.byCurrency[1]), /beforeFees|netPnl|feeReversals|repeatCosts/, label)
    const restored = read(structuredClone(healthyPaper))
    assert.deepEqual(restored, healthy, label)
  }
})

s.test('R4 empty and rejected-only ledgers never get repeatCosts or repeat text', () => {
  const base = bj('2026-12-08', 10)
  const empty = tickLedger([], { createdAt: base })
  const emptyResult = evaluate(empty)
  assert.deepEqual(emptyResult, { available: false, code: 'EMPTY' })
  assert.doesNotMatch(JSON.stringify(emptyResult) + describePaperEvaluation(emptyResult), /repeatCosts|第二次及以后|请勿相加/)

  const rejected = structuredClone(empty)
  rejected.state.seq = 1
  rejected.state.orders = [{
    id: 'P1', symbol: '700.HK', currency: 'HKD', mode: 'paper', book: 'paper', status: 'Rejected',
    createdAt: new Date(base).toISOString(), filledAt: null, side: 'Buy', quantity: 1, filledQuantity: 0,
    avgFillPrice: 0, fees: { total: 0 }, notional: 0, note: 'SECRET', ticketId: 'SECRET',
  }]
  const rejectedData = evaluate(rejected)
  assert.equal(rejectedData.available, false)
  assert.deepEqual(rejectedData.byCurrency, [{ currency: 'HKD', available: false, code: 'EMPTY', rejected: 1 }])
  assert.deepEqual(Object.keys(rejectedData.byCurrency[0]).sort(), ['available', 'code', 'currency', 'rejected'])
  assert.equal('repeatCosts' in rejectedData.byCurrency[0], false)
  assert.doesNotMatch(JSON.stringify(rejectedData) + describePaperEvaluation(rejectedData), /repeatCosts|第二次及以后|请勿相加|SECRET/)
})

s.test('R4 actual zero fees and break-even stay numeric zero; reversals are judged per round', () => {
  const base = bj('2026-12-08', 10), t = n => base + n * 1000
  const zero = tickLedger([
    [t(0), 'Buy', 'AAPL.US', 100, 0], [t(1), 'Sell', 'AAPL.US', 101, 0],
    [t(2), 'Buy', 'AAPL.US', 100, 0], [t(3), 'Sell', 'AAPL.US', 102, 0],
    [t(4), 'Buy', 'AAPL.US', 100, 0], [t(5), 'Sell', 'AAPL.US', 102, 0],
  ], { createdAt: t(0) })
  const z = first(zero)
  assert.equal(z.available, true)
  assert.equal(z.fees, 0)
  assert.deepEqual(z.intraday, { trips: 3, repeats: 2, repeatedSymbolDays: 1, maxPerSymbolDay: 3 })
  assert.deepEqual(z.repeatCosts, { beforeFees: 4, fees: 0, netPnl: 4, feeReversals: 0 })
  assert.equal(typeof z.repeatCosts.fees, 'number')
  assert.ok(Object.is(z.repeatCosts.fees, 0))
  const zeroText = describePaperEvaluation(evaluate(zero))
  assert.match(zeroText, /USD 第二次及以后往返：扣费前 4\.00，费用 0\.00，扣费后 4\.00，由盈转亏 0 次。已包含在账户流水中，请勿相加。/)
  assert.match(zeroText, /建议核对交易理由和费用，不据此判定过度交易。/)

  const rounds = tickLedger([
    [t(0), 'Buy', 'AAPL.US', 100, 1], [t(1), 'Sell', 'AAPL.US', 100, 1],
    [t(2), 'Buy', 'AAPL.US', 100, 1], [t(3), 'Sell', 'AAPL.US', 102, 1],
    [t(4), 'Buy', 'AAPL.US', 100, 1], [t(5), 'Sell', 'AAPL.US', 99, 1],
    [t(6), 'Buy', 'AAPL.US', 100, 1], [t(7), 'Sell', 'AAPL.US', 101, 2],
    [t(8), 'Buy', 'AAPL.US', 100, 1], [t(9), 'Sell', 'AAPL.US', 104, 1],
  ], { createdAt: t(0) })
  const r = first(rounds)
  assert.equal(r.available, true)
  assert.equal(r.fees, 11)
  assert.equal(r.completedCycles, 5)
  assert.deepEqual(r.intraday, { trips: 5, repeats: 4, repeatedSymbolDays: 1, maxPerSymbolDay: 5 })
  assert.deepEqual(r.repeatCosts, { beforeFees: 6, fees: 9, netPnl: -3, feeReversals: 1 })
  assert.equal(typeof r.repeatCosts.netPnl, 'number')
  const roundsText = describePaperEvaluation(evaluate(rounds))
  assert.match(roundsText, /USD 第二次及以后往返：扣费前 6\.00，费用 9\.00，扣费后 -3\.00，由盈转亏 1 次。已包含在账户流水中，请勿相加。/)
  assert.match(roundsText, /建议核对交易理由和费用，不据此判定过度交易。/)
})
await s.run()

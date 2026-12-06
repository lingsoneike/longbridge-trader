import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { buildLearningReport,evaluateCohort } from '../../lib/team/episodes.js'
import { batchPlan } from '../../lib/team/batch.js'
const s=suite('team-learning'),p='PL000001',digest='a'.repeat(64),t=Date.parse('2026-11-30T02:00:00Z')
function fixture(){
  const facts={intents:[],bindings:[],cycles:[]},ledger={version:3,orders:[],positions:{},shorts:{},adjustments:[]}
  function add(side,q,price,realized,offset){const n=ledger.orders.length+1,at=t+offset,key=`${p}:T${n}:${at}`,slot=`${p}:slot-${n}`,id=`P${n}`;facts.intents.push({ticketKey:key,pipeline:p,digest,slot,currency:'HKD',state:'completed',orderId:id,createdAt:at});facts.bindings.push({ticketKey:key,fence:n});facts.cycles.push({pipeline:p,digest,slot,fence:n,state:'done',startedAt:at-1,endAt:at+100,finishedAt:at+10});ledger.orders.push({id,ticketId:`T${n}`,teamIntentKey:key,pipeline:p,symbol:'700.HK',currency:'HKD',mode:'paper',book:'paper',orderType:'MO',side,quantity:q,filledQuantity:q,avgFillPrice:price,notional:q*price,fees:{total:1},status:'Filled',filledAt:new Date(at).toISOString(),realizedPnl:realized,realizedByPipeline:side==='Sell'?{[p]:realized}:null})}
  add('Buy',10,10,0,0);add('Sell',4,12,6.6,1000);add('Sell',6,11,4.4,2000)
  return {facts,ledger,add,report:()=>buildLearningReport(facts,ledger,p)}
}
s.test('partial exits count once, fees included, one complete flat episode',()=>{const f=fixture(),r=f.report();assert.equal(r.quality.complete,true);assert.equal(r.episodes.length,1);assert.equal(r.episodes[0].orderIds.length,3);assert.ok(Math.abs(r.episodes[0].netPnl-11)<1e-8);assert.equal(r.episodes[0].buyCost,101);assert.equal(r.episodes[0].fees,3);assert.equal(r.cohorts[0].n,1)})
s.test('open position excluded from realized episodes and reconciled against cost',()=>{const f=fixture();f.ledger.orders.pop();f.facts.intents.pop();f.facts.bindings.pop();f.facts.cycles.pop();f.ledger.positions['700.HK']={pipeline:p,book:'paper',currency:'HKD',quantity:6,avgCost:10.1};let r=f.report();assert.equal(r.episodes.length,0);assert.equal(r.open[0].quantity,6);assert.equal(r.quality.complete,true);f.ledger.positions['700.HK'].quantity=5;r=f.report();assert.equal(r.quality.complete,false);assert.equal(r.excluded[0].reason,'POSITION_RECONCILIATION')})
s.test('legacy fills, duplicate keys, and missing opening fill cannot become samples',()=>{for(const mutate of [f=>delete f.ledger.orders[0].teamIntentKey,f=>f.ledger.orders[1].teamIntentKey=f.ledger.orders[0].teamIntentKey,f=>f.ledger.orders.shift(),f=>f.ledger.orders[1].pipeline='PL000002']){const f=fixture();mutate(f);const r=f.report();assert.equal(r.episodes.length,0);assert.equal(r.quality.complete,false)}})
s.test('PnL mismatch, corporate actions, and mixed configuration block eligibility',()=>{for(const mutate of [f=>f.ledger.orders[1].realizedPnl=100,f=>f.ledger.adjustments.push({symbol:'700.HK',at:new Date(t+500).toISOString()}),f=>{f.facts.intents[2].digest='b'.repeat(64);f.facts.cycles[2].digest='b'.repeat(64)}]){const f=fixture();mutate(f);const r=f.report();assert.equal(r.episodes.length,0);assert.equal(r.quality.complete,false)}})
s.test('unknown and missing completed intent, orphan positions block data quality',()=>{const f=fixture();f.facts.intents.push({pipeline:p,ticketKey:'unresolved',state:'unknown'},{pipeline:p,ticketKey:'missing',state:'completed'});f.ledger.positions['9988.HK']={pipeline:p,quantity:10};const r=f.report();assert.equal(r.quality.unresolved,1);assert.equal(r.quality.incompleteCompletedIntents,1);assert.equal(r.quality.complete,false);assert.ok(r.excluded.some(e=>e.symbol==='9988.HK'))})
s.test('time split excludes crossing samples and never authorizes promotion',()=>{const r=fixture().report();let e=evaluateCohort(r,{digest,cutoff:new Date(t+1000).toISOString()});assert.equal(e.excludedBoundary,1);assert.equal(e.status,'insufficient-samples');assert.equal(e.promotionAllowed,false);assert.throws(()=>evaluateCohort(r,{digest,cutoff:'not-time'}));assert.throws(()=>evaluateCohort(r,{digest,cutoff:new Date(t).toISOString(),minSamples:1}));const episodes=Array.from({length:60},(_,i)=>({...r.episodes[0],openedAt:t+(i<30?-2:2)*86400000+i,closedAt:t+(i<30?-2:2)*86400000+i+1}));e=evaluateCohort({...r,episodes},{digest,cutoff:new Date(t).toISOString()});assert.equal(e.status,'exploratory-only');assert.equal(e.train.n,30);assert.equal(e.holdout.n,30);assert.equal(e.promotionAllowed,false)})
s.test('an unattributed close quarantines only its flat-to-flat segment', () => {
  const f = fixture()
  f.add('Buy', 10, 10, 0, 3000)
  f.add('Sell', 10, 10, -2, 4000)
  const unattributed = f.ledger.orders.at(-1)
  for (const key of ['ticketId', 'teamIntentKey']) delete unattributed[key]
  for (const key of ['intents', 'bindings', 'cycles']) f.facts[key].pop()
  f.add('Buy', 10, 10, 0, 5000)
  f.add('Sell', 10, 10, -2, 6000)
  const report = f.report()
  assert.deepEqual(report.episodes.map(episode => episode.orderIds), [['P1', 'P2', 'P3'], ['P6', 'P7']])
  assert.equal(report.excluded.length, 1)
  assert.equal(report.excluded[0].reason, 'UNVERIFIED_OR_MIXED_FILL')
  assert.equal(report.excluded[0].orderCount, 2)
})

s.test('registered sample hash ignores activity after the observation ends', () => {
  const day = 86400000
  const report = fixture().report()
  const cutoff = t + day, endAt = cutoff + 3 * day
  const at = (openedAt, closedAt) => ({ ...report.episodes[0], openedAt, closedAt })
  const evaluate = input => evaluateCohort(input, { digest, cutoff: new Date(cutoff).toISOString(), endAt })
  report.episodes.push(at(cutoff + day, endAt - 1))
  const first = evaluate(report)
  report.episodes.push(at(endAt + day, endAt + 2 * day))
  report.qualityIssues.push({ reason: 'UNRESOLVED_INTENT', digest, openedAt: endAt + day, blocking: true })
  assert.deepEqual(evaluate(report), first)
  report.qualityIssues.push({ reason: 'UNRESOLVED_INTENT', digest, openedAt: endAt - day, blocking: true })
  assert.equal(evaluate(report).status, 'data-quality-blocked')
})
const raw=(id,symbol,currency='HKD')=>({apiVersion:'team/v2',kind:'TradingTeam',metadata:{pipeline:id,generation:1},spec:{mode:'paper',pool:'short',currency,capital:60000,symbols:[symbol],schedule:{timezone:currency==='HKD'?'Asia/Hong_Kong':'America/New_York',everyMinutes:30,pilotUntil:'2027-01-31T16:00:00+08:00'},runtime:{requireCycle:true,leaseSeconds:300},risk:{maxOrderNotional:3000,maxDailyNotional:6000,maxOrdersPerDay:2,maxOrdersPerCycle:1,maxMarketDataAgeMs:60000,minThesisChars:4,minEvidence:1}}})
const pipe=r=>({id:r.metadata.pipeline,currency:r.spec.currency,pool:r.spec.pool,capital:{amount:r.spec.capital},symbols:r.spec.symbols,enabled:true,caps:{maxOrderNotional:3000,maxDailyNotional:6000,maxDailyOrders:2}})
s.test('batch plan validates separate currencies, never creates schedules',()=>{const specs=[raw(p,'700.HK'),raw('PL000002','AAPL.US','USD')],r=batchPlan(specs,specs.map(pipe),t);assert.equal(r.teams.length,2);assert.equal(r.nominalTotals.length,2);assert.equal(r.state,'blocked');assert.equal(r.writes,false);assert.equal(r.automatic,false);assert.equal(r.teams[0].state,'unverified')})
s.test('batch rejects duplicate, overlapping, expired, and non-cycle specs',()=>{const a=raw(p,'700.HK'),b=raw('PL000002','700.HK');assert.throws(()=>batchPlan([a,a],[pipe(a)],t));assert.throws(()=>batchPlan([a,b],[pipe(a),pipe(b)],t));assert.throws(()=>batchPlan([a],[pipe(a)],Date.parse('2028-01-01')));delete a.spec.runtime;assert.throws(()=>batchPlan([a],[pipe(a)],t))})
await s.run()

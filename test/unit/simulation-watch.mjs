import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createSimulationWatch, describeSimulationWatch } from '../../lib/simulation-watch.js'
const s = suite('simulation-watch')
function fixture() {
  const paperRef='a'.repeat(64)
  const d = { now:Date.parse('2026-12-14T01:29:45Z'), mode:'paper', epoch:0, localReads:0, brokerReads:0, paperRef,
    paper:{ state:{ orders:[{id:'P1',book:'paper',status:'New',quantity:5,filledQuantity:0,expiresAt:Date.parse('2026-12-14T01:30:00Z'),note:'private'},
      {book:'shadow',status:'New',expiresAt:1},{id:'P2',book:'paper',status:'Filled',filledQuantity:5}] } },
    intents:[{venue:'live',state:'unknown'}, {venue:'broker-paper',paperRef,state:'submitting',ticketId:'private'},
      {venue:'broker-paper',paperRef,state:'accepted',orderId:'private'},{venue:'broker-paper',state:'rejected'}] }
  const watch = createSimulationWatch({scope:()=>({mode:d.mode,epoch:d.epoch,paperRef:d.paperRef,localRef:d.localRef}), markets:['US','HK','HKD','invalid'],
    holidays:{HK:['2026-12-25']}, now:()=>d.now, localLedger:()=>{d.localReads++;return d.paper},brokerJournal:()=>{d.brokerReads++;return d.intents} })
  const sample = time => { if(time) d.now=Date.parse(time); watch.tick(); return watch.snapshot() }
  return {d,watch,sample}
}
s.test('15s passive heartbeat tracks opening, late orders, breaks, close and holidays without writes',()=>{
  const {d,watch,sample}=fixture(), before=structuredClone(d.paper)
  const hk = x=>x.sessions.find(s=>s.market==='HK').phase
  assert.equal(watch.snapshot(),null)
  const pre=sample();assert.equal(hk(pre),'pre');assert.equal(pre.pending,1);assert.equal(pre.overdue,0)
  assert.equal(sample().transitions.length,2)
  const open=sample('2026-12-14T01:30:00Z');assert.equal(hk(open),'open');assert.equal(open.overdue,1)
  assert.equal(open.transitions.length,3);assert.equal(open.gapAt,null)
  assert.equal(hk(sample('2026-12-14T04:05:00Z')),'break')
  assert.equal(hk(sample('2026-12-14T05:00:00Z')),'open')
  assert.equal(hk(sample('2026-12-14T08:01:00Z')),'post')
  assert.equal(hk(sample('2026-12-25T02:00:00Z')),'closed')
  assert.deepEqual(before,d.paper);assert.equal(d.brokerReads,0)
  assert.doesNotMatch(JSON.stringify(watch.snapshot()),/private/)
})
s.test('no retained local data across epoch or mode changes; no broker calls or live peeks',()=>{
  const {d,watch,sample}=fixture();sample();d.epoch++;assert.equal(watch.snapshot(),null)
  d.mode='broker-paper';const current=sample()
  assert.equal(current.unknown,1);assert.equal(current.pending,1);assert.equal(current.transitions.length,2)
  assert.doesNotMatch(JSON.stringify(current),/private|ledger/);assert.match(describeSimulationWatch(current),/不要重复提交/)
  d.mode='live';assert.equal(watch.snapshot(),null);assert.equal(sample(),null)
  assert.equal(d.localReads,1);assert.equal(d.brokerReads,1)
})
s.test('a new local ledger cannot inherit counts; read invalidation does not sample or cross into broker paper',()=>{
  const {d,watch,sample}=fixture()
  d.localRef='private-1';const first=sample()
  d.now+=1000;watch.invalidateLocal()
  const blocked=watch.snapshot()
  assert.deepEqual([blocked.at,blocked.unavailable,blocked.pending,blocked.transitions,d.localReads],[first.at,true,undefined,[],1])
  assert.equal(watch.tick(),true)
  d.localRef='private-2';assert.equal(watch.snapshot(),null)
  d.paper.state.orders=[]
  const fresh=sample()
  assert.equal(fresh.pending,0);assert.ok(fresh.transitions.every(t=>t.pending===0))
  assert.doesNotMatch(JSON.stringify(fresh),/private|localRef/)
  d.mode='broker-paper';const broker=sample();watch.invalidateLocal()
  assert.deepEqual(watch.snapshot(),broker)
})
s.test('missing or changed paper scope invalidates even a same-epoch sample and never reveals journal identities',()=>{
  const {d,watch,sample}=fixture(); d.mode='broker-paper'
  const a=sample();assert.equal(a.unverifiedPaperOrders,0)
  d.paperRef='b'.repeat(64);assert.equal(watch.snapshot(),null)
  const b=sample();assert.deepEqual([b.pending,b.unknown,b.unverifiedPaperOrders],[0,2,2])
  assert.ok(b.transitions.every(t=>t.unverifiedPaperOrders===2))
  assert.doesNotMatch(JSON.stringify(b),/private|paperRef|[ab]{64}/)
  assert.match(describeSimulationWatch(b),/其中 2 笔无法确认/)
  for(const invalid of [null,undefined,'bad','1'.repeat(63)]) {
    d.paperRef=invalid;assert.equal(watch.snapshot(),null)
    const item=sample();assert.equal(item.unavailable,true);assert.equal(item.pending,undefined)
    assert.deepEqual(item.transitions,[]);assert.match(describeSimulationWatch(item),/不能判断/)
  }
  assert.equal(d.brokerReads,2)
})
s.test('stale samples and invalid ledgers cannot give an all-clear or fabricate missed sessions',()=>{
  const {d,watch,sample}=fixture();sample();d.now+=7*3600000
  assert.equal(watch.snapshot().stale,true);assert.match(describeSimulationWatch(watch.snapshot()),/不能判断/)
  const after=sample();assert.equal(after.gapAt,d.now);assert.equal(after.transitions.length,4)
  assert.ok(!after.transitions.some(x=>x.phase==='open'))
  d.paper.loadProblem='private';const broken=sample();assert.equal(broken.unavailable,true);assert.equal(broken.pending,undefined)
  assert.doesNotMatch(JSON.stringify(broken),/private/)
  delete d.paper.loadProblem;d.paper.state.orders[0].expiresAt=null;assert.equal(sample().invalid,1)
  for(let i=0;i<40;i++){d.now+=3600000;sample()}
  assert.equal(watch.snapshot().transitions.length,32)
  d.now-=30000;assert.ok(watch.snapshot().stale);assert.equal(sample().transitions.length,2)
})
s.test('malformed and duplicate rows cannot masquerade as settled orders or inflate known pending counts',()=>{
  const {d,sample}=fixture(), [rest,,filled]=d.paper.state.orders
  for(const bad of [{status:'private'}, {status:null}, {status:'Filled',filledQuantity:0}, {id:' '},
    {status:'Cancelled',filledQuantity:-1},{status:'Expired',filledQuantity:'0'}, {status:'Rejected',filledQuantity:1},
    {status:'Cancelled',filledQuantity:0,partialAt:'2026-12-14T01:26:00Z'}, {id:' P2'}]) {
    d.paper.state.orders=[{...filled,...bad}]
    const w=sample()
    assert.deepEqual([w.invalid,w.pending,w.overdue],[1,0,0])
    assert.doesNotMatch(JSON.stringify(w)+describeSimulationWatch(w),/private/)
  }
  d.paper.state.orders=[rest,{...filled,id:rest.id},{...rest,id:'P3',quantity:1,filledQuantity:9},
    {...rest,id:'P3',book:'shadow'}, {...rest,id:'P4',quantity:0,expiresAt:null},
    {...filled,id:'P5',status:'Rejected',filledQuantity:undefined}]
  const before=structuredClone(d.paper), w=sample('2026-12-14T01:30:00Z')
  assert.deepEqual([w.invalid,w.pending,w.overdue],[3,1,1])
  assert.match(describeSimulationWatch(w),/不能确认/)
  assert.deepEqual(d.paper,before)
})
await s.run()

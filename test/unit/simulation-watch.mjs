import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createSimulationWatch, describeSimulationWatch } from '../../lib/simulation-watch.js'
const s = suite('simulation-watch')
function fixture() {
  const d = { now:Date.parse('2026-12-14T01:29:45Z'), mode:'paper', epoch:0, localReads:0, brokerReads:0,
    paper:{ state:{ orders:[{book:'paper',status:'New',expiresAt:Date.parse('2026-12-14T01:30:00Z'),note:'private'},
      {book:'shadow',status:'New',expiresAt:1},{book:'paper',status:'Filled'}] } },
    intents:[{venue:'live',state:'unknown'}, {venue:'broker-paper',state:'submitting',ticketId:'private'},
      {venue:'broker-paper',state:'accepted',orderId:'private'},{venue:'broker-paper',state:'rejected'}] }
  const watch = createSimulationWatch({scope:()=>({mode:d.mode,epoch:d.epoch}), markets:['US','HK','HKD','invalid'],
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
await s.run()

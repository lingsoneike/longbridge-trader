import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { suite } from './_harness.mjs'
import { createTeamPilot } from '../../lib/team/pilot.js'
import { normalizeTeamSpec } from '../../lib/team/spec.js'
import { openTeamStore } from '../../lib/team/store.js'
import { logicalSlot } from '../../lib/team/cycles.js'
const s=suite('team-runtime')
const NOW=Date.parse('2026-11-30T10:00:00+08:00')
const raw=()=>({apiVersion:'team/v2',kind:'TradingTeam',metadata:{pipeline:'PL000001',generation:1},spec:{mode:'paper',pool:'short',currency:'HKD',capital:60000,symbols:['700.HK'],schedule:{timezone:'Asia/Hong_Kong',everyMinutes:30,pilotUntil:'2026-12-02T16:00:00+08:00'},risk:{maxOrderNotional:3000,maxDailyNotional:6000,maxOrdersPerDay:2,maxOrdersPerCycle:1,maxMarketDataAgeMs:60000,minThesisChars:4,minEvidence:1},runtime:{requireCycle:true,leaseSeconds:300}}})
const pipeline={id:'PL000001',currency:'HKD',pool:'short',capital:{amount:60000},symbols:['700.HK'],enabled:true,crewRequired:true,caps:{maxOrderNotional:3000,maxDailyNotional:6000,maxDailyOrders:3}}
const crew={id:'CR000001',enabled:true,token:'NOT_FOR_CONTEXT'}
const actual={current:pipeline,others:[pipeline],crew,mode:'paper',pendingOrders:false}
const ticket=(id='T1')=>({id,createdAt:NOW,thesis:'test thesis',evidence:{evidenceIds:['E1']}})
const setup=()=>{let time=NOW;const file=join(s.dir(),'teams.sqlite'),cfg=raw(),spec=normalizeTeamSpec(cfg),p=spec.pipeline;const pilot=createTeamPilot({rawSpecs:[cfg],file,now:()=>time});pilot.activate(p,spec.digest,actual);const action=(a,fence,override={})=>pilot.cycleAction(a,p,{fence,actual,paperState:{positions:{'700.HK':{pipeline:p,quantity:2,avgCost:412,secret:'hidden'},'9988.HK':{pipeline:'other',quantity:99,avgCost:1}}},...override});const reserve=t=>pilot.reserve({pipeline:p,current:pipeline,others:[pipeline],order:{symbol:'700.HK',orderType:'MO',side:'Buy',quantity:2},quote:{lastDone:412,timestamp:time},ticket:t,crew,mode:'paper',paperState:{positions:{},shorts:{}}});return {file,cfg,spec,p,pilot,action,reserve,advance:ms=>time+=ms,clock:()=>time}}
s.test('required cycle blocks proposals and execution without a live lease; context excludes credentials and other positions',()=>{const x=setup();try{assert.throws(()=>x.pilot.proposalCycle(x.p),/TEAM_CYCLE/);assert.throws(()=>x.reserve(ticket()),/TEAM_CYCLE/);const {cycle,context}=x.action('start');assert.equal(cycle.fence,1);assert.equal(context.positions.length,1);assert.ok(!JSON.stringify(context).includes('hidden'));assert.ok(!JSON.stringify(context).includes('NOT_FOR_CONTEXT'));assert.throws(()=>x.action('start'),/TEAM_CYCLE_BUSY/);assert.equal(x.pilot.proposalCycle(x.p),cycle.fence);assert.throws(()=>x.reserve(ticket()),/TEAM_STALE_TICKET/);x.pilot.bindTicket(x.p,cycle.fence,ticket());const key=x.reserve(ticket());x.pilot.finish(key,'completed','P1');const done=x.action('finish',cycle.fence);assert.equal(done.cycle.reason,'intents-recorded');assert.equal(done.context.remaining.cycleOrders,0);const read=openTeamStore(x.file,{readOnly:true});try{assert.equal(read.cycleReport(x.p)[0].tickets[0].orderId,'P1')}finally{read.close()};assert.throws(()=>x.action('start'),/TEAM_CYCLE_DUPLICATE/)}finally{x.pilot.close()}})
s.test('renewal is fenced and cannot extend past the slot; expired lease blocks and supervisor pauses',()=>{const x=setup();try{const c=x.action('start').cycle;x.advance(120000);assert.throws(()=>x.action('heartbeat',c.fence+1),/TEAM_CYCLE/);const r=x.action('heartbeat',c.fence).cycle;assert.equal(r.leaseUntil,x.clock()+300000);x.advance(300000);assert.throws(()=>x.action('heartbeat',c.fence),/TEAM_CYCLE/);assert.throws(()=>x.pilot.proposalCycle(x.p),/TEAM_CYCLE/);assert.deepEqual(x.pilot.supervise(()=>actual)[0].reasons,['CYCLE_EXPIRED']);assert.equal(x.pilot.list()[0].status,'paused');assert.equal(x.pilot.list()[0].cycle.state,'failed')}finally{x.pilot.close()}})
s.test('old cycle ticket cannot be rebound or reserved in a new slot; no-intent cycle is retained',()=>{const x=setup();try{const c=x.action('start').cycle;x.pilot.bindTicket(x.p,c.fence,ticket());assert.equal(x.action('finish',c.fence).cycle.reason,'no-intent');x.advance(1800000);const next=x.action('start').cycle;assert.ok(next.fence>c.fence);assert.throws(()=>x.pilot.assertTicket(x.p,ticket()),/TEAM_STALE_TICKET/);assert.throws(()=>x.pilot.bindTicket(x.p,c.fence,ticket('T2')),/TEAM_CYCLE/);assert.throws(()=>x.reserve(ticket()),/TEAM_STALE_TICKET/)}finally{x.pilot.close()}})
s.test('restart invalidates a running cycle and never automatically reopens',()=>{const x=setup();x.action('start');x.pilot.close();const y=createTeamPilot({rawSpecs:[x.cfg],file:x.file,now:x.clock});try{assert.equal(y.list()[0].status,'paused');assert.equal(y.list()[0].cycle.reason,'plugin-restart');y.activate(x.p,x.spec.digest,actual);assert.throws(()=>y.cycleAction('start',x.p,{actual}),/TEAM_CYCLE_DUPLICATE/)}finally{y.close()}})
s.test('deployment diagnosis is truthful and drift triggers pause; no schedule claim',()=>{const x=setup();try{assert.equal(x.pilot.inspect(x.p,actual).schedule.state,'unverified');const bad={...actual,current:{...pipeline,enabled:false}};assert.deepEqual(x.pilot.inspect(x.p,bad).blockers,['PIPELINE_DRIFT']);x.action('start');x.pilot.supervise(()=>bad);assert.equal(x.pilot.list()[0].status,'paused');assert.equal(x.pilot.list()[0].cycle.reason,'PIPELINE_DRIFT')}finally{x.pilot.close()}})
s.test('slot boundaries respect lunch and lease end; no cross-slot extension',()=>{const spec=normalizeTeamSpec(raw());const near=Date.parse('2026-11-30T11:59:45+08:00');assert.equal(logicalSlot(spec,near).endAt,Date.parse('2026-11-30T12:00:00+08:00'));assert.throws(()=>logicalSlot(spec,near+60000),/TEAM_SESSION/);assert.throws(()=>logicalSlot(spec,NOW,{HK:['2026-11-30']}),/TEAM_SESSION/);const x=setup();try{x.advance(29*60000+59000);const c=x.action('start').cycle;assert.equal(c.leaseUntil,NOW+30*60000)}finally{x.pilot.close()}})
s.test('separate SQLite handles cannot open duplicate cycle',()=>{const x=setup();try{const a=openTeamStore(x.file),b=openTeamStore(x.file);try{const slot=logicalSlot(x.spec,NOW);a.cycles.start(x.spec,slot,NOW);assert.throws(()=>b.cycles.start(x.spec,slot,NOW),/TEAM_CYCLE_BUSY/)}finally{a.close();b.close()}}finally{x.pilot.close()}})
s.test('Pilot database migrates without erasing an unresolved intent',()=>{
  const file=join(s.dir(),'migration.sqlite'),cfg=raw();delete cfg.spec.runtime
  const spec=normalizeTeamSpec(cfg),old=openTeamStore(file);old.register(spec,NOW);old.activate(spec,spec.digest,NOW);old.reserve(spec,{ticketKey:'legacy',day:'2026-11-30',slot:'legacy-slot',cents:500,now:NOW});old.close()
  const db=new DatabaseSync(file);db.exec('DROP TABLE cycle_tickets; DROP TABLE team_cycles;');db.close()
  const read=openTeamStore(file,{readOnly:true});try{assert.equal(read.status(spec.pipeline).cycle,null);assert.equal(read.status(spec.pipeline).unresolved,1)}finally{read.close()}
  const next=openTeamStore(file);try{assert.equal(next.get(spec.pipeline).digest,spec.digest);assert.equal(next.status(spec.pipeline).unresolved,1);assert.equal(next.status(spec.pipeline).recent[0].ticketKey,'legacy');assert.ok(next.cycles)}finally{next.close()}
})
s.test('legacy unique-slot migration keeps intents, ticket bindings and AUTOINCREMENT watermark',()=>{
  const x=setup();const cycle=x.action('start').cycle
  x.pilot.bindTicket(x.p,cycle.fence,ticket())
  const key=x.reserve(ticket());x.pilot.finish(key,'completed','old-order')
  x.action('finish',cycle.fence);x.pilot.close()
  const db=new DatabaseSync(x.file)
  db.exec(`CREATE TABLE legacy_cycles (fence INTEGER PRIMARY KEY AUTOINCREMENT,pipeline TEXT NOT NULL,slot TEXT NOT NULL,digest TEXT NOT NULL,state TEXT NOT NULL,startedAt INTEGER NOT NULL,leaseUntil INTEGER NOT NULL,endAt INTEGER NOT NULL,finishedAt INTEGER,reason TEXT,UNIQUE(pipeline,slot));
    INSERT INTO legacy_cycles SELECT * FROM team_cycles; DROP TABLE team_cycles; ALTER TABLE legacy_cycles RENAME TO team_cycles;
    UPDATE sqlite_sequence SET seq=99 WHERE name='team_cycles';`);db.close()
  const before=openTeamStore(x.file,{readOnly:true});const original=before.cycleReport(x.p);before.close()
  const next=openTeamStore(x.file)
  try {
    assert.deepEqual(next.cycleReport(x.p),original)
    assert.equal(next.executionFacts(x.p)[0].orderId,'old-order')
    const when=NOW+1800000, slot=logicalSlot(x.spec,when)
    const dailyNotional=next.executionFacts(x.p)[0].cents/100
    const first=next.cycles.start(x.spec,slot,when)
    assert.equal(first.fence,100)
    const resumed=next.cycles.resume(x.spec,slot,first.fence,when+300000,()=>{})
    assert.equal(resumed.fence,101)
    assert.equal(resumed.slot,first.slot)
    assert.deepEqual(next.usage(x.p,slot.day,slot.id),{dailyOrders:1,dailyNotional,cycleOrders:0})
    assert.equal(next.cycleReport(x.p)[1].reason,'CYCLE_EXPIRED')
  } finally {next.close()}
})
s.test('manual pause or a rejected intent never permits same-slot resume',()=>{
  const x=setup()
  try {
    const first=x.action('start').cycle
    x.advance(300000)
    x.pilot.supervise(()=>actual)
    x.pilot.pause(x.p)
    assert.throws(()=>x.action('resume',first.fence),/TEAM_CYCLE_RESUME/)
    x.advance(1500000)
    x.pilot.activate(x.p,x.spec.digest,actual)
    const second=x.action('start').cycle
    const t=ticket('T2');x.pilot.bindTicket(x.p,second.fence,t)
    const key=x.reserve(t);x.pilot.finish(key,'rejected')
    x.advance(300000)
    assert.throws(()=>x.action('resume',second.fence),/TEAM_CYCLE_NOT_EMPTY/)
  } finally {x.pilot.close()}
})
await s.run()

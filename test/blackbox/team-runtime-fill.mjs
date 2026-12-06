// Real tool/HTTP path with fake quote SDK, local paper ledger only.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { suite } from '../unit/_harness.mjs'
import { boot,home,cleanup,gate } from './_env.mjs'
import { fakeToken,installFakeBroker } from './_fake.mjs'
import { normalizeTeamSpec } from '../../lib/team/spec.js'
const originalNow=Date.now
let time=Date.parse('2026-11-30T10:00:00+08:00')
Date.now=()=>time
const fake=installFakeBroker({now:()=>time})
const credentialsFile=join(home(),'fake-quotes.json')
writeFileSync(credentialsFile,JSON.stringify({appKey:'fake-key',appSecret:'fake-secret',accessToken:fakeToken('live')}))
const raw={apiVersion:'team/v2',kind:'TradingTeam',metadata:{pipeline:'PL000001',generation:1},spec:{mode:'paper',pool:'short',currency:'HKD',capital:60000,symbols:['9988.HK'],schedule:{timezone:'Asia/Hong_Kong',everyMinutes:30,pilotUntil:'2026-12-02T16:00:00+08:00'},runtime:{requireCycle:true,leaseSeconds:300},risk:{maxOrderNotional:10000,maxDailyNotional:20000,maxOrdersPerDay:2,maxOrdersPerCycle:1,maxMarketDataAgeMs:60000,minThesisChars:40,minEvidence:1}}}
const spec=normalizeTeamSpec(raw), app=await boot({
  mode:'paper',paperOnly:true,toolExposure:'custom',toolsets:{intel:true,trade:true},
  credentialsFile,stateFile:join(home(),'runtime-fill-state.json'),teamPilotSpecs:[raw],useCli:false,publicQuotes:false,verifyEvidence:false,watchdogEnabled:false,
})
const s=suite('blackbox-team-runtime-fill')
const action=async body=>{const res=await app.call('/api/longbridge-trader/action',{method:'POST',body});assert.equal(res.status,200,res.text);return res.json.data}
const tool=(name,args)=>app.tools.get(name).execute(args,{})
let crew
s.test('only intel/trade groups are registered in the local paper fixture',async()=>{
  assert.deepEqual([...app.tools.keys()].sort(),[
    'lb_cancel_order','lb_evidence','lb_execute_ticket','lb_forecast','lb_guard',
    'lb_learn','lb_outlook','lb_propose','lb_rebalance','lb_review',
  ])
  const response=await app.call('/api/longbridge-trader/snapshot')
  assert.equal(response.status,200,response.text)
  assert.equal(response.json.data.mode,'paper')
})
s.test('propose/review/local paper fill is cycle-bound; broker submit is never called',async()=>{
  await action({action:'pipeline-create',pipeline:{name:'pilot',theme:'pilot',pool:'short',capital:60000,currency:'HKD',symbols:['9988.HK'],markets:['HK']}})
  const opened=await action({action:'crew-open',pipeline:spec.pipeline});crew=opened.brief.match(/crew="([A-F0-9]+)"/)?.[1];assert.ok(crew)
  await action({action:'team-pilot-activate',pipeline:spec.pipeline,confirm:'ACTIVATE_PAPER',digest:spec.digest})
  const cycle=(await action({action:'team-cycle-start',pipeline:spec.pipeline,digest:spec.digest})).cycle
  await tool('lb_evidence',{action:'add',symbol:'9988.HK',crew,url:'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1120/2026112000001.pdf',title:'测试用公司公告',summary:'测试资料',direction:'bullish',publishedAt:new Date(time).toISOString()})
  const proposed={role:'short',pipeline:spec.pipeline,symbol:'9988.HK',side:'buy',quantity:100,orderType:'MO',thesis:'本测试使用固定的假行情和虚构公告，仅验证本地模拟买入、票据去重和归属记录，不表示对真实行情有任何判断。',clientRequestId:'fixture-opening-slot',confidence:0.8,evidenceIds:['E000001'],targetPrice:100,stopPrice:84}
  await assert.rejects(()=>tool('lb_propose',proposed),/CREW_REQUIRED/)
  const propose=await tool('lb_propose',{...proposed,crew})
  const ticketId=String(propose).match(/提案 (T\d+) 已创建/)?.[1];assert.ok(ticketId,String(propose))
  const repeated=await tool('lb_propose',{...proposed,crew})
  assert.match(String(repeated),/重复请求/)
  assert.ok(String(repeated).includes(ticketId))
  await tool('lb_review',{ticketId,crew})
  await assert.rejects(()=>tool('lb_execute_ticket',{ticketId}),/CREW_REQUIRED/)
  const filled=await tool('lb_execute_ticket',{ticketId,crew});assert.match(String(filled),/模拟/)
  assert.equal(fake.state.submitted.length,0)
  const snapshot=await app.call('/api/longbridge-trader/snapshot');assert.equal(snapshot.status,200,snapshot.text);assert.equal(snapshot.json.data.teamPilots[0].unresolved,0);assert.ok(snapshot.json.data.account.positions.some(row=>row.symbol==='9988.HK'&&Number(row.quantity)===100))
  const done=await action({action:'team-cycle-finish',pipeline:spec.pipeline,fence:cycle.fence});assert.equal(done.cycle.reason,'intents-recorded')
  await assert.rejects(()=>tool('lb_execute_ticket',{ticketId,crew}),/ALREADY_USED|已经执行|TEAM_CYCLE/)
})
s.test('a still-valid reviewed ticket cannot be executed in a later slot',async()=>{
  time=Date.parse('2026-11-30T10:59:00+08:00')
  const c=(await action({action:'team-cycle-start',pipeline:spec.pipeline,digest:spec.digest})).cycle
  const proposal=await tool('lb_propose',{role:'short',pipeline:spec.pipeline,crew,symbol:'9988.HK',side:'sell',quantity:100,orderType:'MO',thesis:'本测试使用固定的假行情和虚构公告，仅验证上一轮中尚未过期的已审核票据不能在后续轮次触发模拟成交。',confidence:0.8,evidenceIds:['E000001'],targetPrice:80,stopPrice:95})
  const ticketId=String(proposal).match(/提案 (T\d+) 已创建/)?.[1];assert.ok(ticketId,String(proposal));await tool('lb_review',{ticketId,crew})
  await action({action:'team-cycle-finish',pipeline:spec.pipeline,fence:c.fence})
  time+=60000
  await action({action:'team-cycle-start',pipeline:spec.pipeline,digest:spec.digest})
  await assert.rejects(()=>tool('lb_execute_ticket',{ticketId,crew}),/TEAM_STALE_TICKET/)
  assert.equal(fake.state.submitted.length,0)
})
s.test('real local paper round-trip is joined to two distinct cycles; admitted report is read-only',async()=>{
  // Finish the 11:00 no-intent cycle; move beyond the old ticket TTL.
  const oldSnap=await app.call('/api/longbridge-trader/snapshot');await action({action:'team-cycle-finish',pipeline:spec.pipeline,fence:oldSnap.json.data.teamPilots[0].cycle.fence});time=Date.parse('2026-11-30T13:00:00+08:00');await action({action:'team-cycle-start',pipeline:spec.pipeline,digest:spec.digest})
  const proposal=await tool('lb_propose',{role:'short',pipeline:spec.pipeline,crew,symbol:'9988.HK',side:'sell',quantity:100,orderType:'MO',thesis:'本测试使用固定的假行情和虚构公告，仅验证新轮次的新票据可以平掉之前的模拟仓位，并能正确关联学习样本。',confidence:0.8,evidenceIds:['E000001'],targetPrice:80,stopPrice:95})
  const ticketId=String(proposal).match(/提案 (T\d+) 已创建/)?.[1];assert.ok(ticketId,String(proposal))
  await tool('lb_review',{ticketId,crew});assert.match(String(await tool('lb_execute_ticket',{ticketId,crew})),/模拟/)
  const snap=await app.call('/api/longbridge-trader/snapshot');const fence=snap.json.data.teamPilots[0].cycle.fence;assert.deepEqual(snap.json.data.account.positions,[])
  await action({action:'team-cycle-finish',pipeline:spec.pipeline,fence})
  const report=await action({action:'team-learn-report',pipeline:spec.pipeline});assert.equal(report.episodes.length,1,JSON.stringify(report));assert.equal(report.episodes[0].cycleIds.length,2);assert.equal(report.quality.complete,true);assert.equal(report.open.length,0);assert.ok(report.episodes[0].fees>0);assert.equal(fake.state.submitted.length,0);assert.ok(!JSON.stringify(report).includes(crew))
  gate.admitted=false;try{const response=await app.call('/api/longbridge-trader/action',{method:'POST',body:{action:'team-learn-report',pipeline:spec.pipeline}});assert.notEqual(response.status,200)}finally{gate.admitted=true}
})
s.test('paused team rejects even an otherwise valid proposal in a fresh slot',async()=>{
  assert.equal((await action({action:'team-pilot-pause',pipeline:spec.pipeline})).status,'paused')
  time=Date.parse('2026-11-30T13:30:00+08:00')
  const args={role:'short',pipeline:spec.pipeline,crew,symbol:'9988.HK',side:'buy',quantity:100,orderType:'MO',thesis:'本测试使用固定的假行情和虚构公告，仅验证操作员暂停之后，即使下个时隙有合格证据也不能再次产生提案。',confidence:0.8,evidenceIds:['E000001']}
  await assert.rejects(()=>tool('lb_propose',args),/TEAM_PAUSED/)
  const snapshot=await app.call('/api/longbridge-trader/snapshot')
  assert.equal(snapshot.status,200,snapshot.text)
  assert.equal(snapshot.json.data.teamPilots[0].status,'paused')
  assert.equal(snapshot.json.data.teamPilots[0].unresolved,0)
  assert.deepEqual(snapshot.json.data.account.positions,[])
  assert.equal(fake.state.submitted.length,0)
})
try{await s.run()}finally{await app.stop();await app.close();fake.restore();Date.now=originalNow;cleanup()}

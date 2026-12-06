// Actual authenticated management routes; fake host admission, no broker.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot,home,cleanup,gate } from './_env.mjs'
import { normalizeTeamSpec } from '../../lib/team/spec.js'
import { normalizePortfolioPolicy } from '../../lib/team/portfolio.js'
const now=Date.parse('2026-11-30T10:00:00+08:00')
const raw={apiVersion:'team/v2',kind:'TradingTeam',metadata:{pipeline:'PL000001',generation:1},spec:{mode:'paper',pool:'short',currency:'HKD',capital:60000,symbols:['700.HK'],schedule:{timezone:'Asia/Hong_Kong',everyMinutes:30,pilotUntil:'2027-01-31T16:00:00+08:00'},runtime:{requireCycle:true,leaseSeconds:300},risk:{maxOrderNotional:3000,maxDailyNotional:6000,maxOrdersPerDay:2,maxOrdersPerCycle:1,maxMarketDataAgeMs:60000,minThesisChars:4,minEvidence:1}}}
const second=structuredClone(raw);second.metadata.pipeline='PL000002';second.spec.symbols=['9988.HK'];const specs=[raw,second].map(normalizeTeamSpec)
const rawPolicy={generation:1,maxActiveTeams:2,maxConcurrentCycles:1,currencies:{HKD:{maxConfiguredCapital:120000,maxDailyNotional:6000,maxDailyOrders:3}}},policy=normalizePortfolioPolicy(rawPolicy)
const app=await boot({mode:'paper',testNow:now,stateFile:join(home(),'portfolio-state.json'),teamPilotSpecs:[raw,second],teamPortfolioPolicy:rawPolicy,useCli:false,publicQuotes:false,verifyEvidence:false}),s=suite('blackbox-team-portfolio')
const action=body=>app.call('/api/longbridge-trader/action',{method:'POST',body})
const ok=async body=>{const r=await action(body);assert.equal(r.status,200,r.text);return r.json.data}
s.test('actual panel enforces explicit approval and concurrent cycle limits for two managed teams',async()=>{
  for(const spec of specs){await ok({action:'pipeline-create',pipeline:{name:'pilot-'+spec.pipeline,theme:'pilot',pool:'short',capital:60000,currency:'HKD',symbols:spec.symbols,markets:['HK']}});await ok({action:'crew-open',pipeline:spec.pipeline})}
  const activation=spec=>({action:'team-pilot-activate',pipeline:spec.pipeline,digest:spec.digest,confirm:'ACTIVATE_PAPER'}),approval={action:'team-portfolio-approve',digest:policy.digest,confirm:'APPROVE_LOCAL_PAPER_PORTFOLIO'}
  assert.notEqual((await action(activation(specs[0]))).status,200)
  gate.admitted=false;try{assert.notEqual((await action(approval)).status,200)}finally{gate.admitted=true}
  assert.notEqual((await action({...approval,digest:'wrong'})).status,200);assert.equal((await ok(approval)).status,'approved')
  for(const spec of specs)await ok(activation(spec))
  const start=spec=>({action:'team-cycle-start',pipeline:spec.pipeline,digest:spec.digest})
  const c=(await ok(start(specs[0]))).cycle;assert.notEqual((await action(start(specs[1]))).status,200)
  await ok({action:'team-cycle-finish',pipeline:specs[0].pipeline,fence:c.fence});await ok(start(specs[1]))
  const snapshot=await app.call('/api/longbridge-trader/snapshot');assert.equal(snapshot.json.data.teamPortfolio.active,2);assert.equal(snapshot.json.data.teamPortfolio.running,1)
})
s.test('experiment registration uses admitted panel and cannot evaluate early or publish',async()=>{
  const input={action:'team-experiment-register',pipeline:specs[0].pipeline,label:'Observation only',digest:specs[0].digest,cutoff:new Date(now+86400000).toISOString(),endAt:new Date(now+4*86400000).toISOString(),confirm:'REGISTER_OBSERVATION_ONLY'}
  gate.admitted=false;try{assert.notEqual((await action(input)).status,200)}finally{gate.admitted=true}
  assert.notEqual((await action({...input,confirm:'wrong'})).status,200);const e=await ok(input);assert.equal(e.promotionAllowed,false)
  const rows=await ok({action:'team-experiment-list',pipeline:specs[0].pipeline});assert.equal(rows[0].id,e.id)
  assert.notEqual((await action({action:'team-experiment-evaluate',pipeline:specs[0].pipeline,id:e.id})).status,200)
  assert.notEqual((await action({action:'team-experiment-promote',pipeline:specs[0].pipeline,id:e.id})).status,200)
})
try{await s.run()}finally{await app.stop();await app.close();cleanup()}

// End-to-end management and refusal contracts using the real registered tools
// and admitted HTTP panel. No broker connection or real credentials.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot,home,cleanup,gate } from './_env.mjs'
import { normalizeTeamSpec } from '../../lib/team/spec.js'
const now=Date.parse('2026-11-30T10:00:00+08:00')
const raw={apiVersion:'team/v2',kind:'TradingTeam',metadata:{pipeline:'PL000001',generation:1},spec:{mode:'paper',pool:'short',currency:'HKD',capital:60000,symbols:['700.HK'],schedule:{timezone:'Asia/Hong_Kong',everyMinutes:30,pilotUntil:'2026-12-02T16:00:00+08:00'},risk:{maxOrderNotional:10000,maxDailyNotional:20000,maxOrdersPerDay:2,maxOrdersPerCycle:1,maxMarketDataAgeMs:60000,minThesisChars:4,minEvidence:1}}}
const spec=normalizeTeamSpec(raw), app=await boot({mode:'paper',testNow:now,stateFile:join(home(),'pilot-state.json'),teamPilotSpecs:[raw],useCli:false,publicQuotes:false,verifyEvidence:false})
const s=suite('blackbox-team-pilot')
const action=body=>app.call('/api/longbridge-trader/action',{method:'POST',body})
const tool=(name,args)=>app.tools.get(name).execute(args,{})
let crewToken
s.test('managed pipeline creation uses panel; tools cannot open a new crew',async()=>{const res=await action({action:'pipeline-create',pipeline:{name:'pilot',theme:'pilot',pool:'short',capital:60000,currency:'HKD',symbols:['700.HK'],markets:['HK']}});assert.equal(res.status,200,res.text);assert.equal(res.json.data.pipeline.id,spec.pipeline);await assert.rejects(()=>tool('lb_crew',{action:'open',pipeline:spec.pipeline}),/HUMAN_ONLY/);const opened=await action({action:'crew-open',pipeline:spec.pipeline});assert.equal(opened.status,200,opened.text);crewToken=opened.json.data.brief.match(/crew="([A-F0-9]+)"/)?.[1];assert.ok(crewToken)})
s.test('paused proposal blocked; unadmitted activation refused; digest checked',async()=>{const args={role:'short',pipeline:spec.pipeline,crew:crewToken,symbol:'700.HK',side:'buy',quantity:100,orderType:'MO',thesis:'测试理由',confidence:0.8};await assert.rejects(()=>tool('lb_propose',args),/TEAM_PAUSED/);gate.admitted=false;try{const denied=await action({action:'team-pilot-activate',pipeline:spec.pipeline,confirm:'ACTIVATE_PAPER',digest:spec.digest});assert.notEqual(denied.status,200)}finally{gate.admitted=true}const wrong=await action({action:'team-pilot-activate',pipeline:spec.pipeline,confirm:'ACTIVATE_PAPER',digest:'wrong'});assert.notEqual(wrong.status,200);const active=await action({action:'team-pilot-activate',pipeline:spec.pipeline,confirm:'ACTIVATE_PAPER',digest:spec.digest});assert.equal(active.status,200,active.text);assert.equal(active.json.data.status,'active')})
s.test('pause survives panel snapshot; learning mutation denied',async()=>{const paused=await action({action:'team-pilot-pause',pipeline:spec.pipeline});assert.equal(paused.status,200,paused.text);assert.equal(paused.json.data.status,'paused');await assert.rejects(()=>tool('lb_learn',{action:'apply'}),/HUMAN_ONLY/);const snapshot=await app.call('/api/longbridge-trader/snapshot');assert.equal(snapshot.status,200,snapshot.text);assert.equal(snapshot.json.data.teamPilots[0].status,'paused')})
try{await s.run()}finally{await app.stop();await app.close();cleanup()}

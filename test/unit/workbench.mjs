// Pure snapshot projection and read-only inbox contracts. No browser or broker.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { suite } from './_harness.mjs'
const s = suite('workbench')
const read = file => readFileSync(new URL('../../'+file, import.meta.url), 'utf8')
const modules = new Map()
for (const name of ['core/locale','core/format','core/taskState','components/ReviewInbox','components/PeriodReport']) {
  new Function('define',read(`ui/${name}.js`))((key,deps,factory)=>modules.set(key, factory(...deps.map(dep=>modules.get(dep)))))
}
const { project, uncertain, cost } = modules.get('core/taskState')
const { readCounts } = modules.get('components/ReviewInbox')
const pipeline = 'PL000001'
const data = {mode:'paper',pipelines:[{id:pipeline,enabled:true}],account:{cash:[{amount:1000,currency:'USD'}]}}
const ticket = {id:'T000001',symbol:'700.HK',quantity:100,side:'Buy',status:'proposed',expiresAt:200,confirmCode:'private'}
const bound = {...ticket,pipeline,price:200,orderType:'LO',currency:'HKD'}
const pilot = {pipeline,status:'active',cycle:{state:'running',leaseUntil:200},cycleWindow:{state:'running'},operatorTickets:[ticket]}
const run = {state:'running',roles:[{state:'done',output:'private'},{state:'running'}]}
const options = {now:100}
s.test('no historical activity: an enabled plan is not an active task',()=>{
  assert.deepEqual([project(data).first,project(data).count,project(data).established],[null,0,false])
  assert.equal(project({...data,account:{positions:[{}]}}).established,true)
  assert.equal(project({...data,orders:{counts:{open:1}}}).first.kind,'open')
})
s.test('progress only from actual roles, never a report body or an assumed percent',()=>{
  const get=state=>project({...data,teamCollaboration:{[pipeline]:{run:{...run,state}}}})
  const model=get('running')
  assert.deepEqual([model.count,model.first.finished,model.first.total],[1,1,2])
  assert.doesNotMatch(JSON.stringify(model),/private/)
  assert.equal(get('failed').first.kind,'failed');assert.equal(get('done').first.kind,'done');assert.equal(get('cancelled').count,0)
})
s.test('focus routes a valid local team suggestion by plan; no expired cycle or wrong venue',()=>{
  const local={...data,tickets:[ticket],teamPilots:[pilot]}
  assert.equal(project(local,options).first.topic,'pilots')
  assert.doesNotMatch(JSON.stringify(project(local,options)),/private|confirmCode|operatorTickets/)
  assert.equal(project(local,options).first.pipeline,pipeline)
  assert.equal(project(local,{now:200}).count,0)
  assert.equal(project(local,{now:200}).tickets.length,0)
  assert.equal(project({...local,mode:'broker-paper'},options).first.topic,'proposals')
  assert.equal(project({...local,teamPilots:[{...pilot,cycleWindow:{state:'resumable'}}]},options).count,0)
})
s.test('estimate only for known limit terms and active venue; never expose a confirmation code',()=>{
  const input={...data,tickets:[ticket],localPaperOperatorTickets:[bound]}
  const result=project(input,options)
  assert.deepEqual(result.first.ticket.cost,{value:20000,currency:'HKD'})
  assert.doesNotMatch(JSON.stringify(result),/private|confirmCode/)
  for(const delta of [{orderType:'MO'},{currency:undefined},{quantity:-1},{price:Infinity},{price:0}]) assert.equal(cost({...bound,...delta}),null)
  assert.equal(project({...input,mode:'broker-paper',brokerPaperReadOnly:true,brokerPaperOperatorTickets:[bound]},options).first.ticket.cost,null)
})
s.test('stale data and unknown orders outrank requests and suggestions; no retry action',()=>{
  for (const change of [{orders:{rows:[{unknown:true}]}},{reconcile:{unknown:1}},{reconcile:{unresolved:['x']}},{teamPilots:[{unresolved:1}]},{tickets:[{status:'unconfirmed'}]}]) {
    const input={...data,tickets:[ticket],...change}
    assert.equal(uncertain(input),true)
    const opts={...options,request:{topic:'pairing',id:'R'}}
    assert.equal(project(input,opts).first.topic,'orders')
    assert.deepEqual(project(input,{...opts,stale:true}).tasks.map(x=>x.kind),['stale','unknown'])
  }
})
s.test('personal inbox counts only selected plan; mismatched scope and failed reads are not zero',async()=>{
  const calls=[]
  const operator={onAgentPaperPairing:async name=>{calls.push(name);return {pending:[{pipelineId:pipeline},{pipelineId:'PL000002'}]}},onKnowledgeAction:async()=>{throw Error('private')},onResearchDraftAction:async()=>({pipeline:'PL000002',mode:'broker-paper',drafts:[]})}
  const p={data:{...data,mode:'broker-paper',agentPaperPairingAvailable:true,brokerPaperPipelines:[{id:pipeline}],researchDraftPipelines:[pipeline],modeOptions:[{mode:'live',code:'PAPER_ONLY'}]},operator}
  const rows=await readCounts(p,pipeline)
  assert.deepEqual(rows.map(row=>row.count),[2,1,1,null,null]);assert.doesNotMatch(JSON.stringify(rows),/private|PL000/)
  assert.ok(calls.every(name=>name.endsWith('-list')))
  operator.onResearchDraftAction=async()=>({pipeline,mode:'broker-paper',drafts:[{}],more:true})
  assert.equal((await readCounts(p,pipeline)).find(row=>row.topic==='research').more,true)
})
s.test('passive checks signal late or uncertain orders only for the current simulator',()=>{
  const model=(mode,watch)=>project({...data,mode,simulationWatch:{at:100,...watch}},options).first?.kind
  assert.equal(model('paper',{mode:'paper',at:-60000}),'watchStale')
  assert.equal(model('paper',{mode:'paper',invalid:2}),'watchIssue')
  assert.equal(model('paper',{mode:'paper',overdue:1}),'overdue')
  assert.equal(model('paper',{mode:'paper',stale:true,overdue:1}),'watchStale')
  assert.equal(model('broker-paper',{mode:'paper',overdue:1}),undefined)
  assert.equal(model('broker-paper',{mode:'broker-paper',unknown:1}),'unknown')
  assert.equal(model('live',{mode:'broker-paper',unknown:1}),undefined)
})
s.test('one-shot timer work is not inferred from team enablement, a slot, or a pilot',()=>{
  const row={pipeline,schedule:{state:'dispatching',slotMs:92,token:'private'},pilot:'registered',thesis:'private'}
  const input={...data,generatedAt:new Date(97).toISOString(),teamActivity:{mode:'paper',rows:[row]}}
  const live=project(input,options)
  assert.deepEqual([live.count,live.first.kind,live.first.pipeline],[1,'timed',pipeline])
  assert.doesNotMatch(JSON.stringify(live),/private/)
  for(const change of [{mode:'broker-paper'},{mode:'live'},{generatedAt:null},{pipelines:[]},{teamActivity:{mode:'paper',rows:[row,row]}}]) {
    assert.equal(project({...input,...change},options).teams,null)
  }
  assert.equal(project(input,{now:61000}).count,0)
  assert.equal(project(input,{...options,stale:true}).teams,null)
  for(const state of ['armed','claiming','absent','draft-recorded','stale','duplicate','denied','unknown']) {
    row.schedule.state=state
    const projection=project(input,options)
    assert.equal(projection.count,0)
    assert.equal(projection.teams[0].status,state)
  }
  row.schedule={state:'dispatching'}
  assert.equal(project(input,options).teams[0].status,'unknown')
  row.schedule={state:'denied',reason:'stop-unconfirmed',slotMs:92,stopRef:'private'}
  assert.deepEqual(project(input,options).first,{kind:'stopUnknown',topic:'research',pipeline})
  assert.doesNotMatch(JSON.stringify(project(input,options)),/private/)
  assert.equal(project({...input,reconcile:{unknown:1}},options).first.kind,'unknown')
  row.schedule={state:'stopped',slotMs:92}
  assert.equal(project(input,options).first,null)
})
s.test('report highlights only trading gaps, prioritizes order issues and scopes the unsent review',()=>{
  const {coverageView}=modules.get('components/PeriodReport')
  const hk={market:'HK',open:245,checked:205}, us={market:'US',open:0,checked:0}
  const value={start:'2026-12-14',missing:610,markets:[hk,us],note:'private'}
  const {heading,options}=coverageView(value,'day')
  assert.equal(heading,'港股盘中缺少检查记录：40 分钟')
  assert.equal(options.whenDraftExists,'keep')
  assert.match(options.prompt,/只读.*不要切换模式、重试、授权或交易。\n.*今日 · 2026-12-14 · HK$/)
  assert.doesNotMatch(options.prompt,/610|private|US/)
  const several=coverageView({...value,flagged:1,markets:[hk,{...us,open:10}]},'week')
  assert.match(several.heading,/^曾发现订单状态需核对.*港股.*40 分钟.*美股.*10 分钟/)
  assert.match(several.options.prompt,/本周 · 2026-12-14 · HK · US$/)
  assert.equal(coverageView({...value,markets:[{...hk,checked:245}]},'day').heading,'非交易时段有检查记录缺口')
  assert.equal(coverageView({...value,markets:[us],missing:0,failed:1},'day').heading,'检查曾中断或读取失败')
  assert.doesNotMatch(coverageView({...value,start:'private',markets:[{...hk,market:'private'}]},'week').options.prompt,/private/)
})
s.test('new bilingual labels are consistent between host dictionaries and client fallback',()=>{
  const zh=JSON.parse(read('locale/zh.json')).panel, en=JSON.parse(read('locale/en.json')).panel
  const keys=Object.keys(zh).filter(k=>/^(desk|operator|plan|advanced|period|watch|research|trial|team)\./.test(k))
  for (const file of ['components/ResearchDrafts','pages/TradePage','pages/WorkspacePage','pages/Workbench']) {
    for(const [,key,text] of read(`ui/${file}.js`).matchAll(/t\('panel\.(research\.\w+)','([^']+)'\)/g)) assert.equal(zh[key],text,key)
  }
  for (const [,key,text] of read('ui/pages/Workbench.js').matchAll(/t\('panel\.(team\.\w+)','([^']+)'\)/g)) assert.equal(zh[key],text,key)
  for (const [,key,text] of read('ui/components/PaperTrial.js').matchAll(/t\('panel\.(trial\.\w+)','([^']+)'\)/g)) assert.equal(zh[key],text,key)
  for (const [,key,text] of read('ui/components/PeriodReport.js').matchAll(/t\('panel\.(period\.\w+)',\s*'([^']+)'\)/g)) assert.equal(zh[key],text,key)
  assert.ok(keys.length>160)
  for(const key of keys){assert.ok(zh[key] && en[key],key);assert.equal(modules.get('core/locale').EN_PANEL['panel.'+key],en[key])}
})
await s.run()

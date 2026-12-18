// Pure snapshot projection and read-only inbox contracts. No browser or broker.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { suite } from './_harness.mjs'
const s = suite('workbench')
const read = file => readFileSync(new URL('../../'+file, import.meta.url), 'utf8')
const modules = new Map()
for (const name of ['core/locale','core/format','core/taskState','core/researchFeedback','components/ReviewInbox','components/PeriodReport']) {
  new Function('define',read(`ui/${name}.js`))((key,deps,factory)=>modules.set(key, factory(...deps.map(dep=>modules.get(dep)))))
}
const { project, uncertain, cost } = modules.get('core/taskState')
const { readCounts } = modules.get('components/ReviewInbox')
const researchFeedback = modules.get('core/researchFeedback')
const RESEARCH_CATEGORIES=['noTrade','insufficientData','unclassified','failed','stopped','timeout']
const WEEK_DATES=['2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14']
const zeroSummary=()=>Object.fromEntries(RESEARCH_CATEGORIES.map(key=>[key,0]))
const group=(over={})=>{const row={...zeroSummary(),...over};return {...row,total:RESEARCH_CATEGORIES.reduce((n,key)=>n+row[key],0)}}
const week=(monday,over={},current=false)=>({monday,current,...group(over)})
const feedbackBase=()=>({total:12,noTrade:2,insufficientData:2,unclassified:1,failed:2,stopped:1,timeout:1,unknown:1,awaiting:2,more:false})
const weeksBase=()=>({weeks:[
  week(WEEK_DATES[0],{noTrade:1,stopped:1}),week(WEEK_DATES[1]),week(WEEK_DATES[2],{failed:1,timeout:1}),week(WEEK_DATES[3]),
  week(WEEK_DATES[4],{insufficientData:1,unclassified:1}),week(WEEK_DATES[5]),week(WEEK_DATES[6]),week(WEEK_DATES[7],{},true),
],prior:group({noTrade:1,failed:1}),undated:group({insufficientData:1})})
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
s.test('research feedback weeks: legacy summaries stay valid and never invent weekly data',()=>{
  const legacy=researchFeedback.researchFeedbackView({...feedbackBase(),runId:'private'},undefined)
  assert.equal(legacy.state,'legacy');assert.equal(legacy.weeks,null)
  assert.deepEqual(legacy.summary,feedbackBase())
  assert.doesNotMatch(JSON.stringify(legacy),/private|runId/)
  assert.deepEqual(researchFeedback.researchFeedbackView(undefined,{runId:'private'}),{state:'missing',summary:null,weeks:null})
  assert.deepEqual(researchFeedback.researchFeedbackView(null,{runId:'private'}),{state:'empty',summary:null,weeks:null})
  for (const bad of [{...feedbackBase(),total:11},{...feedbackBase(),noTrade:-1},{...feedbackBase(),more:'false'},{...feedbackBase(),more:true},[],{}]) {
    assert.equal(researchFeedback.summarizeFeedback(bad),null)
    const result=researchFeedback.researchFeedbackView(bad,weeksBase())
    assert.equal(result.state,'invalid');assert.equal(result.summary,null);assert.equal(result.weeks,null)
  }
  assert.equal(researchFeedback.summarizeFeedback(null),null)
  assert.doesNotMatch(JSON.stringify(researchFeedback.researchFeedbackView({...feedbackBase(),total:11,runId:'private'},weeksBase())),/private|runId/)
})
s.test('research feedback weeks: projects eight consecutive Beijing Mondays newest first, with prior and undated separate',()=>{
  const view=researchFeedback.researchFeedbackView({...feedbackBase(),runId:'private',thesis:'secret'},weeksBase())
  assert.equal(view.state,'ready');assert.deepEqual(view.summary,feedbackBase())
  assert.equal(view.weeks.rows.length,8)
  assert.deepEqual(view.weeks.rows.map(row=>row.monday),[...WEEK_DATES].reverse())
  assert.deepEqual(view.weeks.rows.map(row=>row.current),[true,false,false,false,false,false,false,false])
  assert.deepEqual(view.weeks.rows[0],{monday:WEEK_DATES[7],current:true,total:0,items:[]})
  assert.deepEqual(view.weeks.rows[3],{monday:WEEK_DATES[4],current:false,total:2,items:[{key:'insufficientData',count:1},{key:'unclassified',count:1}]})
  assert.deepEqual(view.weeks.rows[5],{monday:WEEK_DATES[2],current:false,total:2,items:[{key:'failed',count:1},{key:'timeout',count:1}]})
  assert.deepEqual(view.weeks.rows[7],{monday:WEEK_DATES[0],current:false,total:2,items:[{key:'noTrade',count:1},{key:'stopped',count:1}]})
  assert.deepEqual(view.weeks.prior,{total:2,items:[{key:'noTrade',count:1},{key:'failed',count:1}]})
  assert.deepEqual(view.weeks.undated,{total:1,items:[{key:'insufficientData',count:1}]})
  assert.equal(view.weeks.allEmpty,false)
  assert.doesNotMatch(JSON.stringify(view),/private|thesis|secret|runId/)
  assert.equal(view.weeks.rows.every(row=>!('awaiting' in row)&&!('unknown' in row)&&!('more' in row)),true)
})
s.test('research feedback weeks: empty weeks and only-unresolved batches stay explicit without hiding pending or truncation',()=>{
  const pending={...zeroSummary(),total:4,unknown:2,awaiting:2,more:false}
  const empty={weeks:WEEK_DATES.map((monday,index)=>week(monday,{},index===7)),prior:group(),undated:group()}
  const only=researchFeedback.researchFeedbackView(pending,empty)
  assert.equal(only.state,'ready');assert.equal(only.weeks.allEmpty,true)
  assert.ok(only.weeks.rows.every(row=>row.total===0&&row.items.length===0))
  assert.deepEqual([only.summary.unknown,only.summary.awaiting],[2,2])
  const oneFeedback={...zeroSummary(),total:3,unknown:0,awaiting:2,noTrade:1,more:false}
  const oneWeeks={...empty,weeks:empty.weeks.map((row,index)=>index===7?week(row.monday,{noTrade:1},true):row)}
  const one=researchFeedback.researchFeedbackView(oneFeedback,oneWeeks)
  assert.equal(one.weeks.allEmpty,false)
  assert.deepEqual(one.weeks.rows[0],{monday:WEEK_DATES[7],current:true,total:1,items:[{key:'noTrade',count:1}]})
  assert.equal(one.weeks.rows[1].items.length,0)
  const many={...zeroSummary(),total:100,noTrade:85,unknown:5,awaiting:10,more:true}
  const manyWeeks={...empty,weeks:empty.weeks.map((row,index)=>index===7?week(row.monday,{noTrade:85},true):row)}
  const truncated=researchFeedback.researchFeedbackView(many,manyWeeks)
  assert.equal(truncated.state,'ready');assert.equal(truncated.summary.more,true)
  assert.deepEqual(truncated.weeks.rows[0].items,[{key:'noTrade',count:85}])
  assert.deepEqual([truncated.summary.awaiting,truncated.summary.unknown],[10,5])
})
s.test('research feedback weeks: malformed week rows are hidden without leaking supplied text or disturbing the trusted summary',()=>{
  const reject=(label,mutate)=>{
    const weeks=weeksBase();mutate(weeks)
    const result=researchFeedback.researchFeedbackView({...feedbackBase(),runId:'private'},weeks)
    assert.equal(result.state,'weeksInvalid',label);assert.equal(result.weeks,null,label)
    assert.deepEqual(result.summary,feedbackBase(),label)
    assert.doesNotMatch(JSON.stringify(result),/private|secret|runId/,label)
  }
  for (const bad of [null,'private',[],{weeks:[]}]) reject('weeks container',weeks=>{weeks.weeks=bad})
  reject('extra top-level key',weeks=>{weeks.secret='private'})
  reject('missing prior',weeks=>{delete weeks.prior})
  reject('missing undated',weeks=>{delete weeks.undated})
  reject('extra prior key',weeks=>{weeks.prior.secret='private'})
  reject('missing prior count',weeks=>{delete weeks.prior.timeout})
  reject('missing undated total',weeks=>{delete weeks.undated.total})
  reject('seven weeks',weeks=>{weeks.weeks.pop()})
  reject('nine weeks',weeks=>{weeks.weeks.push(week('2026-12-21',{},true))})
  reject('unsorted weeks',weeks=>{[weeks.weeks[1],weeks.weeks[2]]=[weeks.weeks[2],weeks.weeks[1]]})
  reject('duplicate monday',weeks=>{weeks.weeks[1].monday=WEEK_DATES[0]})
  for (const bad of ['2026-10-27','2026-11-03','2026-02-30','2026-13-01','2026-1-5','2026-11-02T00:00:00Z','2026-11-02 ','private']) {
    reject('bad monday '+bad,weeks=>{weeks.weeks[0].monday=bad})
  }
  reject('current on older week',weeks=>{weeks.weeks[0].current=true})
  reject('no current week',weeks=>{weeks.weeks[7].current=false})
  reject('non-boolean current',weeks=>{weeks.weeks[7].current=1})
  reject('missing current',weeks=>{delete weeks.weeks[7].current})
  reject('extra row key',weeks=>{weeks.weeks[3].secret='private'})
  reject('missing row date',weeks=>{delete weeks.weeks[3].monday})
  reject('missing row total',weeks=>{delete weeks.weeks[3].total})
  reject('missing row category',weeks=>{delete weeks.weeks[3].stopped})
  reject('negative count',weeks=>{weeks.weeks[0].noTrade=-1})
  reject('fractional total',weeks=>{weeks.weeks[0].total+=0.5})
  reject('string count',weeks=>{weeks.weeks[0].noTrade='1'})
  reject('boolean count',weeks=>{weeks.undated.insufficientData=true})
  reject('null count',weeks=>{weeks.prior.noTrade=null})
  reject('unsafe count',weeks=>{weeks.prior.noTrade=1e12})
  reject('row total inflation',weeks=>{weeks.weeks[0].total+=1})
  reject('row category deficit',weeks=>{weeks.weeks[4].unclassified=0})
  reject('prior total mismatch',weeks=>{weeks.prior.total=3})
  reject('undated total mismatch',weeks=>{weeks.undated.total=0})
  reject('row category swap',weeks=>{weeks.weeks[0].noTrade=0;weeks.weeks[0].insufficientData=1})
  reject('prior category swap',weeks=>{weeks.prior.noTrade=0;weeks.prior.failed=2})
  reject('undated category swap',weeks=>{weeks.undated.insufficientData=0;weeks.undated.timeout=1})
})
s.test('research feedback weeks: conservation is per category, not a total-only or frozen weekly layout check',()=>{
  const swapSummary={...feedbackBase(),noTrade:1,insufficientData:3}
  const swapped=researchFeedback.researchFeedbackView(swapSummary,weeksBase())
  assert.equal(swapped.state,'weeksInvalid');assert.equal(swapped.weeks,null)
  assert.deepEqual(swapped.summary,swapSummary)
  const move=(mutate)=>{
    const weeks=weeksBase();mutate(weeks)
    return researchFeedback.researchFeedbackView(feedbackBase(),weeks)
  }
  const moved=move(weeks=>{
    weeks.weeks[2].failed=0;weeks.weeks[2].total=1
    weeks.weeks[3].failed=1;weeks.weeks[3].total=1
  })
  assert.equal(moved.state,'ready')
  assert.deepEqual(moved.weeks.rows[4],{monday:WEEK_DATES[3],current:false,total:1,items:[{key:'failed',count:1}]})
  assert.deepEqual(moved.weeks.rows[5],{monday:WEEK_DATES[2],current:false,total:1,items:[{key:'timeout',count:1}]})
  const fromPrior=move(weeks=>{
    weeks.prior.noTrade=0;weeks.prior.total=1
    weeks.weeks[1].noTrade=1;weeks.weeks[1].total=1
  })
  assert.equal(fromPrior.state,'ready')
  assert.deepEqual(fromPrior.weeks.prior,{total:1,items:[{key:'failed',count:1}]})
  assert.deepEqual(fromPrior.weeks.rows[6],{monday:WEEK_DATES[1],current:false,total:1,items:[{key:'noTrade',count:1}]})
})
s.test('research drafts module receives locale and feedback view through positional dependencies without rendering',()=>{
  let factory
  new Function('define', read('ui/components/ResearchDrafts.js'))((name,deps,fn)=>{
    assert.equal(name,'components/ResearchDrafts')
    assert.deepEqual(deps,['core/locale','core/researchFeedback'])
    factory=fn
  })
  assert.equal(typeof factory,'function')
  const locale=modules.get('core/locale'), feedback=modules.get('core/researchFeedback')
  let readSecondDependency=false
  const injected={}
  Object.defineProperty(injected,'researchFeedbackView',{enumerable:true,get(){readSecondDependency=true;return feedback.researchFeedbackView}})
  const exported=factory(locale,injected)
  assert.equal(readSecondDependency,true,'factory must destructure researchFeedbackView from its second dependency')
  assert.equal(typeof exported.ResearchDrafts,'function')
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

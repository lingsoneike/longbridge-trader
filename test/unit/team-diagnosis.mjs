import assert from 'node:assert/strict'
import test from 'node:test'
import { teamActivity } from '../../lib/team/activity.js'
import { createObserveTool } from '../../lib/tools/observe.js'

const pipeline = 'PL000005', other = 'PL000006'
const plan = id => ({id, symbols:['700.HK'], secret:'private'})
function fixture(status, mode='paper', roster=()=>[plan(pipeline),plan(other)]) {
  const forbidden=()=>assert.fail('diagnosis must not activate services')
  const timer={status(id){return id===pipeline?status:undefined},arm:forbidden,readRecord:forbidden}
  const tool=createObserveTool({effectiveMode:()=>mode,settings:{paperOnly:true},tape:forbidden,
    teams:()=>teamActivity({mode,locked:true,roster,timer,configured:true,pilotState:()=> 'running',manualHost:null})})
  return async (id=pipeline,format='json')=>tool({view:'teams',pipeline:id,format})
}

test('single-plan diagnosis does not infer research from a running local pilot or leak another team',async()=>{
  const read=fixture(null)
  const {data}=JSON.parse(await read())
  assert.equal(data.rows.length,1)
  assert.equal(data.rows[0].pilot,'running')
  assert.equal(data.diagnosis.code,'absent')
  assert.equal(data.diagnosis.orderAuthority,false)
  const summary=await read(pipeline,'text')
  assert.match(summary,/仅查看指定团队[\s\S]*没有研究任务/)
  assert.doesNotMatch(summary,/已启用团队 1 个|PL000006/)
  assert.doesNotMatch(JSON.stringify(data),/PL000006|700.HK|private/)
  for(const id of [null,'PL000004','PL000005\n','',[],{}]) await assert.rejects(read(id),/团队/)
  await assert.rejects(fixture(null,'paper',()=>[plan(pipeline),plan(pipeline)])(),/无法核实/)
  assert.equal(JSON.parse(await fixture(null,'broker-paper')()).data.rows[0].pilot,undefined)
})

test('public diagnostics distinguish refusals without relaying errors or activation details',async()=>{
  for(const [code,expected,words] of [
    ['RESEARCH_TAPE_UNAVAILABLE','tape',/逐笔成交/],['RESEARCH_CREDENTIAL_UNAVAILABLE','credential',/不要把密钥/],
    ['RESEARCH_RELEASE_UNAVAILABLE','release',/核对版本.*无需提供密钥/],
    ['RESEARCH_STOPPED','stopped',/不会自动恢复/],['RESEARCH_DEADLINE','deadline',/迟到结果无效/],
    ['RESEARCH_SCOPE_CHANGED','scope',/变更记录/],['private','unverified',/不重复触发/],
  ]) {
    const read=fixture({state:'denied',code,slotMs:1000,runId:'private'})
    const raw=await read()
    assert.doesNotMatch(raw,/private|runId|RESEARCH_/)
    assert.equal(JSON.parse(raw).data.diagnosis.code,expected)
    assert.match(await read(pipeline,'text'),words)
  }
})

test('a planned slot, claim or invalid time is not successful model execution',async()=>{
  for(const [state,pattern] of [['armed',/等待执行时间/],['claiming',/尚未确认/],['duplicate',/不重复执行/],
    ['stale',/不补跑/],['draft-recorded',/以审核记录为准.*不等于交易授权/],['private',/尚未核实/]]) {
    const read=fixture({state,slotMs:1000})
    assert.match(JSON.parse(await read()).data.diagnosis.explanation,pattern)
  }
  assert.equal(JSON.parse(await fixture({state:'dispatching',slotMs:NaN})()).data.diagnosis.code,'unverified')
})

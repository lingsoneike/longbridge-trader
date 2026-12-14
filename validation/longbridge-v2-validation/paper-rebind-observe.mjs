// Offline A04 diagnostic. No installed configuration or broker clients. Nonzero on stale requests.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, cleanup, home } from '../longbridge-trader/test/blackbox/_env.mjs'
import { fakeToken, installFakeBroker } from '../longbridge-trader/test/blackbox/_fake.mjs'
const clock = Date.now
Date.now = () => Date.parse('2026-11-30T10:10:00+08:00')
const fake = installFakeBroker({now:Date.now})
const root = home(), file = name => join(root,name)
const stateFile = file('state.json'), paperCredentialsFile = file('only-fixture.json')
const trade = fake.contexts.trade, baseSubmit = trade.submitOrder, baseRead = trade.todayOrders
let hook, edits = 0, app
trade.submitOrder = async req => {
  const answer = await baseSubmit(req)
  Object.assign(fake.state.orders.at(-1),{status:'New',executedQuantity:0,executedPrice:0})
  return answer
}
trade.replaceOrder = async () => { edits++; throw Error('unexpected edit') }
trade.todayOrders = async args => {
  const rows = await baseRead(args)
  if (hook) { const once = hook; hook = null; await once() }
  return rows
}
const path = '/api/longbridge-trader/', agent = {id:'isolated-fixture'}, pipeline='PL000001', symbol='700.HK'
async function panel(body,route='action') {
  const res=await app.call(path+route,{method:'POST',body,headers:{'x-longbridge-operator':'1'}})
  assert.equal(res.status,200,res.json?.error?.code)
  return res.json.data
}
const tool = async (name,args={}) => JSON.parse(await app.tools.get('lb_agent_paper_'+name).execute(args,{agent}))
const list = async () => (await panel({action:'agent-paper-request-list'})).pending
const manage = async () => (await panel({action:'agent-paper-management-list',pipeline})).pending
async function bind(kind) {
  const {requestId}=await tool('pairing')
  const res=await panel({action:'agent-paper-pairing-bind',pipeline,requestId,confirm:'BIND_AGENT_PAPER_'+kind})
  assert.equal(res.bound,true)
}
async function revoke() {
  assert.deepEqual(await panel({action:'agent-paper-pairing-revoke',pipeline,confirm:'REVOKE_AGENT_PAPER_PIPELINE'}),{revoked:true,pipeline})
  assert.deepEqual((await panel({action:'agent-paper-pairing-list',pipeline})).grants,[])
}
const failures=[]
async function run() {
  writeFileSync(paperCredentialsFile,JSON.stringify({appKey:'offline',appSecret:'fixture',accessToken:fakeToken('paper')}))
  app=await boot({mode:'paper',paperOnly:true,boardLots:{[symbol]:100},publicQuotes:false,useCli:false,verifyEvidence:false,watchdogEnabled:false,
    credentialsFile:paperCredentialsFile,paperCredentialsFile,stateFile,auditFile:file('audit.jsonl'),allowBrokerPaperOrders:true,
    allowAgentPaperPairing:true,toolExposure:'custom',toolsets:{intel:true,market:true},liveFillWaitMs:0})
  await panel({action:'pipeline-create',pipeline:{name:'fixture',theme:'test',pool:'short',capital:100000,currency:'HKD',symbols:[symbol],markets:['HK']}})
  await app.tools.get('lb_evidence').execute({action:'add',pipeline,symbol,kind:'filing',title:'离线合成材料，无外部调用',url:'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1130/fixture.pdf',publishedAt:new Date(Date.now()).toISOString()},{})
  await panel({mode:'broker-paper'},'mode')
  await panel({action:'crew-open',pipeline})
  const initial=await app.call(path+'snapshot')
  assert.equal(initial.json?.data?.mode,'broker-paper')
  assert.equal(initial.json.data.orders.rows.length,0)
  const {ticketId}=await panel({action:'broker-paper-propose',confirm:'PROPOSE_BROKER_PAPER',clientRequestId:'offline-rebind',pipeline,symbol,
    side:'buy',orderType:'LO',price:410,quantity:100,confidence:0.8,thesis:'临时模拟账户、合成委托和行情，仅验证用户撤权与回报的先后顺序。',evidenceIds:['E000001']})
  for(const step of ['review','execute']) await panel({action:'broker-paper-'+step,confirm:step.toUpperCase()+'_BROKER_PAPER',ticketId})
  assert.equal(fake.state.orders.length,1)
  const orderId=fake.state.orders[0].orderId, before=readFileSync(stateFile)
  const snapshot=structuredClone(fake.state.orders)
  for (const op of ['cancel','replace']) {
    const args={pipeline,orderId,...(op==='replace'?{price:409}:{})}
    for (const mode of ['normal','revoked','rebound','direct']) {
      const direct=mode==='direct', kind=direct?'DIRECT':'TRADE_REQUEST'
      await bind(kind)
      assert.deepEqual(await list(),[])
      let seen=0
      hook=async () => {
        seen++
        if(mode!=='normal') await revoke()
        if(mode==='rebound'||direct) await bind(kind)
      }
      let answer,denied=false
      try { answer=await tool((direct?'execute_':'request_')+op,args) }
      catch(err) {assert.match(err.message,/AGENT_PAPER_APPROVAL_REQUIRED/); denied=true}
      assert.equal(seen,1)
      const pending=await list()
      if(answer) {
        assert.deepEqual(answer,{requestId:answer.requestId,submitted:false,authorized:false})
        assert.deepEqual(pending.map(x=>[x.id,x.ticketId,x.operation,x.agentId]),[[answer.requestId,orderId,op,agent.id]])
      } else assert.deepEqual(pending,[])
      if(mode==='normal') assert.ok(answer?.requestId)
      else if(!denied) failures.push(op+':'+mode)
      await revoke()
      await bind(kind)
      assert.deepEqual(await list(),[],'an already queued request survived re-pairing')
      console.log(op,mode,{denied,pending:pending.length})
    }
  }
  for (const readBetween of [true,false]) {
    await bind('MANAGE')
    const draft=await tool('request_management',{pipeline,operation:'pause-pipeline'})
    assert.equal(draft.applied,false)
    assert.deepEqual((await manage()).map(x=>x.id),[draft.id])
    await revoke()
    if(readBetween) assert.deepEqual(await manage(),[])
    await bind('MANAGE')
    const rows=await manage()
    if(rows.length){assert.deepEqual(rows.map(x=>x.id),[draft.id]); failures.push('management:readBetween='+readBetween)}
    console.log('management',{readBetween,pending:rows.length})
  }
  assert.deepEqual(fake.state.orders,snapshot)
  assert.deepEqual([fake.state.submitted.length,fake.state.cancelled.length,edits],[1,0,0])
  assert.ok(before.equals(readFileSync(stateFile)),'fixture state file changed')
  console.log('fixture seed=1 additional submits=0 cancels=0 replaces=0 state unchanged')
}
try { await run() } finally {
  if(app){await app.stop();await app.close()}
  fake.restore(); Date.now=clock; cleanup(); assert.equal(existsSync(root),false)
}
console.log(process.version,'temporary home removed; stale cases:',failures)
if(failures.length) process.exitCode=2

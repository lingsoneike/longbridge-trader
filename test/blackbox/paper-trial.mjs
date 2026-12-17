import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, cleanup, gate, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { trialLedger } from '../trial-ledger.mjs'

const fake = installFakeBroker()
const paperFile = join(home(),'trial-paper.json'), learningFile = join(home(),'model.json')
const paperCredentialsFile = join(home(),'fake-paper.json')
const ledger = JSON.stringify(trialLedger().state)
writeFileSync(paperFile,ledger)
writeFileSync(paperCredentialsFile,JSON.stringify({appKey:'fake',appSecret:'fake',accessToken:fakeToken('paper')}))
const config = {mode:'paper',paperOnly:true,allowBrokerPaperReadOnly:true,allowBrokerPaperOrders:false,
  paperCredentialsFile,learningFile,paperFile,watchdog:{enabled:false},toolExposure:'read-only'}
const route = '/api/longbridge-trader/'
let app
const post = (body, path='action') => app.call(route+path,{method:'POST',headers:{'x-longbridge-operator':'1'},body})
const observe = async (view='trial') => JSON.parse(await app.tools.get('lb_observe').execute({view,format:'json'},{})).data
const describe = () => app.tools.get('lb_observe').execute({view:'trial'}, {})
const preview = {action:'paper-trial-preview',mode:'paper'}
const read = {action:'paper-trial-read',mode:'paper'}
const vote = (token,change='apply') => ({action:'paper-trial-confirm',mode:'paper',token,change,
  confirm:change==='apply'?'APPLY_PAPER_TRIAL':'REVERT_PAPER_TRIAL'})
async function ok(body,path) {
  const result=await post(body,path)
  assert.equal(result.status,200,result.json?.error?.code)
  return result.json.data
}
async function close() { if(app){await app.stop(); await app.close(); app=null} }
const wall=Date.now
let fixtureTime=wall()
Date.now=()=>fixtureTime
try {
  app=await boot(config)
  const baseline=await observe('learning')
  const timed=await ok(preview)
  assert.equal(timed.expiresAt,fixtureTime+120000)
  fixtureTime=timed.expiresAt-1
  assert.equal((await ok(read)).token,undefined)
  fixtureTime++
  assert.equal((await post(vote(timed.token))).status,409)
  fixtureTime--
  assert.equal((await post(vote(timed.token))).status,400)
  for(const lookup of [observe,()=>ok(read)]) {
    const pending=await ok(preview)
    fixtureTime=pending.expiresAt
    assert.equal((await lookup()).token,undefined)
    fixtureTime-=1000
    assert.equal((await post(vote(pending.token))).status,400)
  }
  assert(!existsSync(learningFile+'.paper-trial.sqlite'))
  const original=readFileSync(paperFile,'utf8'), other=JSON.parse(original)
  other.orders[0].evidenceSnapshot[0].verified=false
  const changed=JSON.stringify(other)
  const stale=await ok(preview)
  writeFileSync(paperFile,changed)
  const stopped=await post(vote(stale.token))
  assert.equal(stopped.status,409,'a disk-only evidence change must stop approval')
  assert.equal(stopped.json.error.code,'TRIAL_CHANGED')
  assert.equal((await observe('evaluation')).code,'DIVERGED')
  for(const view of [await observe(),await ok(read),await ok(preview)]) {
    assert.equal(view.code,'LEDGER'); assert.equal(view.samples,null)
    assert.equal(view.canApply || view.canRevert,false)
    assert.doesNotMatch(JSON.stringify(view),/candidate|token|PRIVATE|700\.HK/)
  }
  assert.equal(readFileSync(paperFile,'utf8'),changed)
  writeFileSync(paperFile,original)
  assert.equal((await post(vote(stale.token))).status,400)
  for(const view of ['evaluation','trial','report','watch']) {
    const current=await ok(preview)
    writeFileSync(paperFile,'{')
    const data=await observe(view)
    if(view==='report') assert.equal(data.available,false)
    else if(view==='watch') assert.equal(data.unavailable,true)
    else assert.equal(data.code,view==='trial'?'LEDGER':'DIVERGED')
    writeFileSync(paperFile,original)
    assert.equal((await post(vote(current.token))).status,400,'observed failure must not revive after restoration')
  }
  fixtureTime=Date.parse('2026-12-20T23:59:00+08:00')
  const fixedPanel=(await app.call(route+'snapshot')).json.data
  assert.ok(Buffer.byteLength(JSON.stringify(fixedPanel.simulationWatch),'utf8')>24000,
    'fixed Sunday watch source must exceed the tool budget')
  const fixedCurrent=await ok(preview)
  writeFileSync(paperFile,'{')
  const fixedRaw=await app.tools.get('lb_observe').execute({view:'watch',format:'json'},{})
  const fixedWatch=JSON.parse(fixedRaw).data
  assert.equal(fixedWatch.unavailable,true,'fixed Sunday oversized watch must be unavailable')
  assert.equal('pending' in fixedWatch,false,'fixed Sunday damaged watch must not report pending')
  assert.ok(Buffer.byteLength(fixedRaw,'utf8')<=24000,'fixed Sunday damaged watch must fit the tool budget')
  writeFileSync(paperFile,original)
  assert.equal((await post(vote(fixedCurrent.token))).status,400,
    'restored ledger must not revive the fixed Sunday confirmation')
  assert(!existsSync(learningFile+'.paper-trial.sqlite'))
  gate.browser=false
  assert.equal((await post(preview)).status,403)
  gate.browser=true
  const {token,expiresAt,...publicView}=await ok(preview)
  assert.ok(token && expiresAt && publicView.canApply)
  assert.deepEqual(await observe(), publicView)
  assert.equal(publicView.quality.training,21)
  assert.equal(publicView.quality.reserved,9)
  const text = await describe()
  assert.match(text,/训练 21，留出 9/)
  assert.match(text,/样本集中/)
  assert.match(text,/历史验证 9/)
  assert.doesNotMatch(text,/PRIVATE|P000|700.HK|token|inputDigest/)
  assert(!text.includes(token))
  assert.deepEqual(await ok(read),{ ...publicView, readOnly:false })
  assert.equal((await post({...read,token})).status,400)
  assert.doesNotMatch(JSON.stringify(publicView),/PRIVATE|P000|700.HK/)
  assert.equal(app.tools.has('lb_learn'),false)
  const snap=(await app.call(route+'snapshot')).json.data
  assert.equal(snap.paperTrialAvailable,true)
  assert(!JSON.stringify(snap).includes(token))
  assert.equal((await post({...vote(token),candidate:{}})).status,400)
  assert.equal((await post({...vote(token),confirm:''})).status,400)
  gate.browser=false
  assert.deepEqual(await ok(read),{ ...publicView, readOnly:true })
  assert.equal((await post(vote(token))).status,403)
  gate.browser=true
  assert(!existsSync(learningFile+'.paper-trial.sqlite'))
  const results=await Promise.all([post(vote(token)),post(vote(token))])
  assert.deepEqual(results.map(x=>x.status).sort(),[200,400])
  assert.equal((await observe()).generation,1)
  const staleRollback=await ok(preview)
  writeFileSync(paperFile,changed)
  assert.equal((await post(vote(staleRollback.token,'revert'))).json.error.code,'TRIAL_CHANGED')
  assert.equal((await ok(preview)).token,undefined)
  writeFileSync(paperFile,original)
  assert.equal((await observe()).generation,1)
  assert.match(await describe(),/变更后还没有新的有效回合/)
  assert.deepEqual(await observe('learning'),baseline)
  const old=(await ok(preview)).token
  await ok({mode:'broker-paper'},'mode')
  await assert.rejects(()=>observe())
  assert.equal((await post(read)).status,409)
  assert.equal((await post(preview)).status,409)
  await ok({mode:'paper'},'mode')
  assert.equal((await post(vote(old,'revert'))).status,400)
  const restartVote=vote((await ok(preview)).token,'revert')
  await close()
  fixtureTime--
  app=await boot(config)
  const backwards=await post(preview)
  assert.equal(backwards.status,409)
  assert.equal(backwards.json.error.code,'TRIAL_CHANGED')
  fixtureTime++
  assert.equal((await post(restartVote)).status,400)
  assert.equal((await observe()).generation,1)
  const late=await ok(preview)
  fixtureTime=late.expiresAt
  assert.equal((await post(vote(late.token,'revert'))).status,409)
  assert.equal((await observe()).generation,1)
  const next=await ok(preview)
  assert.ok(next.canRevert && !next.canApply)
  assert.equal((await ok(vote(next.token,'revert'))).generation,2)
  const restored=await observe()
  assert.equal(restored.canApply,false)
  assert.deepEqual(restored.parameters,publicView.parameters)
  assert.deepEqual(await observe('learning'),baseline)
  assert.deepEqual(JSON.parse(readFileSync(paperFile,'utf8')).orders,JSON.parse(ledger).orders)
  await close()
  const bad = trialLedger().state
  for (let i=0;i<bad.orders.length;i+=2) {
    const buy=bad.orders[i], sell=bad.orders[i+1]
    if (i%4) buy.evidenceSnapshot[0].verified=false
    else {
      sell.avgFillPrice=sell.notional=102
      sell.realizedPnl=0
      bad.cash.HKD+=3
    }
  }
  const rejectedFile = join(home(),'excluded.json'), isolatedModel = join(home(),'excluded-model.json')
  writeFileSync(rejectedFile,JSON.stringify(bad))
  app=await boot({...config,paperFile:rejectedFile,learningFile:isolatedModel})
  const rejected=await observe()
  assert.equal(rejected.excluded,30)
  assert.equal(rejected.samples,0)
  assert.equal(rejected.quality.reasons.unverified,15)
  assert.equal(rejected.quality.reasons.flat,15)
  assert.deepEqual(await ok(preview),rejected)
  assert.equal(rejected.canApply,false)
  assert.equal(rejected.token,undefined)
  assert.match(await describe(),/无已核验证据 15，扣费后持平 15/)
  assert.doesNotMatch(JSON.stringify(rejected),/PRIVATE|700.HK|P000|inputDigest/)
  assert(!existsSync(isolatedModel+'.paper-trial.sqlite'))
  assert.deepEqual(JSON.parse(readFileSync(rejectedFile,'utf8')).orders,bad.orders)
  assert.equal(fake.state.submitted.length + fake.state.cancelled.length,0)
  console.log('PASS: local trial operator-only, disk drift and 120s expiry stop apply and revert, no clock or restart revival, redaction, one commit, mode fence, restart and rollback; 15 flat + 15 unverified excluded, no token; trading scores and orders unchanged')
} finally { Date.now=wall; await close(); fake.restore(); cleanup() }

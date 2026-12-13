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
try {
  app=await boot(config)
  const baseline=await observe('learning')
  gate.browser=false
  assert.equal((await post(preview)).status,403)
  gate.browser=true
  const {token,expiresAt,...publicView}=await ok(preview)
  assert.ok(token && expiresAt && publicView.canApply)
  assert.deepEqual(await observe(), publicView)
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
  assert.deepEqual(await observe('learning'),baseline)
  const old=(await ok(preview)).token
  await ok({mode:'broker-paper'},'mode')
  await assert.rejects(()=>observe())
  assert.equal((await post(read)).status,409)
  assert.equal((await post(preview)).status,409)
  await ok({mode:'paper'},'mode')
  assert.equal((await post(vote(old,'revert'))).status,400)
  await close()
  app=await boot(config)
  const next=await ok(preview)
  assert.ok(next.canRevert && !next.canApply)
  assert.equal((await ok(vote(next.token,'revert'))).generation,2)
  const restored=await observe()
  assert.equal(restored.canApply,false)
  assert.deepEqual(restored.parameters,publicView.parameters)
  assert.deepEqual(await observe('learning'),baseline)
  assert.deepEqual(JSON.parse(readFileSync(paperFile,'utf8')).orders,JSON.parse(ledger).orders)
  assert.equal(fake.state.submitted.length + fake.state.cancelled.length,0)
  console.log('PASS: local trial operator-only, redaction, one commit, mode fence, restart and rollback; trading scores and orders unchanged')
} finally { await close(); fake.restore(); cleanup() }

// Offline acceptance: real HTTP handlers, temporary profile and SQLite, fake market only.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { boot, cleanup, gate, home } from '../longbridge-trader/test/blackbox/_env.mjs'
import { fakeToken, installFakeBroker } from '../longbridge-trader/test/blackbox/_fake.mjs'

const realNow = Date.now
let now = Date.parse('2026-11-30T10:00:00+08:00')
Date.now = () => now
const fake = installFakeBroker({ now: Date.now })
const stateFile = join(home(), 'state.json'), paperFile = join(home(), 'paper.json')
const credentialsFile = join(home(), 'fake.json')
const config = { mode:'paper', paperOnly:true, useCli:false, publicQuotes:false, watchdogEnabled:false,
  toolExposure:'custom', toolsets:{intel:true,market:true}, verifyEvidence:false,
  stateFile, paperFile, credentialsFile, auditFile:join(home(), 'audit.jsonl') }
let app
const path = '/api/longbridge-trader/'
const call = body => app.call(path+'action', {method:'POST',body})
function data(res) {
  assert.equal(res.status, 200, res.json?.error?.code)
  return res.json.data
}
const act = async body => data(await call(body))
const view = async () => data(await app.call(path+'snapshot'))
function rejected(res, status, code) {
  assert.equal(res.status, status, res.json?.error?.code)
  assert.equal(res.json?.error?.code, code)
}
async function stop() {
  if (app) { await app.stop(); await app.close(); app = null }
}
function checkDisk(original, count) {
  const bytes = readFileSync(paperFile)
  if (!count) assert.ok(bytes.equals(original), 'local ledger changed while paused')
  const orders = JSON.parse(bytes).orders
  assert.equal(orders.length, count)
  if (count) assert.equal(orders[0].status, 'Filled')
  const db = new DatabaseSync(stateFile+'.teams.sqlite', {readOnly:true})
  try {
    assert.equal(db.prepare('SELECT COUNT(*) n FROM execution_intents').get().n, count)
    const rows = db.prepare('SELECT state,reason FROM team_cycles ORDER BY fence').all()
    assert.equal(rows.length, 1+count)
    assert.equal(rows[0].state, 'failed')
    assert.equal(rows[0].reason, 'operator')
  } finally { db.close() }
  assert.equal(fake.state.submitted.length + fake.state.cancelled.length, 0)
}
async function run() {
  writeFileSync(credentialsFile, JSON.stringify({appKey:'fake',appSecret:'fake',accessToken:fakeToken('paper')}))
  writeFileSync(paperFile, JSON.stringify({version:3,createdAt:new Date(now-1000).toISOString(),seq:0,
    cash:{HKD:1000000,USD:100000,CNH:500000},positions:{},shorts:{},orders:[],adjustments:[],realized:{short:0,long:0,unassigned:0}}))
  app = await boot(config)
  const symbol = '9988.HK'
  const {pipeline:{id:pipeline}} = await act({action:'pipeline-create',pipeline:{name:'pause',theme:'fixture',pool:'short',capital:60000,currency:'HKD',symbols:[symbol],markets:['HK']}})
  await act({action:'crew-open',pipeline})
  await app.tools.get('lb_evidence').execute({action:'add',symbol,pipeline,publishedAt:new Date(now).toISOString(),
    url:'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1120/2026112000001.pdf',title:'测试用公告',summary:'虚构资料',direction:'neutral'}, {})
  const form = {pipeline,...(await view()).teamPilotDrafts[0].draft.defaults}
  const {digest} = await act({...form,action:'team-pilot-draft-preview'})
  await act({...form,action:'team-pilot-draft-save',confirm:'SAVE_LOCAL_PAPER_PILOT',digest})
  const activate = {action:'team-pilot-activate',pipeline,digest,confirm:'ACTIVATE_PAPER'}
  const start = {action:'team-cycle-start',pipeline,digest}
  const pause = {action:'team-pilot-pause',pipeline}
  async function approved({fence}) {
    const base = {pipeline,digest,fence}
    const {ticketId} = await act({...base,action:'team-paper-propose',confirm:'PROPOSE_LOCAL_PAPER',clientRequestId:'local-only-'+fence,
      symbol,side:'buy',quantity:100,confidence:0.75,evidenceIds:['E000001'],
      thesis:'虚构行情与合成证据，仅用于离线验证本地模拟试点暂停时在途请求的处理，不代表投资建议或券商委托。'})
    const result = await act({...base,ticketId,action:'team-paper-review',confirm:'REVIEW_LOCAL_PAPER'})
    assert.equal(result.status,'approved')
    return {...base,ticketId,action:'team-paper-execute',confirm:'EXECUTE_LOCAL_PAPER'}
  }
  await act(activate)
  const {cycle:first} = await act(start)
  const old = await approved(first)
  gate.browser = false
  try { rejected(await call(pause),403,'BROWSER_OPERATOR_REQUIRED') } finally { gate.browser = true }
  assert.equal((await view()).teamPilots[0].cycleWindow.state,'running')
  const original = readFileSync(paperFile)
  const quote = fake.contexts.quote, originalQuote = quote.quote
  const reached = Promise.withResolvers(), release = Promise.withResolvers()
  quote.quote = async function (...args) {
    reached.resolve('waiting')
    await release.promise
    return originalQuote.apply(this,args)
  }
  const pending = call(old)
  const timeout = Promise.withResolvers()
  const timer = setTimeout(() => timeout.reject(new Error('pause could not finish before quote')),5000)
  try {
    assert.equal(await Promise.race([reached.promise,pending.then(r=>r.json?.error?.code),timeout.promise]),'waiting')
    assert.equal((await Promise.race([act(pause),timeout.promise])).status,'paused')
    checkDisk(original,0)
  } finally {
    clearTimeout(timer)
    quote.quote = originalQuote
    release.resolve()
    await pending
  }
  rejected(await pending,409,'TEAM_PAUSED')
  checkDisk(original,0)
  const paused = (await view()).teamPilots[0]
  assert.equal(paused.status,'paused')
  assert.equal(paused.unresolved,0)
  assert.deepEqual(paused.operatorTickets,[])
  console.log('paused before delayed quote; no execution intent or ledger change')
  await stop()
  now = first.leaseUntil
  app = await boot(config)
  const reloaded = (await view()).teamPilots[0]
  assert.equal(reloaded.status,'paused')
  assert.equal(reloaded.cycleWindow.state,'consumed')
  rejected(await call({...start,action:'team-cycle-resume',fence:first.fence,confirm:'RESUME_EMPTY_PAPER_CYCLE'}),409,'TEAM_CYCLE_RESUME')
  await act(activate)
  rejected(await call(start),409,'TEAM_CYCLE_DUPLICATE')
  checkDisk(original,0)
  console.log('reload at lease deadline: no resume, no duplicate cycle')
  now = first.endAt
  const {cycle:next} = await act(start)
  assert.ok(next.fence > first.fence)
  rejected(await call(old),409,'TEAM_STALE_CYCLE')
  const fresh = await approved(next)
  assert.notEqual(fresh.ticketId,old.ticketId)
  assert.equal((await act(fresh)).status,'used')
  const filled = readFileSync(paperFile)
  await act(pause)
  assert.ok(readFileSync(paperFile).equals(filled))
  checkDisk(original,1)
  console.log(process.version, 'next slot: stale cycle rejected; 1 fresh local fill retained; 0 fake broker submissions/cancels')
}
try { await run() } finally { await stop(); fake.restore(); Date.now = realNow; cleanup() }

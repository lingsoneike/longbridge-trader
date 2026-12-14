// Installed Desktop transport, with a new private session and a disposable local ledger.
// Keep verifier and trader in separate Cordis fibers: sharing one injected scope
// masked AUTH_UNAVAILABLE when the trader had no connection.authentication.
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, realpathSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import assert from 'node:assert/strict'
import * as trader from './longbridge-trader/index.js'
import { createPipeline, loadPipelines, savePipelines } from './longbridge-trader/lib/pipelines.js'
import { openCrew, loadCrews, saveCrews } from './longbridge-trader/lib/crews.js'

const load = createRequire(process.env.DSH_INSTALL_DIR + '/package.json')
const { Context, Service } = load('@deepseek-ai/cordis')
const transport = load('@deepseek-ai/dsh-client-connection')
const desktop = load('@deepseek-ai/dsh-host-authentication-desktop')
const { WebServer } = load('@deepseek-ai/dsh-host-webserver')
class Tools extends Service {
  constructor(ctx) { super(ctx, 'tools') }
  register() { return () => {} }
}
const ctx = new Context()
const temp = realpathSync(tmpdir())
const root = mkdtempSync(join(temp, 'lb-desk-http-'))
const key = randomBytes(32).toString('base64url')
const timeout = setTimeout(() => { throw new Error('Desktop integration deadline exceeded') }, 16000)
try {
  const config = {
    mode: 'paper', paperOnly: true, allowBrokerPaperOrders: false, toolExposure: 'read-only',
    testNow:Date.parse('2026-12-14T01:30:00Z'),
    useCli: false, publicQuotes: false, watchdog: { enabled: false }, allowedMarkets: ['HK', 'US'],
    paperInitialCash: { HKD: 912.34, USD: 567, CNH: 89 },
  }
  for (const name of ['state', 'paper', 'pipelines', 'crews', 'learning', 'pools', 'evidence', 'forecasts',
    'backtest', 'credentials', 'paperCredentials', 'audit']) config[name + 'File'] = join(root, name + '.json')
  ctx.plugin(WebServer, { host: '127.0.0.1', port: 0, compression: 'gzip', compressionLevel: 6, compressionThresholdBytes: 1024 })
  ctx.plugin(transport)
  ctx.plugin(Tools)
  const origin = await new Promise(resolve => ctx.inject(['webServer', 'connection', 'tools'], c => { resolve(c.webServer.getOrigin()) }))
  const verifier = ctx.plugin(desktop, { readSecret: () => key })
  await verifier
  const plugin = ctx.plugin(trader, config)
  await plugin
  const url = origin + '/api/longbridge-trader/snapshot'
  const read = async (session, extra = {}) => {
    const headers = { 'content-type': 'application/json', ...extra }
    if (session) headers.cookie = 'dsh-desktop-session=' + session
    const result = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(5000) })
    const body = await result.text()
    if (!result.ok) assert.doesNotMatch(body, /"coverage"|"account"|"cash"|912\.34/)
    return { status: result.status, body }
  }
  assert.equal((await read()).status, 401)
  assert.equal((await read('invalid')).status, 401)
  assert.equal((await read(key, { origin: 'https://other.invalid' })).status, 403)
  const response = await read(key)
  assert.equal(response.status, 200, response.status === 403 ? response.body : 'desktop snapshot')
  const { data } = JSON.parse(response.body)
  assert.equal(data.mode, 'paper')
  assert.equal(data.brokerPaperOperator, false)
  assert.deepEqual(Object.fromEntries(data.account.cash.map(x => [x.currency, x.amount])), config.paperInitialCash)
  assert.deepEqual(data.account.positions, [])
  assert.deepEqual(data.teamActivity, { mode:'paper',manualHost:false,rows:[] })
  assert.equal(data.paperReport.week.coverage.checked,0)
  assert.equal(data.simulationWatch.coverage.available,true)
  const action = async (name, session=key) => {
    const result = await fetch(origin+'/api/longbridge-trader/action', { method:'POST', redirect:'manual',
      headers:{ 'content-type':'application/json','x-longbridge-operator':'1', cookie:'dsh-desktop-session='+session },
      body:JSON.stringify({action:name,mode:'paper'}), signal:AbortSignal.timeout(3000) })
    return { status:result.status, text:await result.text() }
  }
  const trial = await action('paper-trial-read')
  assert.equal(trial.status,200)
  assert.equal(JSON.parse(trial.text).data.readOnly,true)
  assert.doesNotMatch(trial.text,/token|expiresAt/)
  assert.equal((await action('paper-trial-read','invalid')).status,401)
  for (const name of ['paper-trial-preview','paper-trial-confirm','research-draft-list','research-slot-stop','team-pilot-draft-save']) {
    assert.equal((await action(name)).status,403,name)
  }
  await plugin.dispose()
  assert.equal((await read(key)).status, 404)
  const plans = loadPipelines(config.pipelinesFile).state
  const crews = loadCrews(config.crewsFile).state
  for (const symbol of ['2801.HK','2840.HK']) {
    const { pipeline } = createPipeline(plans,{name:'Fixture '+symbol, theme:'Fixture',pool:'short',capital:10000,currency:'HKD',symbols:[symbol],markets:['HK']})
    pipeline.crewRequired = true
    assert.equal(openCrew(crews,{pipeline:pipeline.id}).ok,true)
  }
  savePipelines(config.pipelinesFile,plans)
  saveCrews(config.crewsFile,crews)
  const reloaded = ctx.plugin(trader, { ...config, testNow:config.testNow+180000 })
  await reloaded
  const after = await read(key)
  assert.equal(after.status, 200)
  const next = JSON.parse(after.body).data
  assert.deepEqual(next.teamActivity.rows,plans.items.map(({id})=>({pipeline:id,hasSymbols:true,pilot:'absent',schedule:{state:'absent'}})))
  assert.equal(next.teamActivity.rows.length,2)
  assert.deepEqual(next.account.cash,data.account.cash)
  assert.deepEqual(next.orders.rows,[])
  const hk = next.paperReport.week.coverage.markets.find(r=>r.market==='HK')
  assert.deepEqual([hk.checked,hk.open],[1,3])
  assert.deepEqual([hk.missing,hk.gapCount,hk.failed,hk.flagged],[2,1,0,0])
  assert.deepEqual(hk.longestGap,{from:new Date(config.testNow+60000).toISOString(),until:new Date(config.testNow+180000).toISOString(),minutes:2})
  assert.deepEqual(hk.recentGaps,[hk.longestGap])
  assert.deepEqual([hk.boundaries.total,hk.boundaries.paired,hk.boundaries.last.kind,hk.boundaries.last.missing],[1,0,'open','before'])
  assert.equal(hk.boundaries.last.intervalMs,null)
  assert.deepEqual(next.simulationWatch.coverage.week.markets.find(r=>r.market==='HK').periods.at(-1).boundary,hk.boundaries.last)
  assert.deepEqual(next.simulationWatch.coverage.week.markets.find(r=>r.market==='HK').longestGap,hk.longestGap)
  assert.equal(next.simulationWatch.coverage.week.recentGaps.at(-1).minutes,2)
  for(const crew of crews.items) assert.equal(after.body.includes(crew.token),false)
  const original=readFileSync(config.paperFile), db=config.stateFile+'.watch.test.sqlite', before=readFileSync(db)
  const other=JSON.parse(original)
  other.cash.HKD+=1
  writeFileSync(config.paperFile,JSON.stringify(other))
  const drift=JSON.parse((await read(key)).body).data
  assert.equal(drift.paperReport.available,false)
  assert.deepEqual(drift.paperReport.day.byCurrency,[])
  assert.equal(drift.simulationWatch.unavailable,true)
  assert.equal(drift.simulationWatch.pending,undefined)
  assert.equal(readFileSync(config.paperFile,'utf8'),JSON.stringify(other))
  writeFileSync(config.paperFile,original)
  const restored=JSON.parse((await read(key)).body).data
  assert.deepEqual(restored.paperReport,next.paperReport)
  assert.equal(restored.simulationWatch.unavailable,true)
  assert.deepEqual(readFileSync(db),before)
  console.log('PASS: ledger drift invalidates stale reports and watch without new samples')
  await reloaded.dispose()
  const close = Date.parse('2026-12-14T16:00:00+08:00')
  for (const offset of [-15000,0,60000]) {
    const instance = ctx.plugin(trader, { ...config, testNow:close+offset })
    await instance
    const prior = readFileSync(db)
    const result = await read(key)
    assert.equal(result.status,200)
    const snapshot = JSON.parse(result.body).data
    const row = snapshot.paperReport.day.coverage.markets.find(x=>x.market==='HK')
    assert.deepEqual(row.phases,snapshot.simulationWatch.coverage.day.markets.find(x=>x.market==='HK').phases)
    if(offset<60000) {
      assert.equal(row.phases.post,undefined)
      await instance.dispose()
    } else {
      assert.deepEqual(row.phases.post,{minutes:1,checked:1,missing:0,failed:0,flagged:0})
      assert.deepEqual([row.boundaries.lastIssue.kind,row.boundaries.last.kind,row.boundaries.last.intervalMs],['resume','close',15000])
    }
    assert.deepEqual(readFileSync(db),prior)
    assert.deepEqual(readFileSync(config.paperFile),original)
  }
  console.log('PASS: HK post-market minutes appear only after 16:01; separate resume gap and 15s close')
  await verifier.dispose()
  assert.equal((await read(key)).status, 401)
  assert.equal((await action('paper-trial-read')).status,401)
  console.log('PASS: Desktop separate fibers, balances, read-only scores, two idle teams, reload with HK checks 1/3, missing pre-open check and 2-minute trading gap; invalid/revoked sessions and operator actions denied')
} finally {
  clearTimeout(timeout)
  await ctx.fiber.dispose()
  assert.equal(dirname(realpathSync(root)), temp)
  assert.ok(basename(root).startsWith('lb-desk-http-'))
  rmSync(root, { recursive: true, force: true })
}

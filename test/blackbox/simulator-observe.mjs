import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, cleanup, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { suite } from '../unit/_harness.mjs'
const s = suite('simulator-observe')
const fake = installFakeBroker()
const root = home()
const paperFile = join(root,'paper.json')
const credentialsFile = join(root,'paper-creds.json')
writeFileSync(credentialsFile,JSON.stringify({appKey:'fake',appSecret:'fake',accessToken:fakeToken('paper')}))
const now = Date.parse('2026-12-14T02:45:00Z')
const filledAt = new Date(now-1000).toISOString()
const ledger = { version:3, seq:1, createdAt:'2026-01-01T00:00:00Z', cash:{ HKD:2000 }, positions:{}, shorts:{}, realized:{}, adjustments:[],
  orders:[{ id:'P000001', side:'Sell', symbol:'700.HK', book:'paper', mode:'paper', avgFillPrice:100, status:'Filled', createdAt:filledAt, filledAt,
    currency:'HKD', quantity:10, filledQuantity:10, notional:1000, fees:{total:5}, realizedPnl:-7, note:'private note',confirmCode:'private token' }] }
writeFileSync(paperFile,JSON.stringify(ledger))
const config = { mode:'paper', paperOnly:true, toolExposure:'read-only', paperFile, credentialsFile, paperCredentialsFile:credentialsFile,
  watchdog:{enabled:false}, testNow:now, allowBrokerPaperReadOnly:true, allowBrokerPaperOrders:false }
const app = await boot(config)
const observe = (view, format='json') => app.tools.get('lb_observe').execute({view,format},{})
const snapshot = async () => {
  const res = await app.call('/api/longbridge-trader/snapshot')
  assert.equal(res.status,200,res.text.slice(0,200))
  return res.json.data
}
s.test('local report uses the same ledger, run clock and order detail in tool and snapshot', async () => {
  const {data} = JSON.parse(await observe('report'))
  assert.equal(data.asOf,new Date(now).toISOString())
  assert.equal(data.day.details[0].id,'P000001')
  assert.equal(data.week.byCurrency[0].realized,-7)
  assert.doesNotMatch(JSON.stringify(data),/private/)
  assert.equal(readFileSync(paperFile,'utf8'),JSON.stringify(ledger))
  assert.match(await observe('report','text'),/HKD 成交订单 1，已实现 -7.00，费用 5.00/)
  const evaluation = JSON.parse(await observe('evaluation')).data
  assert.equal(evaluation.available,false, 'orphan sell must not be treated as a verified gain')
  assert.equal(evaluation.byCurrency[0].code,'REPLAY')
  assert.doesNotMatch(JSON.stringify(evaluation), /private/)
  assert.match(await observe('evaluation','text'),/无法与流水核对/)
  assert.equal(readFileSync(paperFile,'utf8'), JSON.stringify(ledger))
  const local = await snapshot()
  assert.deepEqual(local.paperReport,data)
  const watch = JSON.parse(await observe('watch')).data
  assert.equal(watch.source,'local-ledger')
  assert.equal(watch.sessions.find(x=>x.market==='HK').phase,'open')
  assert.deepEqual(local.simulationWatch,watch)
  assert.match(await observe('watch','text'),/盘中/)
})
s.test('report cannot cross into broker simulation or change credentials, balances or orders', async () => {
  const change = await app.call('/api/longbridge-trader/mode',{method:'POST',body:{mode:'broker-paper'}})
  assert.equal(change.status,200,change.text.slice(0,150))
  for (const format of ['json','text']) await assert.rejects(()=>observe('report',format), /仅支持本地模拟/)
  for (const format of ['json','text']) await assert.rejects(()=>observe('evaluation',format), /仅支持本地模拟/)
  const data = await snapshot()
  assert.equal(data.mode,'broker-paper')
  assert.equal(data.brokerPaperReadOnly,true)
  const status = await app.tools.get('lb_status').execute({},{})
  assert.match(status,/长桥模拟盘只读/)
  assert.doesNotMatch(status,/订单提交到长桥|模拟盘不限额|现金对账：|只放行平仓|lb_execute_ticket|lb_propose|lb_crew open|lb_allocate/)
  const events = JSON.parse(await observe('events')).data.events
  assert.ok(events.length > 5)
  assert.equal(events.at(-1).tool,'lb_status')
  assert.doesNotMatch(JSON.stringify(events), /private|fake-secret|paper-creds|pipelineId/)
  assert.match(await observe('events','text'),/lb_status/)
  assert.equal(data.paperReport,undefined)
  const watch = JSON.parse(await observe('watch')).data
  assert.deepEqual(data.simulationWatch,watch)
  assert.equal(watch.source,'intent-journal')
  assert.doesNotMatch(JSON.stringify(watch),/local-ledger|P000001|private/)
  assert.match(await observe('watch','text'),/不代表长桥模拟账户全量订单/)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
try { await s.run() } finally { await app.stop(); await app.close(); fake.restore(); cleanup() }

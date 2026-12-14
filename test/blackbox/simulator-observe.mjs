import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mock } from 'node:test'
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
const config = { mode:'paper', paperOnly:true, toolExposure:'read-only', stateFile:join(root,'state.json'), paperFile, credentialsFile, paperCredentialsFile:credentialsFile,
  watchdog:{enabled:false}, testNow:now, allowBrokerPaperReadOnly:true, allowBrokerPaperOrders:false }
let app = await boot(config)
const observe = (view, format='json') => app.tools.get('lb_observe').execute({view,format},{})
const previous = (format='json',period='previous',view='report') => app.tools.get('lb_observe').execute({view,format,period},{})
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
  assert.equal(watch.coverage.available,true)
  assert.equal(watch.coverage.mode,'paper')
  assert.equal(data.day.coverage.checked,0,'a live minute is not yet complete')
  assert.equal(data.week.coverage.markets.find(x=>x.market==='HK').open,75)
  assert.match(await observe('report','text'), /盘中检查 0\/75/)
  assert.deepEqual(local.simulationWatch,watch)
  assert.match(await observe('watch','text'),/盘中/)
})
s.test('a reloaded plugin retains earlier checks, reports the outage and keeps the current minute separate',async()=>{
  await app.stop();await app.close()
  app=await boot({...config,testNow:now+180000})
  const {data:report}=JSON.parse(await observe('report'))
  assert.deepEqual(report,(await snapshot()).paperReport)
  const part=report.week.coverage
  assert.deepEqual([part.checked,part.markets.find(x=>x.market==='HK').checked],[1,1])
  assert.match(await observe('watch','text'),/HK 盘中检查 1\/78/)
  const hk=part.markets.find(x=>x.market==='HK')
  assert.deepEqual([hk.missing,hk.gapCount,hk.longestGap?.minutes],[77,2,75])
  assert.equal(hk.periods,undefined)
  assert.match(await observe('report','text'),/HK 盘中检查 1\/78 分钟，未核实 77 分钟.*09:30.*10:45/)
  assert.deepEqual((JSON.parse(await observe('watch')).data.coverage.week).checked,1)
  assert.equal(readFileSync(paperFile,'utf8'),JSON.stringify(ledger))
  await app.stop();await app.close()
  app=await boot({...config,testNow:now+240000})
  const after=JSON.parse(await observe('report')).data.week.coverage
  assert.equal(after.interruptions,1)
  assert.deepEqual(after.lastRecovery,{before:now,after:now+180000})
  assert.equal(after.checked,2)
})
s.test('report cannot cross into broker simulation or change credentials, balances or orders', async () => {
  const change = await app.call('/api/longbridge-trader/mode',{method:'POST',body:{mode:'broker-paper'}})
  assert.equal(change.status,200,change.text.slice(0,150))
  for (const format of ['json','text']) await assert.rejects(()=>observe('report',format), /仅支持本地模拟/)
  for (const format of ['json','text']) await assert.rejects(()=>previous(format), /仅支持本地模拟/)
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
  assert.equal(watch.coverage.mode,'broker-paper')
  assert.equal(watch.coverage.week.checked,0)
  assert.doesNotMatch(JSON.stringify(watch),/local-ledger|P000001|private/)
  assert.match(await observe('watch','text'),/不代表长桥模拟账户全量订单/)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
s.test('unlocked installations never collect or attach history to the local report',async()=>{
  await app.stop();await app.close()
  app=await boot({...config,paperOnly:false,testNow:now+300000})
  await assert.rejects(()=>observe('watch'), /锁定实盘/)
  assert.equal(JSON.parse(await observe('report')).data.week.coverage,undefined)
  await assert.rejects(()=>previous(),/锁定实盘/)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
s.test('daily and weekly API and tool agree across midnight without posting earlier fills twice',async()=>{
  await app.stop();await app.close()
  const at=Date.parse('2026-12-14T16:00:00Z')
  const iso=ms=>new Date(ms).toISOString()
  const order={...ledger.orders[0],symbol:'ABC.US', currency:'USD',pipeline:'submitter',effect:'Sell',
    createdAt:iso(at-2000),partialAt:iso(at-1000),filledAt:iso(at),filledNotional:1000,feesTotal:8,
    realizedByPipeline:{owner:-7},fillDays:{submitter:'submitter',rows:[
      {first:at-1000,last:at-1000,quantity:4,notional:400,fees:3,realized:2,owner:'owner'},
      {first:at,last:at,quantity:6,notional:600,fees:5,realized:-9,owner:'owner'},
    ]}}
  const bytes=JSON.stringify({...ledger,orders:[order]})
  writeFileSync(paperFile,bytes)
  app=await boot({...config,testNow:at+1000})
  const {data}=JSON.parse(await observe('report'))
  assert.deepEqual((await snapshot()).paperReport,data)
  assert.deepEqual([data.day.details[0].quantity,data.week.details[0].quantity],[6,10])
  assert.deepEqual([data.day.byCurrency[0].fills,data.week.byCurrency[0].fills],[1,1])
  assert.doesNotMatch(JSON.stringify(data),/private|fillDays/)
  const text=await observe('report','text')
  assert.match(text,/USD 成交订单 1，已实现 -9.00，费用 5.00/)
  assert.match(text,/USD 成交订单 1，已实现 -7.00，费用 8.00/)
  assert.equal(readFileSync(paperFile,'utf8'),bytes)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
s.test('yesterday and last week query splits orders and coverage at different cutoffs, without sampling',async()=>{
  const bytes=readFileSync(paperFile), db=readFileSync(config.stateFile+'.watch.test.sqlite')
  const {data}=JSON.parse(await previous())
  assert.equal(data.period,'previous')
  const {previousDay:d,previousWeek:w}=data
  assert.deepEqual([d.start,d.end,w.start,w.end],['2026-12-14','2026-12-14','2026-12-07','2026-12-13'])
  assert.deepEqual([d.details[0].quantity,d.byCurrency[0].fees,d.byCurrency[0].realized],[4,3,2])
  assert.deepEqual([d.coverage.checked,d.coverage.elapsed,w.coverage.checked,w.coverage.elapsed],[3,1440,0,10080])
  assert.deepEqual([...w.details,...w.warnings,...d.warnings],[])
  const text=await previous('text')
  assert.match(text,/昨日 2026-12-14[\s\S]*已实现 2.00，费用 3.00[\s\S]*上周 2026-12-07 — 2026-12-13/)
  assert.doesNotMatch(text,/private|-9.00|-7.00/)
  assert.deepEqual(JSON.parse(await previous('json','current')).data,JSON.parse(await observe('report')).data)
  await assert.rejects(()=>previous('text','typo'),/period/)
  await assert.rejects(()=>previous('json','previous','watch'),/period/)
  assert.deepEqual(readFileSync(paperFile),bytes)
  assert.deepEqual(readFileSync(config.stateFile+'.watch.test.sqlite'),db)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
s.test('the Monday restart preserves the previous week without adding yesterday to it',async()=>{
  await app.stop();await app.close()
  app=await boot({...config,testNow:Date.parse('2026-12-21T00:00:00+08:00')})
  const {previousDay:d,previousWeek:w}=JSON.parse(await previous()).data
  assert.deepEqual([d.start,w.start,w.end],['2026-12-20','2026-12-14','2026-12-20'])
  assert.deepEqual([d.details.length,d.coverage.checked,w.coverage.checked,w.coverage.missing],[0,0,4,10076])
  assert.equal(w.coverage.until,'2026-12-20T16:00:00.000Z')
  assert.deepEqual([w.details.length,w.details[0].quantity,w.byCurrency[0].fees,w.byCurrency[0].realized],[1,10,8,-7])
  const {paperReport,simulationWatch}=await snapshot()
  assert.deepEqual(paperReport.week.details,[])
  assert.equal(simulationWatch.coverage.previousDay,undefined)
  assert.equal(simulationWatch.coverage.previousWeek.checked,w.coverage.checked)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
s.test('a Sunday outage remains in the same weekly report across cold restarts in snapshot and tools',async()=>{
  const stateFile=join(root,'weekly-edge.json'), start=Date.parse('2026-12-14T00:00:00+08:00')
  const bytes=readFileSync(paperFile)
  const restart=async testNow=>{
    await app.stop();await app.close()
    app=await boot({...config,stateFile,testNow})
  }
  await restart(start-180000)
  await restart(start+60000)
  await restart(start+120000)
  const current=JSON.parse(await observe('report')).data.week.coverage
  assert.deepEqual([current.checked,current.interruptions,current.lastRecovery],[1,1,{before:start-180000,after:start+60000}])
  await restart(start+7*86400000)
  const file=stateFile+'.watch.test.sqlite', before=readFileSync(file)
  const last=JSON.parse(await previous()).data.previousWeek.coverage
  assert.deepEqual([last.elapsed,last.checked,last.missing,last.interruptions],[10080,2,10078,1])
  assert.deepEqual(last.lastRecovery,current.lastRecovery)
  const hk=last.markets.find(x=>x.market==='HK')
  assert.deepEqual([hk.missing,hk.gapCount,hk.longestGap?.minutes,hk.recentGaps?.length],[1650,10,180,5])
  assert.deepEqual([hk.boundaries.total,hk.boundaries.paired,hk.boundaries.last.missing],[20,0,'both'])
  const full=JSON.parse(await observe('watch')).data.coverage.previousWeek
  assert.deepEqual(full,(await snapshot()).simulationWatch.coverage.previousWeek)
  assert.deepEqual(last,{...full,markets:full.markets.map(({periods,...totals})=>totals)})
  assert.match(await previous('text'),/上周 2026-12-14 — 2026-12-20[\s\S]*超过 60 秒后恢复 1 次/)
  assert.deepEqual(readFileSync(file),before)
  assert.deepEqual(readFileSync(paperFile),bytes)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
s.test('a cold restart at HK close proves neither uninterrupted checks nor a missing trading minute',async()=>{
  const stateFile=join(root,'close.json'), t=Date.parse('2026-12-14T16:00:00+08:00')
  const restart=async testNow=>{
    await app.stop();await app.close()
    app=await boot({...config,stateFile,testNow})
  }
  const hk=part=>part.markets.find(x=>x.market==='HK')
  await restart(t-60000);await restart(t+1);await restart(t+60000)
  const day=JSON.parse(await observe('report')).data.day.coverage
  const edges=hk(day).boundaries
  assert.ok(edges,'look for delayed sampling at close')
  assert.deepEqual([edges.total,edges.paired,edges.delayed,edges.last.kind,edges.last.intervalMs],[4,1,1,'close',60001])
  assert.equal(hk(day).checked,1)
  assert.deepEqual(hk((await snapshot()).paperReport.day.coverage).boundaries,edges)
  assert.deepEqual(hk(JSON.parse(await observe('watch')).data.coverage.day).periods.at(-1).boundary,edges.last)
  assert.match(await observe('report','text'),/切换前后均有检查 1\/4.*超过 60 秒 1.*16:00.*收盘/)
  await restart(t+8*3600000)
  const db=stateFile+'.watch.test.sqlite', before=readFileSync(db), bytes=readFileSync(paperFile)
  const prior=hk(JSON.parse(await previous()).data.previousDay.coverage)
  assert.deepEqual(prior.boundaries,edges)
  assert.deepEqual(readFileSync(db),before);assert.deepEqual(readFileSync(paperFile),bytes)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
s.test('a successful close remains visible beside a missed opening in the compact report after restart',async()=>{
  const stateFile=join(root,'close-after-gap.json'), t=Date.parse('2026-12-14T16:00:00+08:00')
  const restart=async testNow=>{
    await app.stop();await app.close()
    app=await boot({...config,stateFile,testNow})
  }
  const hk=part=>part.markets.find(x=>x.market==='HK')
  for(const offset of [-15000,0,60000]) await restart(t+offset)
  const current=JSON.parse(await observe('report')).data, m=hk(current.day.coverage)
  assert.equal(m.periods,undefined)
  assert.deepEqual(m.phases?.post,{minutes:1,checked:1,missing:0,failed:0,flagged:0})
  assert.deepEqual(m.phases,hk(current.week.coverage).phases)
  assert.deepEqual(m.phases,hk(JSON.parse(await observe('watch')).data.coverage.day).phases)
  assert.deepEqual(current,(await snapshot()).paperReport)
  for(const view of ['watch','report']) {
    const text=await observe(view,'text')
    assert.match(text,/最近需核对：.*13:00.*复市/)
    assert.match(text,/最近切换：.*16:00.*收盘.*相隔 15 秒/)
    assert.match(text,/盘后 1\/1/)
  }
  await restart(t+8*3600000)
  const db=stateFile+'.watch.test.sqlite', before=readFileSync(db), bytes=readFileSync(paperFile)
  const prior=hk(JSON.parse(await previous()).data.previousDay.coverage)
  assert.deepEqual(prior.phases.post,{minutes:480,checked:2,missing:478,failed:0,flagged:0})
  assert.equal(prior.boundaries.last.intervalMs,15000)
  assert.match(await previous('text'),/盘后 2\/480/)
  assert.deepEqual(readFileSync(db),before);assert.deepEqual(readFileSync(paperFile),bytes)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
s.test('a persisted unknown order at HK close survives restart as an alert, not a failed read or a fill',async()=>{
  const stateFile=join(root,'unknown-close.json'), t=Date.parse('2026-12-14T16:00:00+08:00')
  const bytes=JSON.stringify({...ledger,orders:[ledger.orders[0],{id:'P000002',book:'paper',status:'private-status',createdAt:filledAt,filledQuantity:0}]})
  for(const offset of [-15000,0,60000]) {
    await app.stop();await app.close()
    writeFileSync(paperFile,bytes)
    app=await boot({...config,stateFile,testNow:t+offset})
  }
  const db=stateFile+'.watch.test.sqlite', before=readFileSync(db)
  const w=JSON.parse(await observe('watch')).data, report=JSON.parse(await observe('report')).data
  assert.deepEqual([w.invalid,w.pending,w.overdue],[1,0,0])
  assert.deepEqual([w.coverage.day.checked,w.coverage.day.failed,w.coverage.day.flagged],[2,0,2])
  for(const part of [report.day,report.week]) {
    assert.equal(part.byCurrency[0].realized,-7)
    assert.match(part.warnings.join(''),/状态或成交量/)
    const edge=part.coverage.markets.find(x=>x.market==='HK').boundaries.last
    assert.deepEqual([edge.kind,edge.flagged,edge.failed,edge.intervalMs],['close',true,false,15000])
  }
  const panel=await snapshot()
  assert.deepEqual(panel.paperReport,report);assert.deepEqual(panel.simulationWatch,w)
  assert.doesNotMatch(JSON.stringify([w,report])+await observe('report','text'),/private/)
  assert.deepEqual(readFileSync(db),before);assert.equal(readFileSync(paperFile,'utf8'),bytes)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
s.test('day and week reports reject a changed ledger without rewriting it or sampling on read',async()=>{
  await app.stop();await app.close()
  const stateFile=join(root,'report-drift.json'), bytes=JSON.stringify(ledger)
  writeFileSync(paperFile,bytes)
  app=await boot({...config,stateFile})
  const db=stateFile+'.watch.test.sqlite', before=readFileSync(db)
  const baseline=JSON.parse(await observe('report')).data
  assert.equal(baseline.day.byCurrency[0].realized,-7)
  for (const edited of [bytes.replace(':-7',':77'),'{',JSON.stringify({...ledger,cash:{HKD:0}})]) {
    assert.notEqual(edited,bytes)
    writeFileSync(paperFile,edited)
    const current=JSON.parse(await observe('report')).data, prior=JSON.parse(await previous()).data
    assert.equal(current.available,false,'on-disk drift must withhold stale totals')
    assert.equal(prior.available,false)
    for(const part of [current.day,current.week,prior.previousDay,prior.previousWeek]) {
      assert.deepEqual([...part.details,...part.byCurrency,...part.byPipeline],[])
      assert.ok(part.coverage)
    }
    assert.doesNotMatch(JSON.stringify([current,prior]),/private|P000001|700\.HK|paper\.json/)
    assert.match(await observe('report','text'),/无法核对/)
    assert.doesNotMatch(await previous('text'),/没有可计入|成交订单/)
    const panel=await snapshot()
    assert.deepEqual(panel.paperReport,current)
    assert.equal(panel.simulationWatch.unavailable,true)
    assert.equal(readFileSync(paperFile,'utf8'),edited)
    writeFileSync(paperFile,bytes)
    assert.deepEqual(JSON.parse(await observe('report')).data,baseline)
    assert.equal(JSON.parse(await observe('watch')).data.unavailable,true,'reading a report cannot restore a watch sample')
  }
  assert.deepEqual(readFileSync(db),before)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
s.test('a failed local ledger check across HK close is not an all-clear or a paired close',async()=>{
  await app.stop();await app.close()
  const stateFile=join(root,'watch-drift.json'), bytes=JSON.stringify(ledger)
  const close=Date.parse('2026-12-14T16:00:00+08:00'), watch=async()=>JSON.parse(await observe('watch')).data
  const changed=JSON.stringify({...ledger,orders:[{...ledger.orders[0],status:'New',expiresAt:close}]})
  writeFileSync(paperFile,bytes)
  mock.timers.enable({apis:['Date','setInterval'],now:close-15000})
  try {
    app=await boot({...config,stateFile,testNow:undefined})
    const db=stateFile+'.watch.sqlite', before=readFileSync(db)
    assert.equal((await watch()).pending,0)
    writeFileSync(paperFile,changed)
    const blocked=await watch()
    assert.equal(blocked.unavailable,true,'do not reuse a recent zero after drift')
    assert.equal(blocked.pending,undefined)
    assert.match(await observe('watch','text'),/不能判断/)
    assert.deepEqual(readFileSync(db),before)
    mock.timers.tick(15000)
    assert.equal((await watch()).unavailable,true)
    assert.equal(readFileSync(paperFile,'utf8'),changed)
    mock.timers.tick(45000)
    writeFileSync(paperFile,bytes)
    assert.equal((await watch()).pending,undefined)
    mock.timers.tick(15000)
    const recovered=await watch(), c=recovered.coverage.day
    assert.equal(recovered.pending,0)
    assert.deepEqual([c.checked,c.failed,c.flagged,c.interruptions],[1,1,0,0])
    const edge=c.markets.find(x=>x.market==='HK').boundaries.last
    assert.deepEqual([edge.kind,edge.missing,edge.failed,edge.intervalMs],['close','after',true,null])
    mock.timers.tick(60000)
    const day=JSON.parse(await observe('report')).data.day.coverage
    assert.deepEqual([day.checked,day.failed,day.interruptions],[2,1,1])
    assert.deepEqual(day.lastRecovery,{before:close-15000,after:close+60000})
    assert.equal(readFileSync(paperFile,'utf8'),bytes)
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
  } finally { mock.timers.reset() }
})
s.test('broker heartbeat and cold history never adopt other or legacy paper orders after credential rotation', async()=>{
  await app.stop();await app.close()
  const stateFile=join(root,'watch-state.json'), mode='broker-paper'
  const token=fakeToken('paper')
  const creds=name=>({appKey:'watch-fixture',appSecret:name,accessToken:token})
  const ref=name=>createHash('sha256').update(JSON.stringify(['paper-journal-v1',...Object.values(creds(name))])).digest('hex')
  const rotate=name=>writeFileSync(credentialsFile,JSON.stringify(creds(name)))
  const row={venue:mode,state:'accepted',orderId:'private-1',paperRef:ref('alpha')}
  writeFileSync(stateFile,JSON.stringify({version:3,liveOrders:[row,{...row,orderId:'private-2',paperRef:undefined},
    {...row,orderId:'private-3',venue:'live'},{...row,orderId:'private-4',state:'filled'}]}))
  const start=async(name,minute)=>{
    rotate(name)
    app=await boot({...config,stateFile,testNow:Date.parse('2026-12-14T09:30:00+08:00')+minute*60000})
    const res=await app.call('/api/longbridge-trader/mode',{method:'POST',body:{mode}})
    assert.equal(res.status,200,res.text.slice(0,150))
  }
  const watch=async()=>JSON.parse(await observe('watch')).data
  const counts=w=>[w.pending,w.unknown,w.unverifiedPaperOrders]
  const beat=async()=>{mock.timers.tick(15000);await new Promise(resolve=>setImmediate(resolve))}
  mock.timers.enable({apis:['setInterval']})
  try {
    await start('alpha',0)
    const a=await watch()
    assert.deepEqual(counts(a),[1,1,1],'legacy is unresolved, never a current pending order')
    assert.deepEqual(a,(await snapshot()).simulationWatch)
    const db=stateFile+'.watch.test.sqlite'
    const bytes=readFileSync(db)
    rotate('beta')
    for (const format of ['text','json']) await assert.rejects(()=>observe('watch',format),/暂无检查记录|凭证已变化/)
    assert.deepEqual(readFileSync(db),bytes,'read does not create a sample')
    await beat()
    const b=await watch()
    assert.deepEqual(counts(b),[0,2,2])
    assert.ok(b.transitions.length>0 && b.transitions.every(t=>t.pending===0 && t.unverifiedPaperOrders===2))
    assert.deepEqual(b,(await snapshot()).simulationWatch)
    assert.match(await observe('watch','text'),/其中 2 笔.*无法确认.*不要重复提交/s)
    assert.doesNotMatch(JSON.stringify(b),/private|alpha|beta|paperRef|[a-f0-9]{64}/)
    await app.stop();await app.close()
    await start('gamma',1)
    assert.equal((await watch()).coverage.week.checked,0,'new scope must not inherit the first minute')
    assert.equal((await watch()).coverage.week.markets.find(x=>x.market==='HK').boundaries.last.flagged,false)
    await app.stop();await app.close()
    await start('alpha',2)
    const restored=await watch()
    assert.deepEqual(counts(restored),[1,1,1])
    assert.deepEqual([restored.coverage.week.checked,restored.coverage.week.flagged],[1,1])
    assert.equal(restored.coverage.week.markets.find(x=>x.market==='HK').boundaries.last.flagged,true)
    rotate('gamma');await beat()
    assert.deepEqual(counts(await watch()),[0,2,2],'heartbeat detects a rotation before any read')
    const scoped=readFileSync(db)
    writeFileSync(credentialsFile,JSON.stringify({...creds('broken'),accessToken:fakeToken('quote')}))
    await beat()
    const unavailable=await watch()
    assert.equal(unavailable.unavailable,true)
    assert.deepEqual(unavailable.coverage,{available:false})
    assert.equal(unavailable.pending,undefined)
    assert.deepEqual(unavailable.transitions,[])
    assert.deepEqual(readFileSync(db),scoped,'missing paper scope must not create or update history')
    rotate('alpha');await beat()
    assert.deepEqual(counts(await watch()),[1,1,1])
    for(const secret of ['alpha','beta','gamma',ref('alpha'),ref('beta'),ref('gamma'),token]) assert.ok(!readFileSync(db).includes(secret))
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
  } finally { mock.timers.reset() }
})
try { await s.run() } finally { await app.stop(); await app.close(); fake.restore(); cleanup() }

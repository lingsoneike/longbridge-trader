import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mock } from 'node:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, cleanup, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { suite } from '../unit/_harness.mjs'
import { trialLedger } from '../trial-ledger.mjs'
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
const expectedBounded = (source, omitted) => {
  const expected = JSON.parse(JSON.stringify(source))
  for (const window of ['previousWeek', 'week', 'day']) {
    if (!omitted.periods[window]) continue
    for (const market of expected.coverage?.[window]?.markets ?? []) {
      if (Array.isArray(market.periods) && market.periods.length) delete market.periods
    }
  }
  if (omitted.transitions) expected.transitions = expected.transitions.slice(omitted.transitions)
  return { ...expected, truncated: true, omitted }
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
s.test('oversized broker watch reads stay bounded, read-only and refuse mismatched or unlocked sources', async()=>{
  await app.stop();await app.close()
  const stateFile=join(root,'watch-bound-state.json'), mode='broker-paper'
  const token=fakeToken('paper')
  const creds=name=>({appKey:'watch-bound',appSecret:name,accessToken:token})
  const ref=name=>createHash('sha256').update(JSON.stringify(['paper-journal-v1',...Object.values(creds(name))])).digest('hex')
  const rotate=name=>writeFileSync(credentialsFile,JSON.stringify(creds(name)))
  const row={venue:mode,state:'accepted',orderId:'private-1',paperRef:ref('alpha')}
  writeFileSync(stateFile,JSON.stringify({version:3,liveOrders:[row,{...row,orderId:'private-2',paperRef:undefined},
    {...row,orderId:'private-3',venue:'live'},{...row,orderId:'private-4',state:'filled'}]}))
  const sunday=Date.parse('2026-12-20T23:59:00+08:00')
  const watch=async()=>JSON.parse(await observe('watch')).data
  const counts=w=>[w.pending,w.unknown,w.unverifiedPaperOrders]
  const beat=async()=>{mock.timers.tick(15000);await new Promise(resolve=>setImmediate(resolve))}
  mock.timers.enable({apis:['setInterval']})
  try {
    rotate('alpha')
    app=await boot({...config,stateFile,testNow:sunday})
    assert.equal((await app.call('/api/longbridge-trader/mode',{method:'POST',body:{mode}})).status,200)
    const paperBytes=readFileSync(paperFile)
    const before=await snapshot()
    const source=before.simulationWatch
    const sourceBytes=Buffer.byteLength(JSON.stringify(source),'utf8')
    assert.ok(sourceBytes>24000,`broker source ${sourceBytes} bytes must exceed budget`)
    assert.equal(source.source,'intent-journal')
    assert.deepEqual(counts(source),[1,1,1])
    const firstRaw=await observe('watch')
    const first=JSON.parse(firstRaw)
    assert.equal(first.ok,true)
    assert.equal(first.view,'watch')
    assert.ok(Buffer.byteLength(firstRaw,'utf8')<=24000)
    assert.equal(first.data.truncated,true)
    assert.ok(Object.values(first.data.omitted.periods).some(n=>n>0))
    assert.deepEqual(first.data,expectedBounded(source,first.data.omitted))
    const db=stateFile+'.watch.test.sqlite'
    const history=readFileSync(db)
    const text=await observe('watch','text')
    const secondRaw=await observe('watch')
    const second=JSON.parse(secondRaw)
    assert.equal(second.ok,true)
    assert.deepEqual(second.data,first.data)
    assert.ok(Buffer.byteLength(secondRaw,'utf8')<=24000)
    assert.deepEqual(readFileSync(db),history,'watch read must not add samples')
    assert.deepEqual(readFileSync(paperFile),paperBytes)
    const after=await snapshot()
    assert.deepEqual(after.simulationWatch,source)
    assert.deepEqual(counts(after.simulationWatch),[1,1,1])
    assert.match(text,/仅插件记录，不代表长桥模拟账户全量订单。待跟踪 1，结果待核对 1。/)
    assert.match(text,/其中 1 笔无法确认属于当前模拟凭证，请核对原账户流水。/)
    assert.match(text,/请先核对订单，不要重复提交。/)
    assert.doesNotMatch(text,/已识别本地模拟挂单|local-ledger/)
    assert.doesNotMatch(JSON.stringify(first),/private|alpha|beta|paperRef|[a-f0-9]{64}|local-ledger/)
    assert.doesNotMatch(text,/private|alpha|beta|paperRef|[a-f0-9]{64}/)
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
    writeFileSync(credentialsFile,JSON.stringify({...creds('broken'),accessToken:fakeToken('quote')}))
    await beat()
    const unavailable=await watch()
    assert.equal(unavailable.unavailable,true)
    assert.deepEqual(unavailable.coverage,{available:false})
    assert.equal(unavailable.pending,undefined)
    assert.equal(unavailable.truncated,undefined)
    assert.equal(unavailable.omitted,undefined)
    assert.deepEqual(unavailable.transitions,[])
    assert.doesNotMatch(JSON.stringify(unavailable),/private|alpha|beta|paperRef|P000001|local-ledger/)
    const unavailableText=await observe('watch','text')
    assert.match(unavailableText,/只读检查暂不可用或已过期/)
    assert.doesNotMatch(unavailableText,/已识别本地模拟挂单|待跟踪/)
    rotate('alpha');await beat()
    assert.deepEqual(counts(await watch()),[1,1,1])
    const switched=await app.call('/api/longbridge-trader/mode',{method:'POST',body:{mode:'paper'}})
    assert.equal(switched.status,200,switched.text.slice(0,150))
    const local=await watch()
    assert.equal(local.source,'local-ledger')
    assert.equal(local.pending,0)
    assert.doesNotMatch(JSON.stringify(local),/private|paperRef|intent-journal/)
    assert.doesNotMatch(await observe('watch','text'),/不代表长桥模拟账户全量订单/)
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
    await app.stop();await app.close()
    app=await boot({...config,paperOnly:false,testNow:sunday,stateFile:join(root,'watch-unlocked-state.json')})
    await assert.rejects(()=>observe('watch'),/锁定实盘/)
    await assert.rejects(()=>observe('watch','text'),/锁定实盘/)
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
  } finally { mock.timers.reset() }
})
s.test('fixed-clock watch JSON samples record source and tool sizes and stay parseable', async () => {
  const ledgerText = JSON.stringify(trialLedger().state)
  const points = [
    ['2026-12-14 10:45', Date.parse('2026-12-14T10:45:00+08:00')],
    ['2026-12-15 18:38', Date.parse('2026-12-15T18:38:00+08:00')],
    ['2026-12-17 15:26', Date.parse('2026-12-17T15:26:00+08:00')],
    ['2026-12-20 23:59', Date.parse('2026-12-20T23:59:00+08:00')],
    ['2026-12-21 00:00', Date.parse('2026-12-21T00:00:00+08:00')],
  ]
  const samples = []
  await app.stop(); await app.close(); app = null
  try {
    for (const [index, [label, at]] of points.entries()) {
      const stateFile = join(root, `watch-clock-${index}.json`)
      if (app) { await app.stop(); await app.close() }
      writeFileSync(paperFile, ledgerText)
      app = await boot({ ...config, stateFile, testNow: at })
      for (const damaged of [false, true]) {
        if (damaged) writeFileSync(paperFile, '{')
        const before = await snapshot()
        const source = before.simulationWatch
        const sourceBytes = Buffer.byteLength(JSON.stringify(source), 'utf8')
        const report = JSON.parse(await observe('report')).data
        const historyFile = stateFile + '.watch.test.sqlite'
        const historyBefore = readFileSync(historyFile)
        const paperBefore = readFileSync(paperFile)
        const output = await observe('watch', 'json')
        const text = await observe('watch', 'text')
        const reverseOutput = await observe('watch', 'json')
        const after = await snapshot()
        const reverseText = await observe('watch', 'text')
        const afterReport = JSON.parse(await observe('report')).data
        const toolBytes = Buffer.byteLength(output, 'utf8')
        let parsed = null, parseError = null
        try { parsed = JSON.parse(output) } catch (error) { parseError = error.message }
        samples.push({
          label, damaged, sourceBytes, toolBytes, parsed, parseError,
          source, afterSource: after.simulationWatch, output, reverseOutput,
          text, reverseText, report, afterReport, panelReport: before.paperReport,
          historySame: readFileSync(historyFile).equals(historyBefore),
          paperSame: readFileSync(paperFile).equals(paperBefore),
        })
      }
    }
    for (const sample of samples) {
      const name = `${sample.label} ${sample.damaged ? 'damaged' : 'normal'}`
      assert.equal(sample.parseError, null,
        `${name}: source ${sample.sourceBytes} bytes, tool ${sample.toolBytes} bytes, parse failed: ${sample.parseError}`)
      assert.ok(sample.toolBytes <= 24000,
        `${name}: source ${sample.sourceBytes} bytes, tool ${sample.toolBytes} bytes must fit 24000`)
    }
    for (const [index] of points.entries()) {
      const pair = samples.slice(index * 2, index * 2 + 2)
      const middle = index > 0 && index < points.length - 1
      for (const sample of pair) {
        const name = `${sample.label} ${sample.damaged ? 'damaged' : 'normal'}`
        if (middle) assert.ok(sample.sourceBytes > 24000, `${name}: source ${sample.sourceBytes} bytes is expected to exceed 24000`)
        else assert.ok(sample.sourceBytes <= 24000, `${name}: source ${sample.sourceBytes} bytes is expected to fit 24000`)
        const first = JSON.parse(sample.output), reverse = JSON.parse(sample.reverseOutput)
        assert.equal(first.ok, reverse.ok)
        assert.equal(first.view, reverse.view)
        assert.equal(first.bootId, reverse.bootId)
        assert.deepEqual(reverse.data, first.data, `${name}: reverse JSON data must match`)
        assert.equal(sample.reverseText, sample.text, `${name}: reverse text read must match`)
        assert.deepEqual(sample.afterSource, sample.source, `${name}: reverse snapshot must keep complete details`)
        assert.deepEqual(sample.panelReport, sample.report, `${name}: snapshot report must match period statistics`)
        assert.deepEqual(sample.afterReport, sample.report, `${name}: reading watch must not change period statistics`)
        assert.equal(sample.historySame, true, `${name}: reads must not add a sample`)
        assert.equal(sample.paperSame, true, `${name}: reads must not rewrite the ledger`)
        const expected = sample.parsed.data.omitted
          ? expectedBounded(sample.source, sample.parsed.data.omitted)
          : sample.source
        assert.deepEqual(sample.parsed.data, expected,
          `${name}: remaining details and omitted counts must match the complete source`)
        if (sample.damaged) {
          assert.equal(sample.parsed.data.unavailable, true, `${name}: damaged ledger must be unavailable`)
          assert.equal('pending' in sample.parsed.data, false, `${name}: damaged ledger must not report pending`)
        } else {
          assert.notEqual(sample.parsed.data.unavailable, true, `${name}: healthy ledger must not be unavailable`)
          assert.equal(sample.parsed.data.pending, 0, `${name}: healthy ledger has no pending orders`)
        }
        if (middle) {
          assert.equal(sample.parsed.data.truncated, true, `${name}: middle watch response must be marked truncated`)
          assert.ok(sample.parsed.data.omitted, `${name}: middle watch response must report omitted details`)
        } else {
          assert.equal(sample.parsed.data.truncated, undefined, `${name}: small watch response must not be truncated`)
          assert.equal(sample.parsed.data.omitted, undefined, `${name}: small watch response must not report omissions`)
        }
        if (!middle) {
          assert.deepEqual(sample.parsed.data, sample.source, `${name}: small response must keep the complete snapshot`)
          assert.deepEqual(sample.afterSource, sample.source, `${name}: reverse snapshot read must not change a small response`)
        }
      }
      if (middle) {
        const [normal, damaged] = pair
        assert.equal(normal.parsed.data.source, 'local-ledger')
        assert.equal(damaged.parsed.data.unavailable, true)
        assert.equal(normal.source.coverage.available, true)
        assert.equal(damaged.source.coverage.available, true)
      }
    }
    assert.equal(fake.state.submitted.length + fake.state.cancelled.length, 0)
  } finally {
    if (!app) { app = await boot({ ...config, stateFile: join(root, 'watch-clock-final.json'), testNow: now }) }
  }
})
s.test('the first in-budget week read after an oversized read restores complete watch details', async () => {
  await app.stop(); await app.close(); app = null
  const ledgerText = JSON.stringify(trialLedger().state)
  writeFileSync(paperFile, ledgerText)
  const stateFile = join(root, 'watch-week-switch.json')
  const sunday = Date.parse('2026-12-20T23:59:00+08:00')
  const monday = Date.parse('2026-12-21T00:00:00+08:00')
  mock.timers.enable({ apis: ['Date', 'setInterval'], now: sunday })
  try {
    app = await boot({ ...config, stateFile, testNow: undefined })
    const sundaySource = (await snapshot()).simulationWatch
    assert.ok(Buffer.byteLength(JSON.stringify(sundaySource), 'utf8') > 24000,
      'Sunday source must exceed the tool budget')
    const historyFile = stateFile + '.watch.sqlite'
    const historyBefore = readFileSync(historyFile)
    const oversized = JSON.parse(await observe('watch', 'json'))
    assert.equal(oversized.data.truncated, true)
    assert.ok(oversized.data.omitted)
    assert.deepEqual(oversized.data, expectedBounded(sundaySource, oversized.data.omitted))
    assert.deepEqual((await snapshot()).simulationWatch, sundaySource,
      'the oversized read must not trim the snapshot')
    assert.deepEqual(readFileSync(historyFile), historyBefore,
      'the oversized read must not add a history sample')
    mock.timers.tick(60000)
    await new Promise(resolve => setImmediate(resolve))
    const mondayTool = JSON.parse(await observe('watch', 'json'))
    const mondayPanel = await snapshot()
    const mondaySource = mondayPanel.simulationWatch
    assert.ok(Buffer.byteLength(JSON.stringify(mondaySource), 'utf8') <= 24000,
      'the first Monday source must fit the tool budget')
    assert.equal(mondayTool.data.truncated, undefined, 'new week must not keep truncated marker')
    assert.equal(mondayTool.data.omitted, undefined, 'new week must not keep omitted counts')
    assert.deepEqual(mondayTool.data, mondaySource, 'new week must restore full details')
    assert.equal(mondaySource.at, monday)
    for (const window of ['week', 'day']) {
      for (const market of mondaySource.coverage[window].markets) {
        assert.ok(Array.isArray(market.periods) && market.periods.length === 0,
          `${window}/${market.market} real empty arrays must remain empty arrays`)
      }
    }
    assert.deepEqual(mondayPanel.simulationWatch, mondaySource)
    assert.deepEqual(JSON.parse(await observe('watch', 'json')).data, mondaySource,
      'repeated in-budget read must remain complete')
    assert.equal(fake.state.submitted.length + fake.state.cancelled.length, 0)
  } finally { mock.timers.reset() }
})
s.test('observation evaluation states repeat costs once, refuses drift or privilege changes, and writes nothing', async () => {
  await app.stop(); await app.close(); app = null
  const at = Date.parse('2026-12-10T10:00:00+08:00')
  const base = Date.parse('2026-12-08T10:00:00+08:00')
  const iso = ms => new Date(ms).toISOString()
  const filled = (seq, side, symbol, currency, price, qty, fee, ms) => ({
    id: `P${String(seq).padStart(6,'0')}`, symbol, currency, mode:'paper', book:'paper', status:'Filled', side, effect:side,
    createdAt:iso(ms-1000), filledAt:iso(ms), quantity:qty, filledQuantity:qty, avgFillPrice:price,
    notional:price*qty, filledNotional:price*qty, fees:{total:fee}, feesTotal:fee, realizedPnl:0,
    note:'PRIVATE-R5-NOTE', confirmCode:'PRIVATE-R5-TOKEN', claimedConfidence:0.95,
    evidenceSnapshot:[{tier:'filing',freshness:1,site:'PRIVATE-R5-SITE',direction:'bullish',verified:true}],
  })
  const orders = [
    filled(1,'Buy','700.HK','HKD',100,10,2,base+1000),
    filled(2,'Sell','700.HK','HKD',102,10,2,base+2000),
    filled(3,'Buy','700.HK','HKD',100,10,3,base+3000),
    filled(4,'Sell','700.HK','HKD',103,10,3,base+4000),
    filled(5,'Buy','AAPL.US','USD',100,10,1,base+5000),
    filled(6,'Sell','AAPL.US','USD',101,10,1,base+6000),
    filled(7,'Buy','AAPL.US','USD',100,10,2,base+7000),
    filled(8,'Sell','AAPL.US','USD',100.5,10,8,base+8000),
    filled(9,'Buy','AAPL.US','USD',100,5,1,base+9000),
    filled(10,'Sell','AAPL.US','USD',102,5,1,base+10000),
    { id:'P000099', symbol:'700.HK', currency:'HKD', mode:'paper', book:'paper', status:'New', side:'Buy',
      createdAt:iso(base+11000), quantity:5, filledQuantity:0, avgFillPrice:100, notional:500, expiresAt:at+3600000,
      note:'PRIVATE-R5-NOTE', confirmCode:'PRIVATE-R5-TOKEN' },
  ]
  const ledgerText = JSON.stringify({ version:3, seq:100, createdAt:iso(base-60000), cash:{HKD:1040,USD:1011},
    positions:{}, shorts:{}, realized:{}, adjustments:[], orders })
  const r5File = join(root,'r5-observe-paper.json')
  const r5StateFile = join(root,'r5-observe-state.json')
  writeFileSync(r5File, ledgerText)
  app = await boot({ ...config, stateFile:r5StateFile, paperFile:r5File, paperInitialCash:{HKD:1000,USD:1000}, testNow:at })
  const paperBefore = readFileSync(r5File)
  assert.equal(paperBefore.toString('utf8'), ledgerText, 'the fixture must stay exactly as written')
  await snapshot()
  const historyFile = r5StateFile + '.watch.test.sqlite'
  const historyBefore = readFileSync(historyFile)
  const brokerBefore = JSON.stringify(fake.state)

  const rawJson = await observe('evaluation','json')
  assert.equal(typeof rawJson, 'string')
  const first = JSON.parse(rawJson)
  const data = first.data
  assert.equal(data.available, true)
  assert.equal(data.asOf, new Date(at).toISOString())
  assert.equal(data.since, iso(base-60000))
  assert.deepEqual(data.byCurrency.map(r => r.currency), ['HKD','USD'])
  const [hkd, usd] = data.byCurrency
  assert.equal(hkd.fills, 4)
  assert.equal(hkd.fees, 10)
  assert.equal(hkd.completedCycles, 2)
  assert.equal(hkd.lossCycles, 0)
  assert.equal(hkd.sameDayCycles, 2)
  assert.equal(hkd.positiveToLossAfterFees, 0)
  assert.equal(hkd.review.beforeFees, 50)
  assert.equal(hkd.review.fees, 10)
  assert.equal(hkd.review.netPnl, 40)
  assert.deepEqual(hkd.intraday, { trips:2, repeats:1, repeatedSymbolDays:1, maxPerSymbolDay:2 })
  assert.deepEqual(hkd.repeatCosts, { beforeFees:30, fees:6, netPnl:24, feeReversals:0 })
  assert.equal(usd.fills, 6)
  assert.equal(usd.fees, 14)
  assert.equal(usd.completedCycles, 3)
  assert.equal(usd.lossCycles, 1)
  assert.equal(usd.sameDayCycles, 3)
  assert.equal(usd.positiveToLossAfterFees, 1)
  assert.equal(usd.review.beforeFees, 25)
  assert.equal(usd.review.fees, 14)
  assert.equal(usd.review.netPnl, 11)
  assert.deepEqual(usd.intraday, { trips:3, repeats:2, repeatedSymbolDays:1, maxPerSymbolDay:3 })
  assert.deepEqual(usd.repeatCosts, { beforeFees:15, fees:12, netPnl:3, feeReversals:1 })
  for (const row of [data, first]) {
    assert.doesNotMatch(JSON.stringify(row), /700\.HK|AAPL\.US|P0000|PRIVATE-R5|fake-secret/)
  }

  const text = await observe('evaluation','text')
  assert.equal(typeof text, 'string')
  assert.match(text, /HKD 第二次及以后往返：扣费前 30\.00，费用 6\.00，扣费后 24\.00，由盈转亏 0 次。已包含在账户流水中，请勿相加。/)
  assert.match(text, /USD 第二次及以后往返：扣费前 15\.00，费用 12\.00，扣费后 3\.00，由盈转亏 1 次。已包含在账户流水中，请勿相加。/)
  assert.match(text, /已结束 2 轮，亏损 0 轮，日内往返 2 轮，扣费后由盈转亏 0 轮。/)
  assert.match(text, /已结束 3 轮，亏损 1 轮，日内往返 3 轮，扣费后由盈转亏 1 轮。/)
  assert.match(text, /按单个标的另计：日内往返 2 次，其中同一标的同日第二次及以后 1 次。建议核对交易理由和费用，不据此判定过度交易。/)
  assert.match(text, /按单个标的另计：日内往返 3 次，其中同一标的同日第二次及以后 2 次。建议核对交易理由和费用，不据此判定过度交易。/)
  assert.match(text, /HKD 成交订单 4，拒单 0，费用 10\.00/)
  assert.match(text, /USD 成交订单 6，拒单 0，费用 14\.00/)
  assert.match(text, /已结束回合：扣费前 50\.00，费用 10\.00，扣费后 40\.00。/)
  assert.match(text, /已结束回合：扣费前 25\.00，费用 14\.00，扣费后 11\.00。/)
  assert.doesNotMatch(text, /700\.HK|AAPL\.US|P0000|PRIVATE-R5|fake-secret/)
  for (const row of data.byCurrency) {
    const expected = `${row.currency} 第二次及以后往返：扣费前 ${row.repeatCosts.beforeFees.toFixed(2)}，费用 ${row.repeatCosts.fees.toFixed(2)}，扣费后 ${row.repeatCosts.netPnl.toFixed(2)}，由盈转亏 ${row.repeatCosts.feeReversals} 次。已包含在账户流水中，请勿相加。`
    assert.equal(text.split(expected).length - 1, 1, `${row.currency} repeat cost line must appear once`)
  }

  const watch = JSON.parse(await observe('watch','json')).data
  assert.equal(watch.source, 'local-ledger')
  assert.equal(watch.pending, 1)
  assert.ok(watch.unavailable !== true)
  assert.match(await observe('watch','text'), /已识别本地模拟挂单 1/)

  const repeated = JSON.parse(await observe('evaluation','json'))
  assert.deepEqual(repeated.data, data, 'reverse/repeated JSON read must be identical')
  assert.equal(typeof repeated, 'object')
  assert.equal(await observe('evaluation','text'), text, 'reverse/repeated text read must be identical')
  assert.deepEqual(readFileSync(historyFile), historyBefore, 'reads must not append watch history')
  assert.equal(readFileSync(r5File).toString('utf8'), ledgerText, 'reads must not rewrite the paper ledger')
  assert.equal(JSON.stringify(fake.state), brokerBefore, 'evaluating and noticing a local ledger must not call the broker')
  assert.equal(fake.state.submitted.length + fake.state.cancelled.length, 0)

  const drifted = ledgerText.replace('"seq":100', '"seq":101')
  assert.notEqual(drifted, ledgerText)
  writeFileSync(r5File, drifted)
  const drift = JSON.parse(await observe('evaluation','json')).data
  assert.equal(drift.available, false)
  assert.equal(drift.code, 'DIVERGED')
  assert.equal(Object.hasOwn(drift, 'byCurrency'), false)
  assert.equal(Object.hasOwn(drift, 'repeatCosts'), false)
  assert.doesNotMatch(JSON.stringify(drift), /30\.00|24\.00|15\.00|12\.00|700\.HK|AAPL\.US|P0000|PRIVATE-R5|repeatCosts/)
  const driftText = await observe('evaluation','text')
  assert.match(driftText, /本地模拟暂不评价：无法确认磁盘账本与当前记录一致，请先核对，不要重复提交。/)
  assert.doesNotMatch(driftText, /第二次及以后往返|30\.00|24\.00|15\.00|12\.00|700\.HK|AAPL\.US|P0000|PRIVATE-R5/)
  assert.equal(await observe('evaluation','text'), driftText, 'repeated drift read must not surface old values')

  writeFileSync(r5File, ledgerText)
  assert.deepEqual(JSON.parse(await observe('evaluation','json')).data, data, 'recovered ledger must reproduce the first read')
  assert.equal(await observe('evaluation','text'), text, 'recovered text must match the first read')
  const watchAgain = JSON.parse(await observe('watch','json')).data
  assert.equal(watchAgain.source, 'local-ledger')
  assert.equal(watchAgain.pending, 1, 'recovery keeps the unresolved local-order reminder')
  assert.ok(watchAgain.unavailable !== true)
  assert.equal(readFileSync(r5File).toString('utf8'), ledgerText)
  assert.equal(JSON.stringify(fake.state), brokerBefore, 'drift and recovery must also stay local')

  const switched = await app.call('/api/longbridge-trader/mode', { method:'POST', body:{ mode:'broker-paper' } })
  assert.equal(switched.status, 200, switched.text.slice(0,200))
  const rejectWithoutCosts = async format => {
    let error
    await observe('evaluation', format).then(
      () => assert.fail(`evaluation ${format} must be refused outside the unlocked local simulator`),
      e => { error = e })
    assert.match(error.message, /仅支持本地模拟/)
    assert.doesNotMatch(error.message, /30\.00|24\.00|15\.00|12\.00|700\.HK|AAPL\.US|P0000|PRIVATE-R5|repeatCosts/)
  }
  await rejectWithoutCosts('json')
  await rejectWithoutCosts('text')
  assert.equal(readFileSync(r5File).toString('utf8'), ledgerText, 'mode switch and refusals must not rewrite the paper ledger')
  assert.equal(fake.state.submitted.length + fake.state.cancelled.length, 0)

  await app.stop(); await app.close(); app = null
  app = await boot({ ...config, stateFile:join(root,'r5-unlocked-state.json'), paperFile:r5File, paperInitialCash:{HKD:1000,USD:1000},
    paperOnly:false, testNow:at })
  await rejectWithoutCosts('json')
  await rejectWithoutCosts('text')
  assert.equal(readFileSync(r5File).toString('utf8'), ledgerText, 'unlocked reads must not rewrite the paper ledger')
  assert.equal(fake.state.submitted.length + fake.state.cancelled.length, 0)
})
try { await s.run() } finally { if (app) { await app.stop(); await app.close() } fake.restore(); cleanup() }

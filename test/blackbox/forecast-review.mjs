// Only static local ledgers and a fake broker. Never request a forecast write.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { boot, cleanup, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { suite } from '../unit/_harness.mjs'

const s = suite('blackbox-forecast-review'), fake = installFakeBroker()
const path = key => join(home(),`${key}.json`)
const day = 86400000, at = Date.now() - 1000
function entry(seq, age, win) {
  const dueAt = at - age*day, createdAt = dueAt-day
  return { id:`F${String(seq).padStart(6,'0')}`, role:'short', symbol:'SECRET.HK', pipelineId:'SECRET', thesis:'SECRET',
    direction:'up', basePrice:100, baseSource:'market', priceSource:'长桥 CLI', targetPrice:null,
    confidence:0.9, effectiveConfidence:0.7, horizonDays:1, createdAt, basisAt:createdAt, dueAt, settledAt:dueAt,
    outcome:win?'win':'loss', actualPrice:win?110:90, returnPct:win?0.1:-0.1 }
}
const items = [entry(1,2,true),entry(2,10,false),{...entry(3,2,false),priceSource:'调用方提供'}]
writeFileSync(path('forecasts'),JSON.stringify({version:1,seq:3,items}))
writeFileSync(path('token'),JSON.stringify({appKey:'fake',appSecret:'fake',accessToken:fakeToken('paper')}))
const config = { mode:'paper', paperOnly:true, toolExposure:'read-only', watchdog:{enabled:false},
  useCli:false, publicQuotes:false, allowBrokerPaperReadOnly:true, allowBrokerPaperOrders:false,
  paperCredentialsFile:path('token'), forecastsFile:path('forecasts'), learningFile:path('learning'), paperFile:path('paper'), evidenceFile:path('evidence') }
let app = await boot(config)
const report = days => app.tools.get('lb_outlook').execute({days},{})
const performance = () => app.tools.get('lb_performance').execute({},{})
const snapshot = () => ['forecasts','learning','paper','evidence'].map(key => existsSync(path(key)) ? readFileSync(path(key)) : null)
const initial = snapshot()
s.test('registered read-only tool uses one population and never ingests, settles or exposes records',async()=>{
  assert.equal(app.tools.has('lb_forecast'),false)
  assert.equal(app.tools.has('lb_learn'),false)
  const week = await report(7), month = await report(30)
  assert.match(week,/按结算时间计分 1 条/)
  assert.match(week,/0\.0100→0\.0900/)
  assert.match(week,/窗口前结算 1 条/)
  assert.doesNotMatch(week,/高把握判断出错/)
  assert.match(month,/按结算时间计分 2 条/)
  assert.match(month,/0\.4100→0\.2900/)
  assert.match(month,/高把握判断出错/)
  assert.doesNotMatch(week+month,/SECRET|F00000|NaN|Infinity/)
  assert.deepEqual(snapshot(),initial)
})
async function drift(key, bytes, verify) {
  const file = path(key), original = existsSync(file) ? readFileSync(file) : null
  try {
    if (bytes === null) unlinkSync(file)
    else writeFileSync(file,bytes)
    const changed = snapshot()
    await verify()
    assert.deepEqual(snapshot(),changed,'review must not fix or quarantine a changed source')
  } finally {
    if (original) writeFileSync(file,original)
    else if (existsSync(file)) unlinkSync(file)
  }
}
s.test('both tools withhold the local book on disk-only changes and resume after exact restoration', async()=>{
  const book = JSON.parse(readFileSync(path('paper'),'utf8'))
  book.cash.HKD++
  for (const bytes of [JSON.stringify(book),'{SECRET',null]) await drift('paper',bytes,async()=>{
    for (const response of [await performance(),await report(30)]) {
      assert.match(response,/模拟账本无法核对/)
      assert.doesNotMatch(response,/SECRET|计分|Brier|胜率|笔成交|证据库：/)
    }
  })
  assert.match(await performance(),/笔成交/)
  assert.match(await report(30),/0\.4100→0\.2900/)
})
s.test('changed forecast outcome or invalid file cannot use the original scores; pool-only numbers stay independent',async()=>{
  const revised = [entry(1,2,true),entry(2,10,true),items[2]]
  for (const bytes of [JSON.stringify({version:1,seq:3,items:revised}),'{SECRET',null]) await drift('forecasts',bytes,async()=>{
    const text=await report(30)
    assert.match(text,/预判记录无法核对/)
    assert.doesNotMatch(text,/Brier|SECRET|计分|笔成交|证据库：/)
    assert.match(await performance(),/笔成交/)
  })
  await drift('forecasts',JSON.stringify({items,seq:3,version:1},null,4),async()=>{
    assert.match(await report(30),/0\.4100→0\.2900/)
  })
})
s.test('an initially absent source is not permission to ignore new data or unreadable evidence',async()=>{
  for (const bytes of ['{SECRET',JSON.stringify({version:1,seq:1,items:[{title:'SECRET'}]})]) await drift('evidence',bytes,async()=>{
    const text=await report(30)
    assert.match(text,/证据记录无法核对/)
    assert.doesNotMatch(text,/Brier|SECRET|计分|笔成交|证据库：/)
  })
  assert.match(await report(30),/证据记录无法核对/,'once observed, disappearance is not evidence of an empty file')
  await drift('evidence',JSON.stringify({version:1,seq:0,items:[]}),async()=>{
    assert.match(await report(30),/0\.4100→0\.2900/)
  })
  assert.match(await report(30),/证据记录无法核对/)
})
s.test('same result after restart; broker paper receives no local scores', async()=>{
  await drift('evidence',JSON.stringify({version:1,seq:0,items:[]}),async()=>{
    const prior = await report(30)
    assert.match(prior,/0\.4100→0\.2900/)
    await app.stop(); await app.close()
    app = await boot(config)
    assert.equal(await report(30),prior)
  })
  assert.match(await report(30),/证据记录无法核对/)
  const response = await app.call('/api/longbridge-trader/mode',{method:'POST',body:{mode:'broker-paper'}})
  assert.equal(response.status,200)
  const other = await report(30)
  assert.match(other,/仅在本地模拟模式/)
  assert.doesNotMatch(other,/SECRET|计分|Brier|0\.4100/)
  assert.deepEqual(snapshot(),initial)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
s.test('a changed verification flag with identical count and sequence cannot keep the old outlook',async()=>{
  await app.stop(); await app.close()
  const record = {id:'E000001', verified:true, title:'SECRET', tier:'wire', publishedAt:at}
  const file = path('source'), original = JSON.stringify({seq:1,items:[record]})
  writeFileSync(file, original)
  app = await boot({...config,evidenceFile:file,stateFile:path('source-state')})
  assert.match(await report(30),/0\.4100→0\.2900/)
  for (const revision of [{seq:1,items:[{...record,verified:false}]},{seq:2,items:[record]},{version:2,seq:1,items:[record]}]) {
    const bytes=JSON.stringify(revision)
    writeFileSync(file,bytes)
    const text=await report(30)
    assert.match(text,/证据记录无法核对/)
    assert.doesNotMatch(text,/Brier|SECRET|笔成交/)
    assert.equal(readFileSync(file,'utf8'),bytes)
  }
  writeFileSync(file,original)
  assert.match(await report(30),/0\.4100→0\.2900/)
})
s.test('startup recovery is not a clean empty ledger; reporting never quarantines a file itself',async()=>{
  await app.stop(); await app.close()
  writeFileSync(path('broken'),'{SECRET')
  app = await boot({...config,forecastsFile:path('broken'),stateFile:path('recovery-state')})
  assert.equal(existsSync(path('broken')),false,'startup performed existing quarantine')
  const text=await report(30)
  assert.match(text,/预判记录无法核对/)
  assert.doesNotMatch(text,/计分|Brier|SECRET|笔成交/)
  assert.equal(existsSync(path('broken')),false)
  assert.deepEqual(snapshot(),initial)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
try { await s.run() } finally { await app.stop(); await app.close(); fake.restore(); cleanup() }

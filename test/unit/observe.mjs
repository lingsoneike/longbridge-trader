import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createObserveTool } from '../../lib/tools/observe.js'

const NOW = 1_800_000_000_000
const base = () => ({
  effectiveMode: () => 'paper',
  startedAt: NOW - 65_000,
  now: () => NOW,
  reconcile: () => ({ checked: true, revision: 3, unknown: 1, lastError: null }),
  unresolvedIntents: () => 2,
  locks: () => [{ venue: 'local', scope: 'global', code: 'STOPLOSS_GUARD', until: NOW + 60_000, reason: '3 笔亏损' }],
  watchdog: () => ({ circuit: null, lastError: null, lastRunAt: NOW - 5_000 }),
  audit: () => ({ sinceBoot: { calls: 12, errors: 1, slow: 0 }, recent: () => [{ seq: 12, at: new Date(NOW - 1_000).toISOString(), tool: 'lb_quote', ok: true, ms: 12 }] }),
  learning: { samples: [{ win: true }], generation: 2, history: [{ generation: 2, metrics: { brier: 0.2 } }] },
  currentModel: () => ({ label: 'fitted-v2', capSpan: 0.42 }),
  fitSamples: (samples) => ({ usable: samples, weak: 0 }),
  settings: { watchdog: { enabled: true } },
  bootId: () => 'boot-1',
})

const s = suite('unit-observe')

s.test('health text names the mode, locks and boot counters', async () => {
  const tool = createObserveTool(base())
  const text = await tool({})
  assert.match(text, /mode=paper/)
  assert.match(text, /STOPLOSS_GUARD|3 笔亏损/)
  assert.match(text, /12 次/)
})

s.test('json health carries schema, bootId and structured locks', async () => {
  const tool = createObserveTool(base())
  const payload = JSON.parse(await tool({ format: 'json' }))
  assert.equal(payload.ok, true)
  assert.equal(payload.view, 'health')
  assert.equal(payload.bootId, 'boot-1')
  assert.equal(payload.schemaVersion, 1)
  assert.equal(payload.data.mode, 'paper')
  assert.equal(payload.data.reconcile.revision, 3)
  assert.deepEqual(payload.data.locks, [{ venue: 'local', scope: 'global', code: 'STOPLOSS_GUARD', until: NOW + 60_000 }])
})

s.test('json events expose a monotonic cursor', async () => {
  const deps = base()
  deps.audit = () => ({
    sinceBoot: { calls: 1, errors: 0, slow: 0 },
    recent: () => [
      { seq: 7, at: new Date(NOW - 2_000).toISOString(), tool: 'lb_status', ok: true, ms: 3 },
      { seq: 8, at: new Date(NOW - 1_000).toISOString(), tool: 'lb_quote', ok: false, code: 'QUOTE_FAILED', ms: 4 },
    ],
  })
  const tool = createObserveTool(deps)
  const payload = JSON.parse(await tool({ view: 'events', format: 'json', since: 7 }))
  assert.equal(payload.data.events.length, 1)
  assert.equal(payload.data.events[0].seq, 8)
  assert.equal(payload.data.nextCursor, 8)
})

s.test('json learning reports the model generation and cap span', async () => {
  const tool = createObserveTool(base())
  const payload = JSON.parse(await tool({ view: 'learning', format: 'json' }))
  assert.equal(payload.data.samples, 1)
  assert.equal(payload.data.generation, 2)
  assert.equal(payload.data.capSpan, 0.42)
})

s.test('an unknown view is refused in both formats', async () => {
  const tool = createObserveTool(base())
  await assert.rejects(() => tool({ view: 'nope' }), /view 只能是/)
  await assert.rejects(() => tool({ view: 'nope', format: 'json' }), /view 只能是/)
})

s.test('poll a burst in order, surface a truncated ring and never expose raw fields', async () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ seq: i+4, at: new Date(NOW).toISOString(), tool: 'call_'+i, ok: true, secret:'private' }))
  const tool = createObserveTool({ ...base(), audit:()=>({recent:rows.slice(-5)}), recentEvents: n=>rows.slice(-n) })
  async function page(since) { return JSON.parse(await tool({view:'events',format:'json',since,limit:3})).data }
  const first = await page(1)
  assert.deepEqual(first.events.map(x=>x.seq), [4,5,6])
  assert.equal(first.gap,true)
  assert.equal(first.more,true)
  assert.doesNotMatch(JSON.stringify(first),/private/)
  const second = await page(first.nextCursor)
  assert.deepEqual(second.events.map(x=>x.seq),[7,8,9])
  assert.equal(second.gap,false)
  assert.equal((await page(second.nextCursor)).more,false)
  assert.equal((await page()).nextCursor,12)
  assert.equal((await page(NOW)).nextCursor,6)
  assert.deepEqual((await page(NOW+1)).events,[])
  assert.match(await tool({view:'events',since:1,limit:3}),/缓存范围[\s\S]*since=6[\s\S]*call_0/)
})

s.test('teams require the locked simulator and a matching source',async()=>{
  for(const [mode,locked] of [['live',true],['paper',false],['broker-paper',false]]) {
    let calls=0
    const tool=createObserveTool({...base(),effectiveMode:()=>mode,settings:{paperOnly:locked},teams:()=>{calls++}})
    await assert.rejects(()=>tool({view:'teams'}),/锁定实盘/)
    assert.equal(calls,0)
  }
  const mixed=createObserveTool({...base(),settings:{paperOnly:true},teams:()=>({mode:'broker-paper'})})
  await assert.rejects(()=>mixed({view:'teams',format:'json'}),/尚未核实/)
})
s.test('a previous report never falls back to today from an older provider or another mode', async()=>{
  let calls=0
  const report=()=>{calls++;return {available:true,day:{},week:{}}}
  for(const mode of ['broker-paper','live','paper']) {
    const tool=createObserveTool({...base(),effectiveMode:()=>mode,settings:{paperOnly:true},report})
    for(const format of ['json','text']) await assert.rejects(()=>tool({view:'report',period:'previous',format}),
      mode==='paper'?/上期报告尚未核实/:/仅支持本地模拟/)
  }
  assert.equal(calls,2)
})
await s.run()

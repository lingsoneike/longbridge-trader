import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createPerformanceHandler } from '../../lib/tools/performance.js'

const s = suite('tools/performance')
const paper = { state: { orders: [] } }
const pipelines = { items: [] }

function make(overrides = {}) {
  return createPerformanceHandler({
    scope: () => ({mode:'paper',epoch:1}),
    checkedLocalLedger: () => paper,
    optionalQuotes: async () => ({ '700.HK': { lastDone: 400 } }),
    performanceOf: (state, opts) => ({ days: opts.days, pools: {} }),
    performanceReport: (perf, extra) => `days=${perf.days} pips=${extra.pipelines.items.length}`,
    paper,
    pipelines,
    ...overrides,
  })
}

s.test('broker-paper refuses instead of reporting the local ledger as broker truth', async () => {
  await assert.rejects(make({ scope:()=>({mode:'broker-paper',epoch:2}) })(), /MODE_BROKER_PAPER/)
})

s.test('days defaults to 30 and is clamped into 1..365', async () => {
  assert.equal(await make()({}), 'days=30 pips=0')
  assert.match(await make()({ days: 0 }), /days=30/)
  assert.match(await make()({ days: '9999' }), /days=365/)
  assert.match(await make()({ days: -4 }), /days=1/)
})

s.test('an unavailable quote source still produces a report', async () => {
  const text = await make({ optionalQuotes: async () => null })()
  assert.match(text, /days=30/)
})

s.test('report receives the paper ledger and pipelines unchanged', async () => {
  let seen = null
  await make({
    performanceReport: (perf, extra) => {
      seen = extra
      return 'ok'
    },
  })({ days: 7 })
  assert.equal(seen.positions, paper.state)
  assert.equal(seen.pipelines, pipelines)
  assert.equal(seen.days, 7)
})

s.test('a mode change during quotes invalidates the report even when already back in paper',async()=>{
  for(const mode of ['broker-paper','paper']) {
    let active={mode:'paper',epoch:1}
    const run=make({scope:()=>active,optionalQuotes:async()=>{active={mode,epoch:3}}})
    assert.match(await run(),/已作废/)
  }
})
s.test('an unverifiable ledger stops quotes and a late mismatch stops calculation',async()=>{
  for (const before of [true,false]) {
    let changed=before, fetched=false
    const run=make({checkedLocalLedger:()=>changed?null:paper,optionalQuotes:async()=>{fetched=true;changed=true}})
    assert.match(await run(),/模拟账本无法核对/)
    assert.equal(fetched,!before)
  }
})
s.test('a real in-memory replacement during quotes cannot reuse the old price map',async()=>{
  const local={state:{orders:[],createdAt:'first'}}
  const run=make({paper:local,checkedLocalLedger:()=>local,optionalQuotes:async()=>{local.state.createdAt='second'}})
  assert.match(await run(),/账本已更新.*已作废/)
})
s.test('unknown mode withholds the report and a live shadow view cannot cross into local paper',async()=>{
  assert.match(await make({scope:()=>({mode:null}),optionalQuotes:()=>assert.fail('no quotes')})(),/已作废/)
  let mode='live'
  const run=make({scope:()=>({mode,epoch:1}),optionalQuotes:async()=>{mode='paper'}})
  assert.match(await run(),/已作废/)
})
await s.run()

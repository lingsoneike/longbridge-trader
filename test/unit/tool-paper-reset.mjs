import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createPaperReset } from '../../lib/tools/paper-reset.js'

const s = suite('tool-paper-reset')

function harness({ mode = 'paper', crews = [], expired = 0, persistFails = false } = {}) {
  const audits = []
  let reset = 0
  const persisted = { daily: { byCurrency: { HKD: {} } }, pipelineDaily: { byPipeline: { PL1: {} } } }
  const recentOrders = [{ fingerprint: 'a' }]
  const paper = {
    state: { cash: { HKD: 1_000_000, USD: 100_000 } },
    reset() {
      reset += 1
    },
  }
  const execute = createPaperReset({
    modeOf: () => mode,
    crews: { items: crews },
    expireOpenTickets: () => expired,
    paper,
    persisted,
    recentOrders,
    persistState: () => !persistFails,
    saveOrThrow: (label, ok) => {
      if (!ok) throw new Error(`${label} 没有写入`)
    },
    audit: (file, entry) => audits.push([file, entry]),
    auditFile: 'C:/audit.jsonl',
    money: (v) => Number(v).toLocaleString('en-US'),
    NL: '\n',
    now: () => Date.parse('2026-11-30T02:00:00Z'),
  })
  return { execute, audits, persisted, recentOrders, get reset() { return reset } }
}

s.test('broker-paper is refused before the confirm is even read', async () => {
  const h = harness({ mode: 'broker-paper' })
  await assert.rejects(() => h.execute({}), /MODE_BROKER_PAPER/)
  assert.equal(h.reset, 0)
})

s.test('the confirm phrase is required', async () => {
  const h = harness()
  await assert.rejects(() => h.execute({ confirm: 'reset' }), /CONFIRM_REQUIRED/)
  assert.equal(h.reset, 0)
})

s.test('live mode refuses because counters and confirm phrases are shared', async () => {
  const h = harness({ mode: 'live' })
  await assert.rejects(() => h.execute({ confirm: 'RESET' }), /MODE_LIVE/)
  assert.equal(h.reset, 0)
})

s.test('an open crew blocks the reset', async () => {
  const h = harness({ crews: [{ pipeline: 'PL000001' }, { pipeline: 'PL000002' }] })
  await assert.rejects(() => h.execute({ confirm: 'RESET' }), /CREW_SCOPE.*2 条管线的团队开着/)
  assert.equal(h.reset, 0)
})

s.test('a clean paper book resets ledger, counters, window and tickets', async () => {
  const h = harness({ expired: 2 })
  const text = await h.execute({ confirm: 'RESET' })
  assert.equal(h.reset, 1)
  assert.deepEqual(h.persisted.daily, { byCurrency: {} })
  assert.deepEqual(h.persisted.pipelineDaily, { byPipeline: {} })
  assert.equal(h.recentOrders.length, 0)
  assert.match(text, /模拟盘已重置：现金恢复为 HKD 1,000,000，USD 100,000/)
  assert.match(text, /同时作废了 2 张未执行的票据/)
  assert.equal(h.audits.length, 1)
  assert.equal(h.audits[0][1].event, 'paper.reset')
  assert.equal(h.audits[0][1].expiredTickets, 2)
})

await s.run()

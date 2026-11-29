import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createGuardTool } from '../../lib/tools/guard.js'

const s = suite('tools/guard')
const settings = { marketHolidays: [], minDriftPct: 0.05 }

function make(overrides = {}) {
  const audits = []
  const placed = []
  return {
    audits,
    placed,
    tool: createGuardTool({
      settings,
      NL: '\n',
      effectiveMode: () => 'paper',
      modeOf: () => 'paper',
      optionalQuotes: async () => ({ '700.HK': { lastDone: 400 } }),
      guardThresholds: () => ({ stopLossPct: -0.08, takeProfitPct: 0.2 }),
      maxHoldDaysOf: () => 0,
      crews: { items: [] },
      crewScope: () => ({ ok: true, pipeline: 'PL000001' }),
      guardScanDetailed: () => ({ rows: [], skipped: [] }),
      paper: { state: {} },
      guardSkippedLines: (skipped) => skipped.map((row) => `${row.symbol} 无行情，未评估`),
      guardEmptyMessage: () => '没有触发任何止损/止盈/持有到期条件。',
      describeGuardRow: (row) => `${row.symbol} 触发 ${row.triggers.join(',')}`,
      audit: (file, entry) => audits.push(entry),
      auditFile: '/tmp/audit.jsonl',
      sessionFor: () => ({ open: true, session: 'open', reason: '' }),
      sessionNow: () => 0,
      currencyOfSymbol: () => 'HKD',
      placePaper: async (order, quote, pool, meta) => {
        placed.push({ order, quote, pool, meta })
        return { ok: true, order: { id: `P${placed.length}` } }
      },
      qty: (n) => String(n),
      GUARD_REASONS: { STOP_LOSS: '止损', TAKE_PROFIT: '止盈', MAX_HOLD: '持有到期' },
      ...overrides,
    }),
  }
}

const row = { symbol: '700.HK', pool: 'short', pipelineId: 'PL000001', quantity: 100, side: 'long', triggers: ['STOP_LOSS'], currency: 'HKD' }

s.test('broker-paper has no local positions to scan', async () => {
  const { tool } = make({ effectiveMode: () => 'broker-paper' })
  await assert.rejects(() => tool({}), /MODE_BROKER_PAPER/)
})

s.test('only scan or apply are accepted', async () => {
  const { tool } = make()
  await assert.rejects(() => tool({ action: 'close' }), /action 只能是 scan 或 apply/)
})

s.test('scan reports triggers and the skipped note without placing orders', async () => {
  const { tool, placed } = make({
    guardScanDetailed: () => ({ rows: [row], skipped: [{ symbol: '9988.HK' }] }),
  })
  const text = await tool({})
  assert.match(text, /巡检结果（1 个仓位触发）：/)
  assert.match(text, /700\.HK 触发 STOP_LOSS/)
  assert.match(text, /9988\.HK 无行情，未评估/)
  assert.match(text, /要按市价平掉这些仓位：lb_guard action=apply/)
  assert.equal(placed.length, 0)
})

s.test('apply on a live account refuses to auto-close', async () => {
  const { tool } = make({
    modeOf: () => 'live',
    guardScanDetailed: () => ({ rows: [row], skipped: [] }),
  })
  await assert.rejects(() => tool({ action: 'apply' }), /GUARD_LIVE/)
})

s.test('a closed session is reported and audited, never queued', async () => {
  const { tool, placed, audits } = make({
    guardScanDetailed: () => ({ rows: [row], skipped: [] }),
    sessionFor: () => ({ open: false, session: 'closed', reason: '周末休市' }),
  })
  const text = await tool({ action: 'apply' })
  assert.match(text, /未平仓：700\.HK 周末休市/)
  assert.equal(placed.length, 0)
  assert.equal(audits.at(-1).event, 'guard.skipped')
})

s.test('open long sells, covered short buys, both audited', async () => {
  const shortRow = { ...row, symbol: '9988.HK', side: 'short', triggers: ['TAKE_PROFIT'] }
  const { tool, placed, audits } = make({
    guardScanDetailed: () => ({ rows: [row, shortRow], skipped: [] }),
  })
  const text = await tool({ action: 'apply' })
  assert.equal(placed.length, 2)
  assert.equal(placed[0].order.side, 'Sell')
  assert.equal(placed[1].order.side, 'Buy')
  assert.equal(placed[1].meta.allowShort, false)
  assert.match(text, /已平仓：700\.HK 100（止损）/)
  assert.equal(audits.filter((a) => a.event === 'guard.applied').length, 2)
})

s.run()

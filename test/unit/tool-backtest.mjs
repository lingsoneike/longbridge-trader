import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createBacktest } from '../../lib/tools/backtest.js'

const NL = '\n'
const money = (v) => `${Number(v).toFixed(2)} HKD`
const pct = (v) => `${(Number(v) * 100).toFixed(2)}%`
const price = (v) => Number(v).toFixed(2)
const signed = (v) => (Number(v) >= 0 ? `+${Number(v).toFixed(2)}` : Number(v).toFixed(2))
const ts = (v) => String(v)

function harness({ candles = [{ time: '2026-01-01', close: 100 }], result = null, cli = true, history = null } = {}) {
  const calls = []
  const saved = []
  const run = createBacktest({
    settings: { cliPath: 'fake' },
    ruleIds: ['ma', 'rsi', 'breakout'],
    cliReady: () => cli,
    cliKlineHistory: (...args) => {
      calls.push(['history', ...args])
      return history ?? candles
    },
    cliKlines: (...args) => {
      calls.push(['klines', ...args])
      return candles
    },
    explainError: (error) => `explained: ${error.message}`,
    runBacktest: () => {
      if (result) return result
      return {
        ok: true,
        bars: 120,
        from: '2026-01-01',
        to: '2026-06-30',
        finalEquity: 108000,
        totalReturn: 0.08,
        buyHoldReturn: 0.05,
        maxDrawdown: -0.04,
        trades: [
          { entryTime: '2026-02-01', exitTime: '2026-02-10', entryPrice: 100, exitPrice: 104, pnl: 400 },
        ],
        winRate: 1,
        realized: 400,
        commissionPaid: 12,
        feesPaid: 13,
      }
    },
    saveBacktest: (file, payload) => {
      saved.push([file, payload])
      return 3
    },
    defaultBacktestFile: () => '/tmp/backtest.json',
    money,
    pct,
    price,
    signed,
    ts,
    table: (rows) => rows.map((row) => row.join(' | ')).join(NL),
    NL,
  })
  return { run, calls, saved }
}

const s = suite('tool-backtest')

s.test('a missing CLI is refused before reading any kline', async () => {
  const h = harness({ cli: false })
  await assert.rejects(() => h.run({ symbol: '700.HK' }), /\[CLI_MISSING\]/)
  assert.equal(h.calls.length, 0)
})

s.test('symbol and rule are validated', async () => {
  const h = harness()
  await assert.rejects(() => h.run({ symbol: '  ' }), /symbol 不能为空/)
  await assert.rejects(() => h.run({ symbol: '700.HK', rule: 'magic' }), /\[BAD_RULE\] rule 只能是 ma \/ rsi \/ breakout/)
})

s.test('empty candles and CLI failures are reported with their codes', async () => {
  const h = harness({ candles: [] })
  await assert.rejects(() => h.run({ symbol: '700.HK' }), /\[NO_CANDLES\]/)
})

s.test('kline CLI exceptions are redacted through explainError', async () => {
  const calls = []
  const run = createBacktest({
    settings: {},
    ruleIds: ['ma'],
    cliReady: () => true,
    cliKlineHistory: () => {
      throw new Error('boom')
    },
    cliKlines: () => {
      calls.push('klines')
      return []
    },
    explainError: (error) => `explained: ${error.message}`,
    runBacktest: () => ({ ok: true }),
    saveBacktest: () => 1,
    defaultBacktestFile: () => '/tmp/backtest.json',
    money,
    pct,
    price,
    signed,
    ts,
    table: (rows) => rows.map((row) => row.join(' | ')).join(NL),
    NL,
  })
  await assert.rejects(() => run({ symbol: '700.HK', start: '2026-01-01' }), /explained: boom/)
  assert.equal(calls.length, 0)
})

s.test('ma needs fast < slow and rsi needs buy < sell', async () => {
  const h = harness()
  await assert.rejects(() => h.run({ symbol: '700.HK', fast: 30, slow: 10 }), /\[BAD_PARAMS\] fast（30）/)
  await assert.rejects(() => h.run({ symbol: '700.HK', rule: 'rsi', rsiBuy: 80, rsiSell: 20 }), /\[BAD_PARAMS\] rsiBuy（80）/)
})

s.test('a failed engine result keeps its code and message', async () => {
  const h = harness({ result: { ok: false, code: 'NOT_ENOUGH_CANDLES', message: 'k线不足' } })
  await assert.rejects(() => h.run({ symbol: '700.HK' }), /\[NOT_ENOUGH_CANDLES\] k线不足/)
})

s.test('a success renders the summary table and records the run', async () => {
  const h = harness()
  const text = await h.run({ symbol: '700.hk' })
  assert.match(text, /700\.HK day 回测：ma（120 根 K 线/)
  assert.match(text, /最终权益 \| 108000\.00 HKD/)
  assert.match(text, /胜率 \| 100\.00%/)
  assert.match(text, /最近几笔：/)
  assert.match(text, /记录已存：\/tmp\/backtest\.json（共 3 条）/)
  assert.equal(h.saved.length, 1)
  assert.equal(h.saved[0][1].symbol, '700.HK')
  assert.equal(h.saved[0][1].params.initialCash, 100000)
})

s.test('date-range mode uses the history reader and count stays clamped', async () => {
  const h = harness()
  await h.run({ symbol: '700.HK', start: '2026-01-01', end: '2026-06-30', count: 5000 })
  assert.equal(h.calls[0][0], 'history')
  assert.equal(h.calls[0][2].period, 'day')

  const h2 = harness()
  await h2.run({ symbol: '700.HK', count: 5000 })
  assert.equal(h2.calls[0][0], 'klines')
  assert.equal(h2.calls[0][2].count, 1000)

  const h3 = harness()
  await h3.run({ symbol: '700.HK', count: 1 })
  assert.equal(h3.calls[0][2].count, 60)
})

s.test('a failed write is reported without failing the backtest', async () => {
  const run = createBacktest({
    settings: { backtestFile: '/tmp/b.json' },
    ruleIds: ['ma'],
    cliReady: () => true,
    cliKlineHistory: () => [],
    cliKlines: () => [{ time: 't', close: 1 }],
    explainError: (error) => error.message,
    runBacktest: () => ({
      ok: true,
      bars: 60,
      from: 'a',
      to: 'b',
      finalEquity: 1,
      totalReturn: 0,
      buyHoldReturn: 0,
      maxDrawdown: 0,
      trades: [],
      winRate: null,
      realized: 0,
      commissionPaid: 0,
    }),
    saveBacktest: () => null,
    defaultBacktestFile: () => '/tmp/x.json',
    money,
    pct,
    price,
    signed,
    ts,
    table: (rows) => rows.map((row) => row.join(' | ')).join(NL),
    NL,
  })
  const text = await run({ symbol: '700.HK' })
  assert.match(text, /胜率 \| —/)
  assert.match(text, /记录已存：\/tmp\/b\.json（写入失败）/)
})

await s.run()

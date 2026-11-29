// White-box tests for lib/backtest.js — rule replay, signal timing, sizing,
// fees, drawdown, buy-and-hold comparison and the persisted run history.
// Candles are synthetic and deterministic; `now` is always injected.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import { RULE_IDS, MAX_BACKTESTS, loadBacktests, saveBacktest, runBacktest } from '../../lib/backtest.js'

const s = suite('backtest')

const DAY = 86_400_000
const BASE = 1_700_000_000_000
// Every synthetic bar: open = close = c, high = c+0.5, low = c-0.5. A signal read
// on bar i is therefore filled at the next bar's open, which equals its close.
const candles = (closes) => closes.map((c, i) => ({
  timestamp: BASE + i * DAY, open: c, high: c + 0.5, low: c - 0.5, close: c,
}))

const MA_CLOSES = [10, 9, 8, 7, 8, 9, 10, 11, 12, 11, 10, 9, 8]
const RSI_CLOSES = [...Array(20)].map((_, i) => 100 - i).concat([...Array(20)].map((_, i) => 81 + i))
const BREAK_CLOSES = [10, 10, 10, 12, 11, 9, 8, 8, 8]

// ---------------------------------------------------------------- constants/io

s.test('constants: rule ids and run cap are exported', () => {
  assert.deepEqual(RULE_IDS, ['ma', 'rsi', 'breakout'])
  assert.equal(MAX_BACKTESTS, 50)
})

s.test('loadBacktests: missing file gives an empty history without recovery', () => {
  const file = join(s.dir('bt'), 'missing.json')
  assert.deepEqual(loadBacktests(file), { runs: [], recovered: null })
})

s.test('loadBacktests: a valid file returns its runs; a non-array runs field is ignored', () => {
  const valid = s.json('bt.json', { version: 1, runs: [{ id: 'r1' }] })
  assert.deepEqual(loadBacktests(valid), { runs: [{ id: 'r1' }], recovered: null })
  const weird = s.json('bt2.json', { version: 1, runs: 'nope' })
  assert.deepEqual(loadBacktests(weird), { runs: [], recovered: null })
})

s.test('loadBacktests: corrupt JSON is renamed aside and an empty history is returned', () => {
  const dir = s.dir('bt')
  const file = join(dir, 'bt.json')
  writeFileSync(file, '{ not json', 'utf8')
  const r = loadBacktests(file)
  assert.deepEqual(r.runs, [])
  assert.ok(r.recovered.startsWith(`${file}.corrupt-`))
  assert.equal(loadBacktests(file).runs.length, 0, 'the original path is now empty')
})

s.test('saveBacktest: writes a versioned file with the newest run first and a trailing newline', () => {
  const file = join(s.dir('bt'), 'nested', 'bt.json')
  assert.equal(saveBacktest(file, { id: 'first' }), 1)
  assert.equal(saveBacktest(file, { id: 'second' }), 2)
  const raw = readFileSync(file, 'utf8')
  assert.ok(raw.endsWith('\n'))
  const parsed = JSON.parse(raw)
  assert.equal(parsed.version, 1)
  assert.deepEqual(parsed.runs.map((r) => r.id), ['second', 'first'])
})

s.test('saveBacktest: keeps at most MAX_BACKTESTS runs, dropping the oldest', () => {
  const file = join(s.dir('bt'), 'bt.json')
  let count = 0
  for (let i = 0; i < MAX_BACKTESTS + 3; i += 1) count = saveBacktest(file, { id: i })
  assert.equal(count, MAX_BACKTESTS)
  const { runs } = loadBacktests(file)
  assert.equal(runs.length, MAX_BACKTESTS)
  assert.equal(runs[0].id, MAX_BACKTESTS + 2)
  assert.equal(runs.at(-1).id, 3)
})

s.test('saveBacktest: overwrites a corrupt history instead of failing', () => {
  const dir = s.dir('bt')
  const file = join(dir, 'bt.json')
  writeFileSync(file, 'garbage', 'utf8')
  assert.equal(saveBacktest(file, { id: 'fresh' }), 1)
  assert.deepEqual(loadBacktests(file).runs, [{ id: 'fresh' }])
})

s.test('saveBacktest: returns null when the target directory cannot be created', () => {
  const blocker = s.json('blocker.json', {})
  assert.equal(saveBacktest(join(blocker, 'nested', 'bt.json'), { id: 'x' }), null)
})

// ------------------------------------------------------------- rejection paths

s.test('runBacktest: refuses a market the fee model does not know', () => {
  // Fees are part of the reported return; without a schedule the number cannot
  // be reproduced, so the run is refused instead of charged as Hong Kong.
  // Enough bars that the unknown market is the first thing that can fail.
  const long = candles(Array.from({ length: 40 }, (_, i) => 10 + (i % 5)))
  assert.throws(
    () => runBacktest(long, { rule: 'ma', symbol: '7203.T', market: 'JP' }),
    (error) => {
      assert.match(error.message, /^\[UNKNOWN_MARKET\]/)
      return true
    },
  )
  assert.throws(() => runBacktest(long, { rule: 'ma', symbol: '7203.T' }), /UNKNOWN_MARKET/)
})

s.test('runBacktest: rejects an unknown rule before touching the candles', () => {
  const r = runBacktest([], { rule: 'nope' })
  assert.deepEqual(r, { ok: false, code: 'BAD_RULE', message: '不认识的规则 nope，可选 ma / rsi / breakout。' })
  assert.equal(runBacktest(candles(MA_CLOSES), { rule: '' }).code, 'BAD_RULE')
})

s.test('runBacktest: each rule demands only the history it reads', () => {
  const three = candles([1, 2, 3])
  assert.deepEqual(runBacktest(three, { rule: 'ma' }), {
    ok: false, code: 'NOT_ENOUGH_BARS', message: 'K 线只有 3 根，这条规则至少需要 32 根。',
  })
  assert.equal(runBacktest(three, { rule: 'rsi' }).message, 'K 线只有 3 根，这条规则至少需要 16 根。')
  assert.equal(runBacktest(three, { rule: 'breakout' }).message, 'K 线只有 3 根，这条规则至少需要 22 根。')
  // The RSI minimum moves with rsiPeriod instead of the unused fast/slow defaults.
  assert.equal(runBacktest(three, { rule: 'rsi', rsiPeriod: 2 }).code, 'NOT_ENOUGH_BARS')
  assert.equal(runBacktest(candles([1, 2, 3, 4]), { rule: 'rsi', rsiPeriod: 2 }).ok, true)
})

s.test('runBacktest: candles without a finite close are dropped before the length check', () => {
  const r = runBacktest([{ close: 1 }, { close: 'x' }, { close: 2 }, { close: undefined }], { rule: 'ma' })
  assert.equal(r.code, 'NOT_ENOUGH_BARS')
  assert.match(r.message, /K 线只有 2 根/)
  assert.equal(runBacktest(null).code, 'NOT_ENOUGH_BARS')
  assert.equal(runBacktest(undefined).message, 'K 线只有 0 根，这条规则至少需要 32 根。')
})

// ---------------------------------------------------------------------- ma rule

s.test('runBacktest (ma): exact trades, fees, equity, drawdown and buy-and-hold', () => {
  const r = runBacktest(candles(MA_CLOSES), { rule: 'ma', fast: 2, slow: 3, now: 123 })
  assert.equal(r.ok, true)
  assert.equal(r.rule, 'ma')
  assert.equal(r.market, 'HK')
  assert.equal(r.bars, 13)
  assert.equal(r.from, BASE)
  assert.equal(r.to, BASE + 12 * DAY)
  assert.equal(r.generatedAt, 123)
  assert.equal(r.closed, 1)
  assert.equal(r.wins, 0)
  assert.equal(r.losses, 1)
  assert.equal(r.breakeven, 0)
  assert.equal(r.decidedTrades, 1)
  assert.equal(r.winRate, 0)
  assert.equal(r.realized, -10252.050000000003)
  assert.equal(r.openPosition, null)
  assert.equal(r.commissionPaid, 56.92)
  assert.equal(r.feesPaid, 267.04999999999995)
  assert.equal(r.finalEquity, 89747.95)
  assert.equal(r.totalReturn, -0.10252050000000003)
  assert.equal(r.buyHoldReturn, -0.20223199999999997)
  assert.equal(r.maxDrawdown, -0.25103657653725653)
  assert.equal(r.initialCash, 100000)
  assert.deepEqual(r.trades, [{
    entryIndex: 6,
    exitIndex: 11,
    entryTime: BASE + 6 * DAY,
    exitTime: BASE + 11 * DAY,
    quantity: 9985,
    entryPrice: 10.014066099148723,
    exitPrice: 9,
    pnl: -10252.050000000003,
    reason: 'MA_CROSS',
  }])
})

s.test('runBacktest (ma): a missing/zero open falls back to that bar\'s close', () => {
  const plain = candles(MA_CLOSES)
  const zeroOpen = plain.map((c) => ({ ...c, open: 0 }))
  const r = runBacktest(zeroOpen, { rule: 'ma', fast: 2, slow: 3 })
  assert.equal(r.ok, true)
  assert.deepEqual(r.trades[0], runBacktest(plain, { rule: 'ma', fast: 2, slow: 3 }).trades[0])
})

s.test('runBacktest (ma): market option and symbol suffix select the fee table', () => {
  const hk = runBacktest(candles(MA_CLOSES), { rule: 'ma', fast: 2, slow: 3 })
  const us = runBacktest(candles(MA_CLOSES), { rule: 'ma', fast: 2, slow: 3, market: 'us' })
  assert.equal(us.market, 'US')
  assert.notEqual(us.feesPaid, hk.feesPaid, 'US fees differ from HK fees')
  assert.equal(us.trades[0].quantity, 9989)
  assert.equal(runBacktest(candles(MA_CLOSES), { rule: 'ma', fast: 2, slow: 3, symbol: 'AAPL.US' }).market, 'US')
  assert.equal(runBacktest(candles(MA_CLOSES), { rule: 'ma', fast: 2, slow: 3, symbol: '600519.SH' }).market, 'CN')
  assert.equal(runBacktest(candles(MA_CLOSES), { rule: 'ma', fast: 2, slow: 3, symbol: '700.HK' }).market, 'HK')
})

// --------------------------------------------------------------------- rsi rule

s.test('runBacktest (rsi): buys on oversold and exits on overbought with exact P/L', () => {
  const r = runBacktest(candles(RSI_CLOSES), { rule: 'rsi', rsiPeriod: 14 })
  assert.equal(r.ok, true)
  assert.equal(r.bars, 40)
  assert.equal(r.closed, 1)
  assert.equal(r.wins, 1)
  assert.equal(r.losses, 0)
  assert.equal(r.winRate, 1)
  assert.equal(r.realized, 7924.8399999999965)
  assert.equal(r.finalEquity, 107924.84)
  assert.equal(r.totalReturn, 0.07924839999999997)
  assert.equal(r.buyHoldReturn, -0.0028083999999999653)
  assert.deepEqual(r.trades, [{
    entryIndex: 15,
    exitIndex: 31,
    entryTime: BASE + 15 * DAY,
    exitTime: BASE + 31 * DAY,
    quantity: 1174,
    entryPrice: 85.11960817717205,
    exitPrice: 92,
    pnl: 7924.8399999999965,
    reason: 'RSI_EXIT',
  }])
})

s.test('runBacktest (rsi): custom thresholds that can never be breached yield no trade', () => {
  const r = runBacktest(candles(RSI_CLOSES), { rule: 'rsi', rsiPeriod: 14, rsiBuy: -1, rsiSell: 101 })
  assert.equal(r.ok, true)
  assert.equal(r.closed, 0, 'RSI is bounded to 0..100, so -1/101 never trigger')
  assert.equal(r.winRate, null)
  assert.equal(r.realized, 0)
  const short = runBacktest(candles(RSI_CLOSES.slice(0, 16)), { rule: 'rsi', rsiPeriod: 14 })
  assert.equal(short.ok, true, 'rsiPeriod + 2 bars is exactly enough')
})

// --------------------------------------------------------------- breakout rule

s.test('runBacktest (breakout): buys a new high and exits under the recent low', () => {
  const r = runBacktest(candles(BREAK_CLOSES), { rule: 'breakout', lookback: 2, exitLookback: 2 })
  assert.equal(r.ok, true)
  assert.equal(r.bars, 9)
  assert.equal(r.closed, 1)
  assert.equal(r.losses, 1)
  assert.equal(r.realized, -27477.410000000003)
  assert.equal(r.finalEquity, 72522.59)
  assert.equal(r.totalReturn, -0.2747741)
  assert.equal(r.buyHoldReturn, -0.20223199999999997)
  assert.equal(r.maxDrawdown, -0.2747741)
  assert.deepEqual(r.trades, [{
    entryIndex: 4,
    exitIndex: 6,
    entryTime: BASE + 4 * DAY,
    exitTime: BASE + 6 * DAY,
    quantity: 9078,
    entryPrice: 11.015471469486672,
    exitPrice: 8,
    pnl: -27477.410000000003,
    reason: 'BREAKOUT_EXIT',
  }])
})

s.test('runBacktest (breakout): a position still open at the last bar is marked to market', () => {
  const r = runBacktest(candles([10, 10, 10, 11, 12, 13]), { rule: 'breakout', lookback: 2, exitLookback: 2 })
  assert.equal(r.ok, true)
  assert.equal(r.closed, 0)
  assert.equal(r.winRate, null)
  assert.deepEqual(r.openPosition, { quantity: 8321, costBasis: 99992.45, unrealized: 8180.550000000003 })
  assert.equal(r.finalEquity, 108027.75, 'open exit fee is charged to final equity')
  assert.equal(r.totalReturn, 0.0802775)
  assert.equal(r.buyHoldReturn, 0.2963199)
})

// ------------------------------------------------------------- sizing and noise

s.test('runBacktest: a price too high for the cash buys nothing and stays flat', () => {
  const r = runBacktest(candles([10, 11, 10, 10]), { rule: 'ma', fast: 1, slow: 2, initialCash: 5 })
  assert.equal(r.ok, true)
  assert.deepEqual(r.trades, [])
  assert.equal(r.decidedTrades, 0)
  assert.equal(r.winRate, null)
  assert.equal(r.openPosition, null)
  assert.equal(r.finalEquity, 5)
  assert.equal(r.totalReturn, 0)
  assert.equal(r.buyHoldReturn, 0, 'buy-and-hold also cannot buy one share')
  assert.equal(r.feesPaid, 0)
  assert.equal(r.maxDrawdown, 0)
})

// -------------------------------------------------------------- known weaknesses

s.test('runBacktest: zero MA periods are rejected with BAD_PARAMS', () => {
  // fast=0/slow=0 made sma() return 0/0 = NaN and the cross never fired, so the
  // caller got ok:true with no trades instead of a parameter error.
  const r = runBacktest(candles(BREAK_CLOSES), { rule: 'ma', fast: 0, slow: 0 })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'BAD_PARAMS')
  assert.match(r.message, /fast\/slow/)
})

s.test('runBacktest: a negative lookback is rejected with BAD_PARAMS', () => {
  // highs.slice(i+2, i) is empty and Math.max(...[]) is -Infinity, so a negative
  // window made almost every bar look like a breakout.
  const r = runBacktest(candles(BREAK_CLOSES), { rule: 'breakout', lookback: -2, exitLookback: 2 })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'BAD_PARAMS')
  assert.match(r.message, /lookback\/exitLookback/)
})

await s.run()

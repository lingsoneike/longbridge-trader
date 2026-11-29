// Backtest: replay a rule over historical candles before giving it money.
//
// Deliberately small and honest: one position at a time, all-in sizing, the same
// fee model as the paper ledger, no slippage, no shorting, no intraday gap
// modelling. Its job is to answer "would this rule have made money on this name",
// not to be a research platform.
//
// Timing: a signal is read on the close of bar i and filled at the open of bar
// i+1. Filling at the close that produced the signal is look-ahead — that price is
// only known once the bar is over — and it quietly flatters every rule.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { estimateFees, marketKey } from './costs.js'

export const RULE_IDS = ['ma', 'rsi', 'breakout']
export const MAX_BACKTESTS = 50

/** Read the stored backtest history; a corrupt file is backed up and replaced. */
export function loadBacktests(file) {
  try {
    if (!existsSync(file)) return { runs: [], recovered: null }
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const runs = Array.isArray(raw?.runs) ? raw.runs : []
    return { runs, recovered: null }
  } catch {
    const recovered = `${file}.corrupt-${Date.now()}`
    try {
      renameSync(file, recovered)
    } catch {
      return { runs: [], recovered: null }
    }
    return { runs: [], recovered }
  }
}

/** Append one run, newest first, capped so the file cannot grow without bound. */
export function saveBacktest(file, record) {
  const { runs } = loadBacktests(file)
  const next = [record, ...runs].slice(0, MAX_BACKTESTS)
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}`
    writeFileSync(tmp, `${JSON.stringify({ version: 1, runs: next }, null, 2)}\n`, 'utf8')
    renameSync(tmp, file)
    return next.length
  } catch {
    return null
  }
}

function sma(values, period, index) {
  if (index < period - 1) return null
  let sum = 0
  for (let i = index - period + 1; i <= index; i += 1) sum += values[i]
  return sum / period
}

function rsi(values, period, index) {
  if (index < period) return null
  let gain = 0
  let loss = 0
  for (let i = index - period + 1; i <= index; i += 1) {
    const diff = values[i] - values[i - 1]
    if (diff >= 0) gain += diff
    else loss -= diff
  }
  if (loss === 0) return 100
  const rs = gain / loss
  return 100 - 100 / (1 + rs)
}

/**
 * Market code for the fee table, from the symbol suffix.
 * With no symbol at all there is nothing to infer, so the caller's default (HK)
 * applies; with a symbol we do not recognise, null -> refused, because charging
 * that name Hong Kong stamp duty would make the return unreproducible.
 */
function marketOf(symbol) {
  const code = String(symbol || '').toUpperCase()
  if (!code) return 'HK'
  if (code.endsWith('.HK')) return 'HK'
  if (code.endsWith('.US')) return 'US'
  if (code.endsWith('.SH') || code.endsWith('.SZ')) return 'CN'
  return null
}

/** How many shares fit in `cash` at `price` once the buy-side fees are paid. */
function sizeFor(cash, price, market) {
  let quantity = Math.floor((cash - 1) / (price * 1.001))
  let fees = quantity > 0 ? estimateFees({ market, side: 'BUY', quantity, price }).total : 0
  while (quantity > 0 && quantity * price + fees > cash) {
    quantity -= 1
    fees = estimateFees({ market, side: 'BUY', quantity, price }).total
  }
  return { quantity, fees }
}

export function runBacktest(candles, {
  rule = 'ma',
  fast = 10,
  slow = 30,
  rsiPeriod = 14,
  rsiBuy = 30,
  rsiSell = 70,
  lookback = 20,
  exitLookback = 10,
  initialCash = 100000,
  market = null,
  symbol = null,
  now = null,
} = {}) {
  const bars = (candles || []).filter((c) => Number.isFinite(Number(c.close)))
  if (!RULE_IDS.includes(rule)) {
    return { ok: false, code: 'BAD_RULE', message: `不认识的规则 ${rule}，可选 ${RULE_IDS.join(' / ')}。` }
  }
  // Period/窗口参数不校验时，ma 会算出 0/0=NaN（永不触发信号）而看起来"成功"，
  // breakout 的负 lookback 会让 slice() 得空数组、Math.max(...[]) = -Infinity，
  // 于是几乎每根 bar 都买入。这些都必须是显式拒绝。
  const positive = (value) => Number.isInteger(Number(value)) && Number(value) >= 1
  const badParams = []
  if (rule === 'ma' && (!positive(fast) || !positive(slow))) badParams.push('fast/slow')
  if (rule === 'rsi' && !positive(rsiPeriod)) badParams.push('rsiPeriod')
  if (rule === 'breakout' && (!positive(lookback) || !positive(exitLookback))) badParams.push('lookback/exitLookback')
  if (badParams.length) {
    return { ok: false, code: 'BAD_PARAMS', message: `回测参数不合法：${badParams.join('、')} 必须是 ≥1 的整数。` }
  }
  // Each rule only needs the history it actually reads: the RSI branch used to be
  // gated on `slow`, which rejected perfectly valid RSI history.
  const needed = rule === 'rsi'
    ? rsiPeriod + 2
    : rule === 'breakout'
      ? Math.max(lookback, exitLookback) + 2
      : Math.max(fast, slow) + 2
  if (bars.length < needed) {
    return { ok: false, code: 'NOT_ENOUGH_BARS', message: `K 线只有 ${bars.length} 根，这条规则至少需要 ${needed} 根。` }
  }
  const closes = bars.map((c) => Number(c.close))
  // A missing open falls back to the close of the same bar: never to the previous
  // close, which would reintroduce the very look-ahead this file avoids.
  const opens = bars.map((c) => {
    const value = Number(c.open)
    return Number.isFinite(value) && value > 0 ? value : Number(c.close)
  })
  const highs = bars.map((c) => Number(c.high ?? c.close))
  const lows = bars.map((c) => Number(c.low ?? c.close))
  const marketCode = String(market || '').toUpperCase() || marketOf(symbol || bars[0]?.symbol)
  // Fees are part of the result: replaying a market with no fee schedule would
  // report a return that cannot be reproduced.
  if (!marketKey(marketCode)) {
    throw new Error(`[UNKNOWN_MARKET] 回测没有 ${marketCode || symbol} 的成本模型（只有 HK / US / CN），不给出无法复现的收益数字。`)
  }

  let cash = initialCash
  let shares = 0
  let costBasis = 0
  let entryIndex = null
  let equityPeak = initialCash
  let maxDrawdown = 0
  const trades = []
  let feesPaid = 0
  let commissionPaid = 0

  const buy = (i, price) => {
    const sized = sizeFor(cash, price, marketCode)
    if (sized.quantity <= 0) return
    const notional = sized.quantity * price
    const fees = estimateFees({ market: marketCode, side: 'BUY', quantity: sized.quantity, price })
    cash -= notional + fees.total
    feesPaid += fees.total
    commissionPaid += fees.commission
    shares = sized.quantity
    costBasis = notional + fees.total
    entryIndex = i
  }
  const sell = (i, price, reason) => {
    if (shares <= 0) return
    const notional = shares * price
    const fees = estimateFees({ market: marketCode, side: 'SELL', quantity: shares, price })
    cash += notional - fees.total
    feesPaid += fees.total
    commissionPaid += fees.commission
    const pnl = notional - fees.total - costBasis
    trades.push({ entryIndex, exitIndex: i, entryTime: bars[entryIndex]?.timestamp ?? null, exitTime: bars[i]?.timestamp ?? null, quantity: shares, entryPrice: costBasis / shares, exitPrice: price, pnl, reason })
    shares = 0
    costBasis = 0
    entryIndex = null
  }

  let pending = null
  for (let i = 0; i < bars.length; i += 1) {
    // Fill the previous bar's signal at this bar's open, before reading today's close.
    if (pending) {
      if (pending.side === 'buy') buy(i, opens[i])
      else sell(i, opens[i], pending.reason)
      pending = null
    }
    const price = closes[i]
    // The last bar has no next bar, so its signal can never be filled.
    const hasNext = i + 1 < bars.length
    if (rule === 'ma') {
      const f = sma(closes, fast, i)
      const s = sma(closes, slow, i)
      const pf = sma(closes, fast, i - 1)
      const ps = sma(closes, slow, i - 1)
      if (hasNext && f !== null && s !== null && pf !== null && ps !== null) {
        if (shares === 0 && pf <= ps && f > s) pending = { side: 'buy' }
        else if (shares > 0 && pf >= ps && f < s) pending = { side: 'sell', reason: 'MA_CROSS' }
      }
    } else if (rule === 'rsi') {
      const value = rsi(closes, rsiPeriod, i)
      if (hasNext && value !== null) {
        if (shares === 0 && value < rsiBuy) pending = { side: 'buy' }
        else if (shares > 0 && value > rsiSell) pending = { side: 'sell', reason: 'RSI_EXIT' }
      }
    } else if (rule === 'breakout') {
      if (hasNext && i >= lookback) {
        const hi = Math.max(...highs.slice(i - lookback, i))
        const lo = Math.min(...lows.slice(i - exitLookback, i))
        if (shares === 0 && price > hi) pending = { side: 'buy' }
        else if (shares > 0 && price < lo) pending = { side: 'sell', reason: 'BREAKOUT_EXIT' }
      }
    }
    const equity = cash + shares * price
    if (equity > equityPeak) equityPeak = equity
    maxDrawdown = Math.min(maxDrawdown, (equity - equityPeak) / equityPeak)
  }

  const lastPrice = closes[closes.length - 1]
  const openPnl = shares > 0 ? shares * lastPrice - costBasis : 0
  // Both sides are marked as if the open position had to be liquidated, so the
  // rule is not flattered by an exit fee the benchmark pays and it does not.
  const openExitFee = shares > 0
    ? estimateFees({ market: marketCode, side: 'SELL', quantity: shares, price: lastPrice }).total
    : 0
  const finalEquity = cash + shares * lastPrice - openExitFee
  const wins = trades.filter((t) => t.pnl > 0).length
  const losses = trades.filter((t) => t.pnl < 0).length
  const breakeven = trades.filter((t) => t.pnl === 0).length
  // Break-even trades are not evidence either way: leaving them in the denominator
  // turned a flat exit into a loss on the scoreboard.
  const decidedTrades = wins + losses
  // Buy-and-hold is charged the same round trip, otherwise it beats every rule by
  // exactly the fees the rules do pay.
  const buyHold = sizeFor(initialCash, closes[0], marketCode)
  const buyHoldExitFee = buyHold.quantity > 0
    ? estimateFees({ market: marketCode, side: 'SELL', quantity: buyHold.quantity, price: lastPrice }).total
    : 0
  const buyHoldCash = initialCash - buyHold.quantity * closes[0] - buyHold.fees
  const buyHoldReturn = buyHold.quantity > 0
    ? (buyHoldCash + buyHold.quantity * lastPrice - buyHoldExitFee - initialCash) / initialCash
    : 0

  return {
    ok: true,
    rule,
    market: marketCode,
    bars: bars.length,
    from: bars[0]?.timestamp ?? null,
    to: bars[bars.length - 1]?.timestamp ?? null,
    trades,
    closed: trades.length,
    wins,
    losses,
    breakeven,
    decidedTrades,
    winRate: decidedTrades ? wins / decidedTrades : null,
    realized: trades.reduce((sum, t) => sum + t.pnl, 0),
    openPosition: shares > 0 ? { quantity: shares, costBasis, unrealized: openPnl } : null,
    commissionPaid,
    feesPaid,
    finalEquity,
    totalReturn: (finalEquity - initialCash) / initialCash,
    buyHoldReturn,
    maxDrawdown,
    initialCash,
    generatedAt: now || Date.now(),
  }
}

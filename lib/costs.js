// Simulated transaction costs, per market.
//
// The old model charged `max(3, 0.03%)` and nothing else, which for a HK round
// trip forgot the 0.1% stamp duty alone — a 20bp hole in every single trade,
// and the paper ledger is what `lb_learn` calibrates confidence against.
//
// These rates are the published schedules as of 2025 and are still estimates:
// broker minimums vary by account, and the point is to stop systematically
// under-charging, not to reproduce a contract note.

export const COST_VERSION = '2025.1'

const HK = {
  stampDuty: 0.001,
  tradingFee: 0.0000565,
  transactionLevy: 0.000027,
  afrcLevy: 0.0000015,
  ccassRate: 0.00002,
  ccassMin: 2,
  ccassMax: 100,
  commissionRate: 0.0003,
  commissionMin: 3,
}

const US = {
  commissionRate: 0.0005,
  commissionMin: 1,
  secFeeRate: 0.0000278,
  tafPerShare: 0.000166,
  tafMax: 8.3,
}

const CN = {
  commissionRate: 0.00025,
  commissionMin: 5,
  stampDuty: 0.0005,
  transferFee: 0.00001,
}

const round2 = (value) => Math.round(value * 100) / 100

/** HK stamp duty is rounded up to the nearest dollar, per contract note. */
function roundUpDollar(value) {
  return Math.ceil(value - 1e-9)
}

/**
 * Canonical market key, or null when this model has no fee schedule for it.
 * Returning null is deliberate: the previous version fell back to the Hong Kong
 * schedule for anything it did not recognise, which silently charged JP trades
 * HK stamp duty and no Japanese tax. A wrong number is worse than a refusal —
 * it flows into paper P/L, backtests and the samples `lb_learn` calibrates on.
 */
export function marketKey(market) {
  const raw = String(market || '').trim().toUpperCase()
  if (raw === 'HK' || raw === 'HKD') return 'HK'
  if (raw === 'US' || raw === 'USD') return 'US'
  if (raw === 'CN' || raw === 'SH' || raw === 'SZ' || raw === 'CNH') return 'CN'
  return null
}

export const KNOWN_MARKETS = ['HK', 'US', 'CN']

/** Coded so `tool()` re-throws it as `[UNKNOWN_MARKET] ...` instead of wrapping. */
function unknownMarket(market) {
  const shown = String(market || '').trim() || '(未提供)'
  const error = new Error(
    `[UNKNOWN_MARKET] 成本模型没有 ${shown} 的费率表（只有 ${KNOWN_MARKETS.join(' / ')}）；` +
    '拒绝按别的市场收费，因为错的成本会一路污染模拟盘盈亏、回测收益和置信度校准。'
  )
  error.code = 'UNKNOWN_MARKET'
  return error
}

/**
 * Full fee breakdown for one fill.
 * @returns {{total:number, commission:number, taxes:number, lines:Array<{code:string,label:string,amount:number}>}}
 */
export function estimateFees({ market, side, quantity, price } = {}) {
  const key = marketKey(market)
  if (!key) throw unknownMarket(market)
  const qty = Math.abs(Number(quantity) || 0)
  const px = Number(price) || 0
  const notional = qty * px
  const lines = []
  const add = (code, label, amount) => {
    const value = round2(amount)
    if (value > 0) lines.push({ code, label, amount: value })
    return value
  }
  if (!(notional > 0)) return { total: 0, commission: 0, taxes: 0, lines }

  let commission = 0
  if (key === 'HK') {
    commission = add('COMMISSION', '佣金', Math.max(HK.commissionMin, notional * HK.commissionRate))
    add('STAMP', '印花税', roundUpDollar(notional * HK.stampDuty))
    add('HKEX', '交易费', Math.max(0.01, notional * HK.tradingFee))
    add('SFC', '交易征费', notional * HK.transactionLevy)
    add('AFRC', '会计及财务汇报局征费', notional * HK.afrcLevy)
    add(
      'CCASS',
      '结算费',
      Math.min(HK.ccassMax, Math.max(HK.ccassMin, notional * HK.ccassRate)),
    )
  } else if (key === 'US') {
    commission = add('COMMISSION', '佣金', Math.max(US.commissionMin, notional * US.commissionRate))
    if (String(side).toUpperCase() === 'SELL') {
      add('SEC', 'SEC 费', notional * US.secFeeRate)
      add('TAF', '交易活动费', Math.min(US.tafMax, qty * US.tafPerShare))
    }
  } else {
    commission = add('COMMISSION', '佣金', Math.max(CN.commissionMin, notional * CN.commissionRate))
    add('TRANSFER', '过户费', notional * CN.transferFee)
    if (String(side).toUpperCase() === 'SELL') add('STAMP', '印花税', notional * CN.stampDuty)
  }

  const total = round2(lines.reduce((sum, line) => sum + line.amount, 0))
  const taxes = round2(total - commission)
  return { total, commission: round2(commission), taxes, lines }
}

/** Backwards-compatible shorthand used where only the commission number is needed. */
export function estimateCommission(notional, market = 'HK') {
  return estimateFees({ market, side: 'BUY', quantity: 1, price: Number(notional) || 0 }).commission
}

/**
 * Adverse slippage on top of the quoted price: the side that pays for liquidity
 * is the side that crosses the spread. Paper fills used to land exactly on the
 * last price, which is the one price that never actually traded.
 */
export function applySlippage(price, { side, bps = 5 } = {}) {
  const value = Number(price)
  const slippage = Math.max(0, Number(bps) || 0) / 10_000
  if (!(value > 0)) return value
  return String(side).toUpperCase() === 'SELL' ? value * (1 - slippage) : value * (1 + slippage)
}

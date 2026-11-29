// Order validation and confirmation rules. Pure functions: no I/O, no SDK.
// Every rejection carries a stable `code` (for audit and tests) and a Chinese `message`.
import { timingSafeEqual } from 'node:crypto'
import { MARKET_CURRENCY, boardLot, roundToTick, sessionState, tickSize } from './market.js'

export const MARKETS = {
  HK: { suffix: 'HK', currency: 'HKD', label: '港股' },
  US: { suffix: 'US', currency: 'USD', label: '美股' },
  CN: { suffix: 'SH', currency: 'CNH', label: 'A股' },
}

const SYMBOL_RE = /^[A-Z0-9][A-Z0-9._-]{0,19}\.(HK|US|SH|SZ)$/

export const MAX_PRICE = 1_000_000
export const DUPLICATE_WINDOW_MS = 60_000
export const MARKET_NOTIONAL_BUFFER = 1.05

/** Stable identity of an order intent, used to stop an accidental double submit. */
export function fingerprintOf(order) {
  return [order.symbol, order.side, order.quantity, order.orderType, order.price ?? ''].join('|')
}

export function marketOf(symbol) {
  const upper = String(symbol || '').toUpperCase()
  if (upper.endsWith('.HK')) return 'HK'
  if (upper.endsWith('.US')) return 'US'
  if (upper.endsWith('.SH') || upper.endsWith('.SZ')) return 'CN'
  return null
}

export function currencyOfSymbol(symbol) {
  return MARKET_CURRENCY[marketOf(symbol)] || 'HKD'
}

export function normalizeSide(value) {
  const raw = String(value || '').trim().toLowerCase()
  if (raw === 'buy' || raw === 'b' || raw === '买入') return 'Buy'
  if (raw === 'sell' || raw === 's' || raw === '卖出') return 'Sell'
  return null
}

export function normalizeOrderType(value) {
  const raw = String(value || 'LO').trim().toUpperCase()
  if (raw === 'LO' || raw === '限价') return 'LO'
  if (raw === 'MO' || raw === '市价') return 'MO'
  // ELO and the conditional order types are not wired to submitOrder yet: refuse
  // them instead of silently submitting a different order type.
  return null
}

/**
 * A notional cap may be one number (applies to every currency) or a per-currency
 * map. A single HKD 100,000 number applied to a USD order is a 7.8x looser cap,
 * which is how a "100k limit" became a 780k limit overnight.
 *
 * Returns `null` when the cap cannot be resolved for this currency. That is NOT
 * "no cap": `0` used to mean both "unlimited" and "misconfigured", and a per-currency
 * map missing the traded currency silently disabled the cap for every other market.
 * Callers must turn `null` into a hard refusal (`LIMIT_NOT_CONFIGURED`).
 */
export function limitFor(value, currency) {
  // Zero is a valid cap meaning "block everything". It used to be folded into
  // "missing" and replaced by a default, which turned an explicit risk limit off.
  const pick = (raw) => {
    // A whitespace-only string is a missing cap, not a zero cap: `Number('   ')`
    // is 0, which silently blocked every order instead of asking for config.
    if (raw === null || raw === undefined || raw === '') return null
    if (typeof raw === 'string' && raw.trim() === '') return null
    const n = Number(raw)
    return Number.isFinite(n) && n >= 0 ? n : null
  }
  if (typeof value === 'number' || typeof value === 'string') return pick(value)
  if (value && typeof value === 'object') {
    const exact = pick(value[currency])
    if (exact !== null) return exact
    return pick(value.default ?? value.DEFAULT)
  }
  return null
}

export function checkSymbol(symbol, allowedMarkets) {
  const upper = String(symbol || '').trim().toUpperCase()
  if (!SYMBOL_RE.test(upper)) {
    return { ok: false, code: 'BAD_SYMBOL', message: `代码格式不对：${symbol || '(空)'}。应形如 700.HK、AAPL.US、600519.SH。` }
  }
  const market = marketOf(upper)
  const allowed = (allowedMarkets || ['HK', 'US']).map((m) => String(m).toUpperCase())
  if (!allowed.includes(market)) {
    return { code: 'MARKET_NOT_ALLOWED', message: `市场 ${market} 未在 allowedMarkets（${allowed.join('/')}）里，拒绝下单。` }
  }
  return { ok: true, symbol: upper, market }
}

/** Reject prices/sizes a real exchange would refuse rather than silently round. */
export function checkTickSize(price, market) {
  const tick = tickSize(market, price)
  if (!(tick > 0)) return null
  const rounded = roundToTick(market, price)
  if (Math.abs(rounded - price) > 1e-9) {
    return {
      code: 'BAD_TICK',
      message: `${market} 在 ${price} 这个价位的最小变动单位是 ${tick}，${price} 不是它的整数倍（最近的是 ${rounded}）。`,
    }
  }
  return null
}

export function checkBoardLot(quantity, lotSize) {
  const lot = Number(lotSize)
  if (!Number.isInteger(lot) || lot <= 1) return null
  if (quantity % lot === 0) return null
  return {
    code: 'BAD_LOT',
    message: `这个标的每手 ${lot} 股，${quantity} 不是整数手（可用 ${Math.floor(quantity / lot) * lot} 或 ${Math.ceil(quantity / lot) * lot} 股）。`,
  }
}

/**
 * Validate one order request before anything touches the broker.
 * @param {object} input raw tool arguments
 * @param {object} ctx
 * @param {object} ctx.config plugin settings
 * @param {'paper'|'live'} ctx.mode
 * @param {number} ctx.dailyCount orders already placed today in this currency
 * @param {number} ctx.dailyNotional notional already placed today in this currency
 * @param {{lastDone:number, lotSize?:number}} [ctx.quote]
 * @param {{open:boolean, reason?:string, time?:string}} [ctx.session] market session state
 * @param {string} [ctx.confirmNonce] single-use phrase the ticket carries in live mode
 */
export function validateOrder(input, {
  config,
  mode,
  dailyCount,
  dailyNotional = 0,
  quote,
  recentOrders,
  poolAvailable = null,
  poolLabel = '该资金池',
  now = Date.now(),
  session = null,
  confirmNonce = null,
  confirmNonceHash = null,
  confirmInputHash = null,
  reduceRisk = false,
  // Paper venues: local paper and broker paper deliberately run without money/count caps.
  // Structural checks (symbol, lot, tick, session, price band) still apply.
  unlimited = false,
  holidays = null,
  ignoreTicketId = null,
  // Review signs the ticket before the human has read the nonce, so it validates in
  // live mode without demanding the confirmation code (the execution still does).
  checkConfirm = true,
} = {}) {
  const side = normalizeSide(input.side)
  if (!side) return reject('BAD_SIDE', 'side 只能是 buy 或 sell。')

  const symbolCheck = checkSymbol(input.symbol, config.allowedMarkets)
  if (!symbolCheck.ok) return symbolCheck
  const symbol = symbolCheck.symbol
  const market = symbolCheck.market
  const currency = MARKET_CURRENCY[market] || 'HKD'

  const orderType = normalizeOrderType(input.orderType)
  if (!orderType) return reject('BAD_ORDER_TYPE', 'orderType 只支持 LO（限价）或 MO（市价）。')

  // A closed exchange is not a detail: a market order sent at 03:00 has no book to
  // fill against, so it either bounces or silently becomes tomorrow's worst print.
  // Limit orders are different — they can rest and only fill once the book opens —
  // so they are allowed off-hours and simply queue.
  const clock = session || sessionState(market, now, { holidays })
  if (!clock.open && orderType === 'MO' && !config.allowOffHoursOrders) {
    return reject(
      'MARKET_CLOSED',
      `${market} 当前不在交易时段（${clock.reason || '休市'}，交易所时间 ${clock.time || '--:--'}），` +
        '市价单不能在场外成交。要用限价单挂着等开盘，或等开盘再来。',
    )
  }

  const quantity = Number(input.quantity)
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return reject('BAD_QUANTITY', `quantity 必须是正整数，收到 ${input.quantity}。`)
  }
  if (quantity > 100_000_000) return reject('BAD_QUANTITY', 'quantity 超出合理范围。')

  const lot = boardLot(symbol, { quote, config })
  // HK requires the board lot: the broker rejects 5 shares of a 500-lot stock and the
  // ticket is burnt by then. Paper may proceed lot-less (the public feed may not know
  // the lot), but live must not guess.
  if (!lot && market === 'HK' && mode === 'live') {
    return reject(
      'LOT_UNKNOWN',
      `${symbol} 的每手股数没拿到（行情源缺 lot_size，config.boardLots 也没有），实盘无法校验手数。` +
        '先在 config.boardLots 里补上这个标的的每手股数，或换一个能取到 lot 的行情源。',
    )
  }
  const lotCheck = lot ? checkBoardLot(quantity, lot) : null
  if (lotCheck) return reject(lotCheck.code, lotCheck.message)

  const price = input.price === undefined || input.price === null || input.price === '' ? null : Number(input.price)
  if (orderType === 'MO' && price !== null) {
    return reject('PRICE_NOT_ALLOWED', '市价单不要填 price；请去掉该参数或改用 LO。')
  }
  if (orderType !== 'MO') {
    if (price === null || !Number.isFinite(price) || price <= 0) {
      return reject('PRICE_REQUIRED', '限价单必须填一个大于 0 的 price。')
    }
    if (price > MAX_PRICE) {
      return reject('BAD_PRICE', `price 超过 ${MAX_PRICE}，拒绝下单。`)
    }
    const tick = checkTickSize(price, market)
    if (tick) return reject(tick.code, tick.message)
  }

  const rawLast = Number(quote?.lastDone)
  // 0 is not a price: a suspended/untraded symbol must not slip through as a free order.
  const last = Number.isFinite(rawLast) && rawLast > 0 ? rawLast : null
  if (orderType === 'MO' && last === null) {
    return reject('NO_QUOTE', '市价单需要最新价来估算金额与风控，但当前拿不到有效行情；请改用限价单并给出 price。')
  }
  if (orderType !== 'MO' && last !== null && (price > last * 10 || price * 10 < last)) {
    return reject(
      'BAD_PRICE_BAND',
      `限价 ${price} 与最新价 ${last} 相差超过 10 倍，明显不是想成交的价格（或行情异常），拒绝下单。`,
    )
  }
  // The price this order can commit capital at, not the one typed in.
  // Buy: a resting limit reserves cash at its limit even when it is marketable, so
  // budget the larger of limit and last. Charging `min` let Buy 1000 @200 pass a
  // 100k cap while the broker held 200k. Sell releases shares, so `max` stays too.
  // A sell that reduces risk must use the conservative (lower) end of limit/last:
  // charging a take-profit sell at the higher of the two artificially inflates the
  // daily notional and can block the very exit that was meant to cut exposure.
  const referencePrice =
    orderType === 'MO' ? last : last === null ? price : side === 'Sell' ? Math.min(price, last) : Math.max(price, last)
  // Market orders can slip: budget them 5% above the last price.
  const notional =
    referencePrice === null
      ? null
      : referencePrice * quantity * (orderType === 'MO' ? MARKET_NOTIONAL_BUFFER : 1)
  const maxNotional = limitFor(config.maxOrderNotional, currency)
  if (!unlimited) {
    if (maxNotional === null) {
      return reject(
        'LIMIT_NOT_CONFIGURED',
        `maxOrderNotional 里没有 ${currency} 这一档，无法判断这笔单是否超限。` +
          `请在配置里补上 ${currency}（或加一个 default），不要让它静默变成"不限"。`,
      )
    }
    if (notional !== null && notional > maxNotional) {
      return reject(
        'NOTIONAL_LIMIT',
        `这笔名义金额约 ${notional.toFixed(2)} ${currency}，超过该币种上限 maxOrderNotional=${maxNotional} ${currency}。` +
          '可改小数量，或让用户自己调整配置。',
      )
    }
  }

  // Only a buy consumes the pool budget. A sell frees it, and asking a full pool for
  // spare budget rejected the stop-loss that was supposed to reduce the position.
  if (
    !unlimited &&
    side === 'Buy' &&
    poolAvailable !== null &&
    poolAvailable !== undefined &&
    notional !== null &&
    notional > poolAvailable
  ) {
    return reject(
      'POOL_BUDGET',
      `${poolLabel} 只剩 ${poolAvailable.toFixed(2)} 可用额度，这笔要 ${notional.toFixed(2)}。` +
        '要么改小数量，要么让策略调度 Agent 重新分配权重（lb_allocate）。',
    )
  }

  const maxDaily = limitFor(config.maxDailyOrders, currency)
  if (!unlimited) {
    if (maxDaily === null) {
      return reject(
        'LIMIT_NOT_CONFIGURED',
        `maxDailyOrders 里没有 ${currency} 这一档。请补上该币种（或改成单个数字），不要让它静默失效。`,
      )
    }
    // Exits are not new risk. Counting them against the opening quota let ten
    // intraday entries block the eleventh order even when it was a stop-loss.
    if (!reduceRisk && dailyCount >= maxDaily) {
      return reject(
        'DAILY_LIMIT',
        `今天在 ${currency} 已下单 ${dailyCount} 笔，达到 maxDailyOrders=${maxDaily}，拒绝继续下单。`,
      )
    }
  }

  const maxDailyNotional = limitFor(config.maxDailyNotional, currency)
  if (!unlimited) {
    if (maxDailyNotional === null) {
      return reject(
        'LIMIT_NOT_CONFIGURED',
        `maxDailyNotional 里没有 ${currency} 这一档。请补上该币种（或加一个 default），不要让它静默失效。`,
      )
    }
    if (!reduceRisk && notional !== null && dailyNotional + notional > maxDailyNotional) {
      return reject(
        'DAILY_NOTIONAL_LIMIT',
        `今天在 ${currency} 累计下单金额约 ${dailyNotional.toFixed(2)}，再加这笔 ${notional.toFixed(2)} ` +
          `会超过 maxDailyNotional=${maxDailyNotional} ${currency}，拒绝下单。`,
      )
    }
  }

  const fingerprint = fingerprintOf({ symbol, side, quantity, orderType, price })
  // A ticket's own reservation is not a duplicate of itself: the entry was written
  // at proposal time and must be ignored while that same ticket is reviewed/executed.
  const duplicate = (recentOrders || []).find(
    (entry) =>
      entry.fingerprint === fingerprint &&
      now - entry.at < DUPLICATE_WINDOW_MS &&
      !(ignoreTicketId && (entry.ticketId === ignoreTicketId || entry.ticketIds?.includes(ignoreTicketId))),
  )
  if (!unlimited && duplicate) {
    return reject(
      'DUPLICATE_ORDER',
      `60 秒内已经提交过完全相同的订单（${symbol} ${side} ${quantity}），拒绝重复下单。若确实要再下一笔，请等一分钟或改动数量。`,
    )
  }

  // Live confirmation is a single-use nonce minted with the ticket, not a phrase
  // that can be derived from the order itself. The old derived phrase was both
  // written by the same model that proposed the trade and permanently burned
  // after one use, so the second identical order could never be placed.
  if (mode === 'live' && checkConfirm) {
    const given = String(input.confirm ?? '').trim()
    if (!given) {
      return reject(
        'CONFIRM_REQUIRED',
        '实盘下单必须带 confirm。确认码在面板「最近票据」里，由使用者读给执行者；工具不会把它回显出来。',
      )
    }
    if (confirmInputHash && confirmNonceHash) {
      const a = Buffer.from(String(confirmInputHash), 'utf8')
      const b = Buffer.from(String(confirmNonceHash), 'utf8')
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        return reject(
          'CONFIRM_MISMATCH',
          'confirm 不匹配。请向使用者索取面板上这张票的确认码（32 位十六进制），不要猜测或复用旧码。',
        )
      }
    } else if (confirmNonce) {
      // Legacy path for callers that still hold the plaintext (tests only).
      if (given.toUpperCase() !== String(confirmNonce).toUpperCase()) {
        return reject('CONFIRM_MISMATCH', 'confirm 不匹配。请向使用者索取面板上这张票的确认码。')
      }
    } else {
      return reject('CONFIRM_REQUIRED', '实盘执行必须来自 lb_review 的票据，票据里带着这次的一次性确认码。')
    }
  }

  return {
    ok: true,
    order: {
      symbol,
      side,
      quantity,
      orderType,
      price,
      market,
      currency,
      lotSize: lot,
      notional,
      fingerprint,
      session: { date: clock.date, time: clock.time, open: clock.open },
    },
  }
}

function reject(code, message) {
  return { ok: false, code, message }
}

/** Compact human summary used in tool results and audit entries. */
export function describeOrder(order) {
  const side = order.side === 'Buy' ? '买入' : '卖出'
  const price = order.orderType === 'MO' ? '市价' : `限价 ${order.price}`
  return `${side} ${order.symbol} ${order.quantity} 股，${price}`
}

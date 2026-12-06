/**
 * Build the execution context for an approved ticket: a fresh quote (CLI first,
 * then the broker, then the public feed), the pool allowance that quote implies,
 * the live quote freshness gate, the snapshot drift inputs, and the broker
 * holding that decides whether a Sell is an exit. A local-paper Team Pilot can
 * opt into its stricter quote age bound; a usable price alone is not enough.
 *
 * The order of these checks is part of the contract: allowance is computed from
 * the quote before the freshness gate, and a live order without a quote or
 * without a proposal snapshot is refused rather than submitted blind.
 */

const REQUIRED = [
  'cliQuoteMap',
  'quoteMap',
  'fetchQuotes',
  'publicQuoteMap',
  'poolAllowance',
  'assertPoolAllowance',
  'quoteAgeMs',
  'marketOf',
  'staleQuoteMessage',
  'brokerPaperHeldQty',
  'liveHeldQty',
  'reducesRisk',
]

export function createExecContext(deps = {}) {
  for (const name of REQUIRED) {
    if (typeof deps[name] !== 'function') throw new TypeError(`createExecContext 需要 ${name} 函数。`)
  }
  const {
    cliQuoteMap,
    quoteMap,
    fetchQuotes,
    publicQuoteMap,
    poolAllowance,
    assertPoolAllowance,
    quoteAgeMs,
    marketOf,
    staleQuoteMessage,
    brokerPaperHeldQty,
    liveHeldQty,
    reducesRisk,
    settings,
    num,
    now = Date.now,
  } = deps

  return async function prepareExecution({ pending, mode, liveLike, brokerVenue, brokerPaperResolved, creds, ticketId, pilotMaxMarketDataAgeMs, brokerPaperPreflight = false }) {
    const symbol = pending.fields.symbol
    const pilot = mode === 'paper' && !liveLike && !brokerVenue && pilotMaxMarketDataAgeMs !== undefined
    const pilotQuoteRefusal = () => Object.assign(new Error(`[TEAM_QUOTE] ${symbol} 没有符合试点时效要求的行情；未执行，票据可在有效期内重试。`), {
      code: 'TEAM_QUOTE', definitive: true,
    })
    if (pilot && (!Number.isSafeInteger(pilotMaxMarketDataAgeMs) || pilotMaxMarketDataAgeMs <= 0)) throw pilotQuoteRefusal()

    const strictPaperQuote = brokerPaperPreflight === true && mode === 'broker-paper' && liveLike && brokerVenue
    const strictQuote = pilot || strictPaperQuote
    const maxAge = pilot ? pilotMaxMarketDataAgeMs : settings.maxQuoteAgeMs
    const eligible = (candidate) => {
      if (!strictQuote) return candidate
      // Reserve rechecks freshness at fill time. Here a fetch timestamp is
      // never exchange evidence, and even the public feed can be delayed.
      if (!candidate || candidate.quotedAtSource === 'fetch') return null
      const price = Number(candidate.lastDone)
      if (!Number.isFinite(price) || price <= 0) return null
      const age = quoteAgeMs(candidate, now(), { market: marketOf(symbol) })
      return Number.isFinite(age) && age >= 0 && age <= maxAge ? candidate : null
    }

    // Ordinary execution still takes the first available quote. The pilot
    // (and broker-paper preflight) takes the first eligible one.
    let quote = null
    try {
      quote = eligible(cliQuoteMap([symbol])?.[symbol] ?? null)
    } catch (error) {
      if (!strictQuote) throw error
    }
    if (!quote && creds) {
      try {
        quote = eligible(quoteMap(await fetchQuotes(creds, [symbol]))[symbol] ?? null)
      } catch {
        quote = null
      }
    }
    if (!quote && !liveLike) {
      try {
        const fallback = await publicQuoteMap([symbol])
        quote = eligible(fallback?.[symbol] ?? null)
      } catch (error) {
        if (!pilot) throw error
      }
    }
    if (pilot && !quote) throw pilotQuoteRefusal()
    if (strictPaperQuote && !quote) throw new Error(`[STALE_QUOTE] ${symbol} 缺少带有效交易所时间的最新行情。`)

    const allowance = poolAllowance(pending.role, symbol, mode, quote ? { [symbol]: quote } : {}, ticketId)
    assertPoolAllowance(allowance)

    // A live fill on a quote older than maxQuoteAgeMs is a fill on history: the
    // drift check below would happily compare today's price with yesterday's.
    if (liveLike) {
      const age = quoteAgeMs(quote, now(), { market: marketOf(symbol) })
      const stale = staleQuoteMessage({ symbol, age, maxQuoteAgeMs: settings.maxQuoteAgeMs })
      if (stale) throw new Error(stale)
    }

    const snapshotPrice = Number(pending.snapshot?.lastDone)
    const livePrice = num(quote?.lastDone)
    const hasSnapshot = Number.isFinite(snapshotPrice) && snapshotPrice > 0
    const hasLive = Number.isFinite(livePrice) && livePrice > 0
    if (liveLike && !hasLive) {
      throw new Error(
        `[NO_QUOTE] ${brokerVenue ? '长桥模拟盘' : '实盘'}执行前必须拿到 ${symbol} 的最新价核对漂移，但行情为空；` +
          '为了不盲下单，本次拒绝。稍后重试用 lb_execute_ticket，票据仍在有效期内。',
      )
    }
    if (liveLike && !hasSnapshot) {
      // Without a proposal snapshot there is nothing to compare against, so the
      // drift guard below would silently not run on a real order.
      throw new Error(
        `[NO_SNAPSHOT] 票据 ${ticketId} 没有提案时的价格快照，实盘无法核对漂移，拒绝执行；请重新 lb_propose。`,
      )
    }

    // Only a Sell that the real account can cover is an exit. Fetch the
    // broker holding once; unknown means "treat it as an entry" (fail closed).
    const liveHeld =
      (mode === 'live' || brokerVenue) && String(pending.fields.side) === 'Sell'
        ? brokerVenue
          ? await brokerPaperHeldQty(symbol, brokerPaperResolved)
          : await liveHeldQty(symbol)
        : null
    const riskReducing = reducesRisk(pending.fields, { mode, liveHeld })

    return { quote, allowance, liveHeld, riskReducing, snapshotPrice, livePrice, hasSnapshot, hasLive }
  }
}

/**
 * Build the execution context for an approved ticket: a fresh quote (CLI first,
 * then the broker, then the public feed), the pool allowance that quote implies,
 * the live quote freshness gate, the snapshot drift inputs, and the broker
 * holding that decides whether a Sell is an exit.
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

  return async function prepareExecution({ pending, mode, liveLike, brokerVenue, brokerPaperResolved, creds, ticketId }) {
    const symbol = pending.fields.symbol

    // Fresh price: a proposal made on a stale quote must not execute silently.
    let quote = cliQuoteMap([symbol])?.[symbol] ?? null
    if (!quote && creds) {
      try {
        quote = quoteMap(await fetchQuotes(creds, [symbol]))[symbol] ?? null
      } catch {
        quote = null
      }
    }
    if (!quote && !liveLike) {
      // Paper mode may run without credentials; the public feed is enough to
      // notice a ticket that went stale, even if it is not authoritative.
      const fallback = await publicQuoteMap([symbol])
      quote = fallback?.[symbol] ?? null
    }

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

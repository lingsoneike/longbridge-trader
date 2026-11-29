/**
 * Re-validate an approved ticket immediately before it is burned.
 *
 * Two passes, both from the same counters and quote:
 *  1. live-like orders must still pass the live rules, including the ticket
 *     nonce (the confirmation the human read back) unless the venue is the
 *     broker's paper account, which has no confirmation code;
 *  2. every order passes the paper rules again, because the review snapshot can
 *     be minutes old and daily caps may have moved.
 */

export function createExecRecheck(deps = {}) {
  const required = ['validateOrder', 'settings', 'dailyCount', 'dailyNotionalToday', 'hashNonce', 'poolLabelFor', 'marketOf', 'sessionState', 'sessionNow', 'currencyOfSymbol', 'recentOrders', 'now']
  for (const name of required) {
    if (deps[name] === undefined) throw new TypeError(`createExecRecheck 需要 ${name}。`)
  }
  const {
    validateOrder,
    settings,
    dailyCount,
    dailyNotionalToday,
    hashNonce,
    poolLabelFor,
    marketOf,
    sessionState,
    sessionNow,
    currencyOfSymbol,
    recentOrders,
    now = Date.now,
  } = deps

  return function recheckExecution({ pending, ticketId, confirm, brokerVenue, liveLike, quote, allowance, riskReducing, shadowBroker, enforceLimits, afterLive = null }) {
    const symbol = pending.fields.symbol

    if (liveLike) {
      const execCurrency = pending.fields.currency || currencyOfSymbol(symbol)
      const checked = validateOrder(
        { ...pending.fields, confirm: brokerVenue ? undefined : confirm },
        {
          config: settings,
          mode: 'live',
          checkConfirm: !brokerVenue,
          dailyCount: dailyCount(execCurrency),
          dailyNotional: dailyNotionalToday(execCurrency),
          // The confirmation is the ticket's own nonce: minted at proposal,
          // covered by the signature, single use. Only its HMAC is on the
          // ticket, so the tool path cannot read the code out of state.json.
          confirmNonceHash: pending.nonceHash,
          confirmInputHash: hashNonce(confirm),
          quote,
          recentOrders,
          ignoreTicketId: ticketId,
          poolAvailable: allowance.available,
          poolLabel: poolLabelFor(pending.role, allowance.currency),
          now: now(),
          session: sessionState(marketOf(symbol), sessionNow(), { holidays: settings.marketHolidays }),
          holidays: settings.marketHolidays,
          reduceRisk: riskReducing,
          unlimited: shadowBroker ? true : !enforceLimits,
        },
      )
      if (!checked.ok) throw new Error(`[${checked.code}] ${checked.message}`)
      if (afterLive) afterLive()
    } else if (afterLive) afterLive()

    const recheckCurrency = pending.fields.currency || currencyOfSymbol(symbol)
    const recheck = validateOrder(
      { ...pending.fields, confirm: undefined },
      {
        config: settings,
        mode: 'paper',
        dailyCount: dailyCount(recheckCurrency),
        dailyNotional: dailyNotionalToday(recheckCurrency),
        quote,
        recentOrders,
        ignoreTicketId: ticketId,
        poolAvailable: allowance.available,
        poolLabel: poolLabelFor(pending.role, allowance.currency),
        now: now(),
        session: sessionState(marketOf(symbol), sessionNow(), { holidays: settings.marketHolidays }),
        holidays: settings.marketHolidays,
        reduceRisk: riskReducing,
        unlimited: shadowBroker ? true : !enforceLimits,
      },
    )
    if (!recheck.ok) throw new Error(`[${recheck.code}] ${recheck.message}`)
    return true
  }
}

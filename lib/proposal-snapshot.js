/**
 * The proposal snapshot cascade: CLI → OpenAPI → public feed.
 *
 * The board lot travels with the snapshot because `lb_review` reads it back from
 * the ticket; without it HK live rules cannot prove a whole hand. The quote's
 * own timestamp is kept as `at` so the drift check knows how old the number is,
 * not when we asked for it.
 */

export function createProposalSnapshot(deps = {}) {
  const required = ['credentials', 'cliQuoteMap', 'quoteMap', 'fetchQuotes', 'publicQuoteMap', 'num', 'now', 'CLI_SOURCE', 'FEED_SOURCE']
  for (const name of required) {
    if (deps[name] === undefined) throw new TypeError(`createProposalSnapshot 需要 ${name}。`)
  }
  const { credentials, cliQuoteMap, quoteMap, fetchQuotes, publicQuoteMap, num, now, CLI_SOURCE, FEED_SOURCE } = deps

  const shaped = (symbol, quote, fallbackSource) => ({
    symbol,
    lastDone: num(quote.lastDone),
    prevClose: num(quote.prevClose),
    lotSize: Number.isInteger(Number(quote.lotSize)) && Number(quote.lotSize) > 0 ? Number(quote.lotSize) : null,
    at: num(quote.timestamp) || now(),
    quotedAt: quote.quotedAt || null,
    source: quote.source || fallbackSource,
  })

  return async function snapshotFor(symbol) {
    const cliSnapshot = cliQuoteMap([symbol])?.[symbol]
    if (cliSnapshot) return shaped(symbol, cliSnapshot, CLI_SOURCE)

    const resolved = await credentials()
    if (resolved.creds) {
      try {
        const q = quoteMap(await fetchQuotes(resolved.creds, [symbol]))[symbol]
        if (q) return shaped(symbol, q, 'openapi')
      } catch {
        // No credentials, or the live call failed: a public snapshot still beats
        // nothing, and it is all the paper price-drift check can use.
      }
    }

    const fallback = await publicQuoteMap([symbol])
    const q = fallback?.[symbol]
    return q ? shaped(symbol, q, FEED_SOURCE) : null
  }
}

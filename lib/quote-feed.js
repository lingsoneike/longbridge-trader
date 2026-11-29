// Quote lookup for the paper ledger: CLI → OpenAPI → public feed.
//
// The precedence is deliberate: the local CLI is the account's own view, the
// OpenAPI is the same broker through another door, and the public feed is the
// last resort that keeps the book from blanking during an outage. A factory so
// the three adapters can be swapped in tests without a real broker.

export function createQuoteFeed({
  paperPositions = () => [],
  cliQuotes,
  credentials,
  fetchQuotes,
  toQuoteMap,
  publicQuotes,
}) {
  return async function optionalQuotes(extraSymbols = []) {
    const symbols = Array.from(
      new Set([
        ...paperPositions().map((position) => position.symbol),
        ...(extraSymbols || []).map((symbol) => String(symbol).toUpperCase()),
      ]),
    )
    if (!symbols.length) return null

    const viaCli = cliQuotes(symbols)
    if (viaCli) return viaCli

    const resolved = await credentials()
    if (resolved?.creds) {
      try {
        return toQuoteMap(await fetchQuotes(resolved.creds, symbols.slice(0, 20)))
      } catch {
        // A quote outage should not blank the whole book: fall back to the feed.
      }
    }
    return publicQuotes(symbols)
  }
}

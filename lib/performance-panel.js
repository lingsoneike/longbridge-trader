// Performance block of the panel snapshot. Broker and local books answer the same
// question with different stats, and the client needs a stable shape either way:
// missing broker history still renders zeroes plus an explanatory note instead of
// crashing the card.

const EMPTY_BROKER_STATS = {
  fills: 0,
  closes: 0,
  wins: 0,
  losses: 0,
  winRate: null,
  realized: 0,
  commission: 0,
  byCurrency: null,
  mixedCurrency: false,
  lastFillAt: null,
}

function bookStats(perf, key) {
  const book = perf?.byBook?.[key]
  if (!book) return null
  return { fills: book.fills, closes: book.closes, realized: book.realized }
}

export function performancePanelView({ brokerLike, brokerPerf = null, perf, brokerUnrealized = 0, days }) {
  if (brokerLike) {
    return {
      ...(brokerPerf?.stats || EMPTY_BROKER_STATS),
      source: 'broker',
      days,
      note: brokerPerf?.note || null,
      books: null,
      unrealized: brokerUnrealized,
    }
  }
  const totals = perf?.totals || {}
  return {
    fills: totals.fills,
    realized: totals.realized,
    commission: totals.commission,
    // Money in different currencies is not additive: the panel shows these
    // per currency instead of one meaningless sum.
    byCurrency: totals.byCurrency || null,
    mixedCurrency: Boolean(totals.mixedCurrency),
    unrealized: totals.unrealized,
    source: 'local',
    days,
    note: null,
    books: {
      paper: bookStats(perf, 'paper'),
      shadow: bookStats(perf, 'shadow'),
    },
  }
}

/** Orders and performance for the broker tabs.
 *
 * A live tab needs OpenAPI credentials even when the CLI can read positions; the
 * broker-paper tab receives its trade context from the account reader. When no
 * trade context is available the view still explains what is missing instead of
 * rendering an empty book, which would read as "you have no orders".
 */
export function createBrokerViews({ credentials, contexts, ordersFor, performanceFor }) {
  return async function loadBrokerViews(mode, brokerTrade = null) {
    const brokerLike = mode === 'live' || mode === 'broker-paper'
    if (!brokerLike) return { brokerTrade: null, brokerOrders: null, brokerPerf: null }
    let trade = brokerTrade
    if (mode === 'live') {
      try {
        const resolved = await credentials()
        if (resolved?.creds) trade = contexts(resolved.creds).trade
      } catch {
        trade = null
      }
    }
    if (trade) {
      return {
        brokerTrade: trade,
        brokerOrders: await ordersFor(trade, mode === 'broker-paper' ? 'broker-paper' : 'live'),
        brokerPerf: await performanceFor(trade),
      }
    }
    return {
      brokerTrade: null,
      brokerOrders: {
        rows: [],
        counts: null,
        note: mode === 'broker-paper' ? '长桥模拟凭证不可用，读不到委托。' : '实盘委托需要 OpenAPI 凭证；CLI 只读持仓与资产。',
      },
      brokerPerf: {
        stats: null,
        note: mode === 'broker-paper' ? '长桥模拟凭证不可用，算不出业绩。' : '实盘业绩需要 OpenAPI 凭证，读不到成交历史。',
      },
    }
  }
}

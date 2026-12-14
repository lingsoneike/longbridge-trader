/** Orders and performance for the broker tabs.
 *
 * Both broker modes reuse the trade context chosen by the account reader. CLI
 * can supply positions, but it does not supply this order view. When no
 * trade context is available the view still explains what is missing instead of
 * rendering an empty book, which would read as "you have no orders".
 */
export function createBrokerViews({ ordersFor, performanceFor }) {
  return async function loadBrokerViews(mode, brokerTrade = null, paperRef = null) {
    const brokerLike = mode === 'live' || mode === 'broker-paper'
    if (!brokerLike) return { brokerTrade: null, brokerOrders: null, brokerPerf: null }
    if (brokerTrade) {
      const [brokerOrders, brokerPerf] = await Promise.all([ordersFor(brokerTrade, mode, paperRef), performanceFor(brokerTrade, mode, paperRef)])
      return { brokerTrade, brokerOrders, brokerPerf }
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

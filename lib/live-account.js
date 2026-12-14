/** Read the broker account for the panel, per venue.
 *
 * The panel shows a different book depending on the mode: the local paper book
 * needs no broker read. In both broker modes, positions, balances and order
 * views share one trade context; CLI supplies read-only live assets only when
 * no OpenAPI account is configured.
 * Each read keeps its own note so a partial failure never blanks the whole tab.
 * Longbridge rejects two concurrent asset requests on one paper token, so the
 * balance and positions are fetched sequentially, never with Promise.all. */
export function createLiveAccountReader({
  settings,
  cliPositions,
  cliAssets,
  brokerPaperAccount,
  readTradePositions,
  withTimeout,
  num,
}) {
  return async function readLiveAccount(mode, channels = { cli: false }, resolvedPaper) {
    const liveAccount = { positions: [], cash: [], totals: [], note: null, managed: false }
    let brokerTrade = null
    const label = mode === 'broker-paper' ? '长桥模拟' : '实盘'
    if (mode === 'broker-paper' || (mode === 'live' && channels.credentials)) {
      try {
        if (mode === 'broker-paper' && resolvedPaper === null) throw new Error('长桥模拟凭证不可用')
        brokerTrade = mode === 'broker-paper' ? (await brokerPaperAccount(resolvedPaper)).trade : channels.trade()
        if (!brokerTrade) throw new Error('OpenAPI 交易通道不可用')
        liveAccount.managed = true
        try {
          const balances = await withTimeout(brokerTrade.accountBalance(), settings.quoteTimeoutMs, `拉取${label}余额`)
          liveAccount.cash = (balances || []).map((b) => ({
            currency: b.currency,
            amount: num(b.totalCash),
            cash: num(b.totalCash),
            buyPower: num(b.buyPower),
            netAssets: num(b.netAssets),
          }))
        } catch (error) {
          liveAccount.note = `${label}余额读取失败：${error?.message || error}`
        }
        try {
          liveAccount.positions = await readTradePositions(brokerTrade, label)
        } catch (error) {
          const message = `${label}持仓读取失败：${error?.message || error}`
          liveAccount.note = liveAccount.note ? `${liveAccount.note}；${message}` : message
        }
      } catch (error) {
        liveAccount.note = `${label}账户读取失败：${error?.message || error}`
      }
    } else if (mode === 'live') {
      if (channels.cli) {
        liveAccount.managed = true
        try {
          liveAccount.positions = cliPositions({ binary: settings.cliPath || undefined })
        } catch (error) {
          liveAccount.note = `读 CLI 持仓失败：${error?.message || error}`
        }
        try {
          const assets = cliAssets()
          liveAccount.cash = Object.entries(assets).map(([currency, row]) => ({
            currency,
            netAssets: row.netAssets,
            cash: row.cash,
            buyPower: row.buyPower,
          }))
        } catch (error) {
          liveAccount.note = liveAccount.note || `读 CLI 资产失败：${error?.message || error}`
        }
      } else {
        liveAccount.note = '实盘持仓需要长桥 CLI 或 OpenAPI 交易权限；当前两者都不就绪。'
      }
    }
    return { liveAccount, brokerTrade }
  }
}

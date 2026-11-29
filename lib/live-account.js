/** Read the broker account for the panel, per venue.
 *
 * The panel shows a different book depending on the mode: the local paper book
 * needs no broker read, broker-paper reads the Longbridge paper account, and
 * live prefers the CLI (positions + assets) and otherwise says what is missing.
 * Each read keeps its own note so a partial failure never blanks the whole tab.
 * Longbridge rejects two concurrent asset requests on one paper token, so the
 * balance and positions are fetched sequentially, never with Promise.all. */
export function createLiveAccountReader({
  settings,
  cliPositions,
  cliAssets,
  brokerPaperAccount,
  brokerPaperPositions,
  withTimeout,
  num,
}) {
  return async function readLiveAccount(mode, channels = { cli: false }) {
    const liveAccount = { positions: [], cash: [], totals: [], note: null, managed: false }
    let brokerTrade = null
    if (mode === 'broker-paper') {
      try {
        const { trade } = await brokerPaperAccount()
        brokerTrade = trade
        liveAccount.managed = true
        try {
          const balances = await withTimeout(trade.accountBalance(), settings.quoteTimeoutMs, '拉取模拟盘余额')
          liveAccount.cash = (balances || []).map((b) => ({
            currency: b.currency,
            amount: num(b.totalCash),
            cash: num(b.totalCash),
            buyPower: num(b.buyPower),
            netAssets: num(b.netAssets),
          }))
        } catch (error) {
          liveAccount.note = `长桥模拟余额读取失败：${error?.message || error}`
        }
        try {
          liveAccount.positions = await brokerPaperPositions()
        } catch (error) {
          const message = `长桥模拟持仓读取失败：${error?.message || error}`
          liveAccount.note = liveAccount.note ? `${liveAccount.note}；${message}` : message
        }
      } catch (error) {
        liveAccount.note = `长桥模拟账户读取失败：${error?.message || error}`
      }
    }
    if (mode === 'live') {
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

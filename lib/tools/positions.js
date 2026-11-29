/**
 * lb_positions: holdings and cash for all three venues.
 *
 *   paper        local ledger (cash + marks, longs and shorts)
 *   broker-paper Longbridge paper account over OpenAPI
 *   live         broker account; without OpenAPI creds the local CLI is used
 *                read-only, and the shadow book is shown separately because it
 *                is local calibration, not a broker holding.
 *
 * Quote failures must never hide the position list, so the quote fetch is
 * best-effort in both broker branches.
 */
export const POSITIONS_DESCRIPTION =
  '查看持仓与现金。插件模拟盘读本地账本；长桥模拟盘读 paper 账户；实盘优先读券商真实账户（需要 OpenAPI 凭证），' +
  '没有凭证时用本机长桥 CLI 只读展示真实账户，并单列「影子单持仓」（模拟账本，不是真实持仓）。只读。'

export const POSITIONS_PARAMETERS = {
  fields: {
    type: 'array',
    items: { type: 'string' },
    description:
      '只返回这些列，例如 ["symbol","quantity","unrealizedPnl"]；可用：symbol、symbolName、side、quantity、avgCost、lastPrice、marketValue、unrealizedPnl。',
  },
}

export function createPositionsTool({
  modeOf,
  brokerPaperAccount,
  brokerPaperPositions,
  fetchQuotes,
  quoteMap,
  num,
  money,
  signed,
  symbolNames,
  positionsTable,
  optionalQuotes,
  paper,
  credentials,
  cliReady,
  cliPositions,
  cliAssets,
  settings,
  contexts,
  withTimeout,
  qty,
  price,
}) {
  return async function executePositions(args = {}) {
    const mode = modeOf()
    const positionView = (rows) => positionsTable(rows, args?.fields)
    if (mode === 'broker-paper') {
      const { creds, trade } = await brokerPaperAccount()
      const balances = await withTimeout(trade.accountBalance(), settings.quoteTimeoutMs, '拉取模拟盘余额')
      const rows = await brokerPaperPositions()
      let quotes = {}
      if (rows.length) {
        try {
          quotes = quoteMap(await fetchQuotes(creds, rows.map((r) => r.symbol)))
        } catch {
          // A quote failure must not hide the position list.
        }
      }
      for (const row of rows) {
        const last = num(quotes[row.symbol]?.lastDone)
        if (Number.isFinite(last)) {
          row.lastPrice = last
          row.marketValue = last * row.quantity
          row.unrealizedPnl = (last - row.avgCost) * row.quantity
          row.unrealizedPct = row.avgCost > 0 ? (last - row.avgCost) / row.avgCost : 0
        }
      }
      const cashLines = (balances || [])
        .map(
          (b) =>
            `${b.currency}: 总现金 ${money(b.totalCash)}，可用 ${money((b.cashInfos || [])[0]?.availableCash)}，购买力 ${money(b.buyPower)}`,
        )
        .join('\n')
      return ['【长桥模拟账户】', cashLines || '（无余额数据）', '', positionView(rows), rows.length ? '' : '（模拟账户空仓）']
        .filter((line) => line !== '')
        .join('\n')
    }
    if (mode === 'paper') {
      const quotes = await optionalQuotes()
      const snapshot = paper.snapshot(quotes)
      const cashLines = Object.entries(paper.state.cash)
        .filter(([, v]) => v !== 0)
        .map(([c, v]) => `${c} ${money(v)}`)
        .join('；')
      const totals = Object.entries(snapshot.byCurrency)
        .map(([c, v]) => `${c} 市值 ${money(v.marketValue)}，浮盈 ${signed(v.unrealizedPnl, c)}`)
        .join('\n')
      if (snapshot.rows.length) {
        const names = await symbolNames(snapshot.rows.map((row) => row.symbol))
        for (const row of snapshot.rows) row.symbolName = names.get(String(row.symbol).toUpperCase()) || null
      }
      return [
        '【模拟盘】',
        `现金：${cashLines || '—'}`,
        totals || '',
        '',
        positionView([...snapshot.rows, ...snapshot.shorts]),
        quotes ? '' : '（无行情：现价按成本价显示；配置凭证后可与市价对比）',
      ]
        .filter((line) => line !== '')
        .join('\n')
    }

    const resolvedNow = await credentials()
    if (!resolvedNow.creds) {
      // The CLI is read-only but sufficient to show the real account; trades still
      // need OpenAPI credentials, so say that instead of refusing to show anything.
      const lines = ['（没有长桥 OpenAPI 凭证：券商账户经本机长桥 CLI 只读展示。）']
      if (cliReady()) {
        try {
          const cliRows = cliPositions({ binary: settings.cliPath || undefined }).map((p) => ({
            symbol: p.symbol,
            symbolName: p.name,
            quantity: p.quantity,
            available: p.available,
            avgCost: p.costPrice,
            currency: p.currency,
            lastPrice: Number.NaN,
            marketValue: Number.NaN,
            unrealizedPnl: Number.NaN,
            unrealizedPct: Number.NaN,
          }))
          lines.push('【实盘账户（长桥 CLI）】')
          lines.push(positionView(cliRows))
          const assets = cliAssets()
          const cashLine = Object.entries(assets)
            .map(([c, v]) => `${c} 净资产 ${money(v.netAssets)}，现金 ${money(v.cash)}`)
            .join('；')
          if (cashLine) lines.push(`资产：${cashLine}`)
        } catch (error) {
          lines.push(`（CLI 读取失败：${error.message}）`)
        }
      } else {
        lines.push('（本机也没有可用的长桥 CLI，实盘账户读不到；交易必须配置 OpenAPI 凭证。）')
      }
      const shadowRows = Object.entries(paper.state.positions)
        .filter(([, position]) => position.book === 'shadow')
        .map(([symbol, position]) => ({
          symbol,
          symbolName: symbol,
          quantity: position.quantity,
          avgCost: position.avgCost,
          currency: position.currency,
          lastPrice: Number.NaN,
          marketValue: Number.NaN,
          unrealizedPnl: Number.NaN,
          unrealizedPct: Number.NaN,
        }))
      if (shadowRows.length) {
        const shadowNames = await symbolNames(shadowRows.map((row) => row.symbol))
        for (const row of shadowRows) row.symbolName = shadowNames.get(String(row.symbol).toUpperCase()) || null
        lines.push('【影子单持仓（模拟账本，不是真实持仓）】')
        lines.push(positionView(shadowRows))
      }
      return lines.join('\n')
    }
    const creds = resolvedNow.creds
    const { trade } = contexts(creds)
    const [positions, balances] = await Promise.all([
      withTimeout(trade.stockPositions(), settings.quoteTimeoutMs, '拉取持仓'),
      withTimeout(trade.accountBalance(), settings.quoteTimeoutMs, '拉取账户余额'),
    ])
    const rows = (positions.channels || []).flatMap((channel) =>
      (channel.positions || []).map((p) => ({
        symbol: p.symbol,
        symbolName: p.symbolName,
        quantity: num(p.quantity),
        available: num(p.availableQuantity),
        avgCost: num(p.costPrice),
        currency: p.currency,
        lastPrice: null,
        marketValue: Number.NaN,
        unrealizedPnl: Number.NaN,
        unrealizedPct: Number.NaN,
      })),
    )
    let quotes = {}
    if (rows.length) {
      try {
        quotes = quoteMap(await fetchQuotes(creds, rows.map((r) => r.symbol)))
      } catch {
        // A quote failure must not hide the position list.
      }
    }
    for (const row of rows) {
      const last = num(quotes[row.symbol]?.lastDone)
      if (Number.isFinite(last)) {
        row.lastPrice = last
        row.marketValue = last * row.quantity
        row.unrealizedPnl = (last - row.avgCost) * row.quantity
        row.unrealizedPct = row.avgCost > 0 ? (last - row.avgCost) / row.avgCost : 0
      }
    }
    const cashLines = (balances || [])
      .map(
        (b) =>
          `${b.currency}: 总现金 ${money(b.totalCash)}，可用 ${money((b.cashInfos || [])[0]?.availableCash)}，购买力 ${money(b.buyPower)}`,
      )
      .join('\n')
    // The shadow book is local calibration, not the broker account. Hiding it
    // whenever OpenAPI credentials exist made those fills invisible; label it.
    const shadowRows = [
      ...Object.values(paper.state.positions || {})
        .filter((p) => p.book === 'shadow' && p.quantity > 0)
        .map((p) => `${p.symbol} 多 ${qty(p.quantity)} 股，成本 ${price(p.avgCost)}`),
      ...Object.values(paper.state.shorts || {})
        .filter((s) => s.book === 'shadow' && s.quantity > 0)
        .map((s) => `${s.symbol} 空 ${qty(s.quantity)} 股，成本 ${price(s.avgPrice)}`),
    ]
    return [
      '【实盘账户】',
      cashLines || '（无余额数据）',
      '',
      positionView(rows),
      shadowRows.length ? `\n【影子仓（仅模拟账本，不是券商持仓）】\n${shadowRows.join('\n')}` : null,
    ]
      .filter((line) => line !== null)
      .join('\n')
  }
}

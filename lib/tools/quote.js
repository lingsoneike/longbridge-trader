/**
 * lb_quote: a batch of quotes, an optional short K-line window, and the paper
 * ledger sweep that read-only calls have always done. Quote-source priority is
 * CLI -> OpenAPI -> public feed, and the first line always says which one won.
 *
 * All I/O is injected so the formatter and the source fallback order can be
 * tested without a broker, CLI, or network.
 */
export const QUOTE_DESCRIPTION =
  '拉取长桥行情：一批标的的最新报价（昨收、开高低、成交量、涨跌幅），可选附带最近 N 根 K 线。' +
  '代码格式 700.HK / AAPL.US / 600519.SH，单次最多 20 个。不下单；但会顺带撮合模拟盘里已到价、可成交的挂单（账本里的委托）。' +
  '数据源优先级：本机已登录的长桥 CLI → OpenAPI 凭证 → 腾讯公开行情（免凭据，只给价格）。输出第一行会写明来源。'

export const QUOTE_PARAMETERS = {
  symbols: {
    type: 'array',
    items: { type: 'string' },
    required: true,
    description: '标的代码数组，例如 ["700.HK","AAPL.US"]，最多 20 个。',
  },
  count: {
    type: 'number',
    description: '附带最近多少根 K 线，0 或不填表示不返回，最大 60。',
  },
  period: {
    type: 'string',
    description: 'K 线周期：day（默认）/ week / month / min60 / min30 / min15 / min5。',
  },
  fields: {
    type: 'array',
    items: { type: 'string' },
    description: '可选：只返回这些列（symbol / lastDone / prevClose / changePct / open / high / low / volume）。',
  },
}

export function createQuoteHandler({
  settings,
  credentials,
  cliQuoteMap,
  sourceLabel,
  quoteMap,
  fetchQuotes,
  publicQuoteMap,
  credentialsHint,
  num,
  price,
  pct,
  filterQuoteRows,
  table,
  NL,
  cliKlines,
  PERIODS,
  contexts,
  withTimeout,
  explainError,
  ts,
  qty,
  marketOf,
  sessionState,
  paper,
  recordTradeSample,
  modeOf = () => 'paper',
  now = Date.now,
}) {
  return async function executeQuote(args = {}) {
    const symbols = (args.symbols || []).map((s) => String(s).trim().toUpperCase()).filter(Boolean)
    if (!symbols.length) throw new Error('symbols 不能为空。')
    if (symbols.length > 20) throw new Error('一次最多查 20 个标的。')
    const mode = modeOf()
    const resolved = await credentials()
    let map = null
    let label = ''
    const viaCli = cliQuoteMap(symbols)
    if (viaCli) {
      map = viaCli
      label = sourceLabel(viaCli)
    }
    if (!map && resolved.creds) {
      try {
        map = quoteMap(await fetchQuotes(resolved.creds, symbols))
        label = '长桥 OpenAPI'
      } catch (error) {
        if (settings.publicQuotes === false) throw error
      }
    }
    if (!map) {
      map = await publicQuoteMap(symbols)
      if (!map) throw new Error(credentialsHint(resolved))
      label = '腾讯公开行情（免凭据，可能延迟）'
    }
    const usedCli = Boolean(viaCli)

    const rows = [['代码', '最新', '昨收', '涨跌幅', '开', '高', '低', '成交量']]
    for (const symbol of symbols) {
      const q = map[symbol]
      if (!q) {
        rows.push([symbol, '无数据', '—', '—', '—', '—', '—', '—'])
        continue
      }
      const last = num(q.lastDone)
      const prev = num(q.prevClose)
      const change = prev > 0 ? (last - prev) / prev : Number.NaN
      rows.push([
        symbol,
        // A halted name keeps printing its last trade; without the marker the
        // caller cannot tell "flat" from "suspended".
        q.halted ? `${price(last)}（停牌）` : price(last),
        price(prev),
        pct(change),
        price(q.open),
        price(q.high),
        price(q.low),
        num(q.volume).toLocaleString('en-US'),
      ])
    }
    let text = `来源：${label}${NL}${table(filterQuoteRows(rows, args.fields))}`
    if (label.includes('腾讯')) {
      text += `${NL}注意：公开行情只能看价格和涨跌；K 线、盘口、经纪商队列、逐笔成交都需要长桥凭证（lb_status 看状态）。`
    }

    const count = Math.min(Math.max(Number(args.count) || 0, 0), 60)
    if (count > 0 && (usedCli || resolved.creds)) {
      const periodKey = String(args.period || 'day').toLowerCase()
      for (const symbol of symbols.slice(0, 5)) {
        try {
          let bars
          if (usedCli) {
            bars = cliKlines(
              symbol,
              { period: periodKey, count },
              { timeoutMs: settings.quoteTimeoutMs, binary: settings.cliPath || undefined },
            )
          } else {
            const period = PERIODS[periodKey] ?? PERIODS.day
            const { quote } = contexts(resolved.creds)
            bars = await withTimeout(quote.candlesticks(symbol, period, count, 0, 0), settings.quoteTimeoutMs, `拉取 ${symbol} K 线`)
          }
          const lines = (bars || [])
            .slice(-Math.min(count, 60))
            .map((bar) => `${ts(bar.timestamp)}  收 ${price(bar.close)}  量 ${num(bar.volume).toLocaleString('en-US')}`)
          text += `\n\n${symbol} 最近 ${lines.length} 根：\n${lines.join('\n')}`
        } catch (error) {
          text += `\n\n${symbol} K 线获取失败：${explainError(error)}`
        }
      }
    }

    if (mode === 'paper') {
      // sweep() fills resting limit orders. It sits inside a read-only tool, so
      // at minimum its closed trades must reach the calibration ledger the same
      // way placePaper()es do. Session/holiday state comes from the same clock
      // the gate uses: a closed market must not fill anything.
      const sweepSessions = {}
      for (const symbol of Object.keys(map)) {
        const market = marketOf(symbol)
        sweepSessions[market] = sessionState(market, now(), { holidays: settings.marketHolidays })
      }
      const fills = paper.sweep(map, {
        sessions: sweepSessions,
        holidays: settings.marketHolidays,
        // Fills must use the configured slippage and reject stale quotes, or the
        // ledger quietly fills at prices the market never traded at.
        slippageBps: settings.slippageBps,
        maxQuoteAgeMs: settings.maxQuoteAgeMs,
        participationRate: settings.participationRate,
        fillOnTouch: settings.fillOnTouch,
      })
      // Keep persisted marks fresh: lb_guard falls back to state.lastPrice when a
      // later call has no quotes, and a stale mark is a wrong stop-loss.
      paper.mark(map)
      for (const fill of fills) if (fill.side === 'Sell') recordTradeSample(fill)
      if (fills.length) {
        text += `\n\n模拟盘挂单成交：\n${fills
          .map((o) => `- ${o.id} ${o.symbol} ${o.side === 'Buy' ? '买入' : '卖出'} ${qty(o.quantity)} @ ${price(o.avgFillPrice)}`)
          .join('\n')}`
      }
    }
    return text
  }
}

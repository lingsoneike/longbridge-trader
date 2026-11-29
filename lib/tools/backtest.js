// lb_backtest: rule validation, CLI candles, engine call and result table.
// The handler is a plain async function over injected dependencies so the
// failure modes (missing CLI, bad params, empty candles) stay unit-testable.

export const BACKTEST_DESCRIPTION =
  '用历史 K 线回测一条规则（ma 均线交叉 / rsi 超买超卖 / breakout 突破），给出收益、胜率、最大回撤和买入持有对比。' +
  '需要本机已登录的长桥 CLI 提供历史 K 线，结果存进 backtest.json。它回答「这条规则在这个标的上赚过钱没有」，不是收益承诺。'

export const BACKTEST_PARAMETERS = {
  symbol: { type: 'string', required: true, description: '标的代码，例如 700.HK。' },
  rule: { type: 'string', description: '规则：ma（默认）/ rsi / breakout。' },
  period: { type: 'string', description: 'K 线周期，默认 day，可选 week / month / min60 等。' },
  count: { type: 'number', description: '取最近多少根 K 线，默认 250，最多 1000。' },
  start: { type: 'string', description: '起始日期 YYYY-MM-DD（给了 start/end 就按日期取历史）。' },
  end: { type: 'string', description: '结束日期 YYYY-MM-DD。' },
  fast: { type: 'number', description: 'ma 规则快线，默认 10。' },
  slow: { type: 'number', description: 'ma 规则慢线，默认 30。' },
  rsiBuy: { type: 'number', description: 'rsi 规则买入阈值，默认 30。' },
  rsiSell: { type: 'number', description: 'rsi 规则卖出阈值，默认 70。' },
  lookback: { type: 'number', description: 'breakout 规则的突破窗口，默认 20。' },
}

export function createBacktest({
  settings,
  ruleIds,
  cliReady,
  cliKlineHistory,
  cliKlines,
  explainError,
  runBacktest,
  saveBacktest,
  defaultBacktestFile,
  money,
  pct,
  price,
  signed,
  ts,
  table,
  NL,
}) {
  return async function backtest(args) {
    if (!cliReady()) throw new Error('[CLI_MISSING] 回测需要长桥 CLI 的历史 K 线：装好 longbridge 并登录后再试。')
    const symbol = String(args.symbol || '').trim().toUpperCase()
    if (!symbol) throw new Error('symbol 不能为空。')
    const rule = String(args.rule || 'ma').toLowerCase()
    if (!ruleIds.includes(rule)) throw new Error(`[BAD_RULE] rule 只能是 ${ruleIds.join(' / ')}。`)
    const period = String(args.period || 'day').toLowerCase()
    const binary = settings.cliPath || undefined
    let candles = []
    try {
      if (args.start || args.end) {
        candles = cliKlineHistory(
          symbol,
          { start: args.start, end: args.end, period, adjust: 'forward' },
          { timeoutMs: 60000, binary },
        )
      } else {
        const count = Math.min(1000, Math.max(60, Math.round(Number(args.count) || 250)))
        candles = cliKlines(symbol, { period, count, adjust: 'forward' }, { timeoutMs: 60000, binary })
      }
    } catch (error) {
      throw new Error(explainError(error))
    }
    if (!candles.length) throw new Error(`[NO_CANDLES] ${symbol} 没取到 K 线（代码或周期不对？）。`)
    const params = {
      rule,
      fast: Math.round(Number(args.fast) || 10),
      slow: Math.round(Number(args.slow) || 30),
      rsiPeriod: 14,
      rsiBuy: Number(args.rsiBuy) || 30,
      rsiSell: Number(args.rsiSell) || 70,
      lookback: Math.round(Number(args.lookback) || 20),
      exitLookback: 10,
      initialCash: 100000,
    }
    // fast >= slow silently turns every crossover into the same signal (or none),
    // and the caller reads that as "the rule does not work".
    if (rule === 'ma' && params.fast >= params.slow) {
      throw new Error(`[BAD_PARAMS] fast（${params.fast}）必须小于 slow（${params.slow}），否则均线交叉没有意义。`)
    }
    if (rule === 'rsi' && params.rsiBuy >= params.rsiSell) {
      throw new Error(`[BAD_PARAMS] rsiBuy（${params.rsiBuy}）必须小于 rsiSell（${params.rsiSell}）。`)
    }
    const result = runBacktest(candles, params)
    if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
    const file = settings.backtestFile || defaultBacktestFile()
    const kept = saveBacktest(file, {
      symbol,
      period,
      params,
      from: result.from,
      to: result.to,
      result,
      ranAt: new Date().toISOString(),
    })
    const lines = [
      `${symbol} ${period} 回测：${rule}（${result.bars} 根 K 线，${ts(result.from)} ~ ${ts(result.to)}）`,
      table([
        ['指标', '数值'],
        ['最终权益', money(result.finalEquity)],
        ['总收益', pct(result.totalReturn)],
        ['买入持有', pct(result.buyHoldReturn)],
        ['最大回撤', pct(result.maxDrawdown)],
        ['交易', `${result.trades.length} 笔已平仓`],
        ['胜率', result.winRate === null ? '—' : pct(result.winRate)],
        ['已实现', money(result.realized)],
        ['佣金', money(result.commissionPaid)],
        ['费用合计', money(result.feesPaid ?? result.commissionPaid)],
      ]),
    ]
    const recent = (result.trades || []).slice(-5)
    if (recent.length) {
      const rows = [['买入', '卖出', '价格', '盈亏']]
      for (const trade of recent) {
        rows.push([
          ts(trade.entryTime),
          ts(trade.exitTime),
          `${price(trade.entryPrice)} → ${price(trade.exitPrice)}`,
          signed(trade.pnl),
        ])
      }
      lines.push('', '最近几笔：', table(rows))
    }
    lines.push('', `记录已存：${file}${kept === null ? '（写入失败）' : `（共 ${kept} 条）`}。回测不含滑点与停牌，别当成实盘预期。`)
    return lines.join(NL)
  }
}

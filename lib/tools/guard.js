/**
 * lb_guard: stop-loss / take-profit / max-hold inspection.
 *
 * scan only reports; apply closes the triggered paper positions at market. It
 * never queues a stop across a closed session — a stop that silently waits for
 * the next open is not a stop, so the caller is told it did not happen.
 * Broker-paper and live refuse to auto-close; that is the broker's job.
 */
export const GUARD_DESCRIPTION =
  '止损/止盈/持有到期巡检。action=scan 只报告触发项；action=apply 按市价在模拟盘平掉触发仓位（写审计，不走票据流程）。' +
  '实盘不会自动平仓：那是券商条件单的活，本工具只报警。'

export const GUARD_PARAMETERS = {
  action: { type: 'string', description: 'scan（默认，只报告）或 apply（模拟盘按市价平仓）。' },
  crew: {
    type: 'string',
    description: '团队凭证（lb_crew open 生成）。有团队开着时 apply 必须带，且只平这条管线自己的仓。',
  },
  stopLossPct: { type: 'number', description: '止损线，负数，例如 -0.08 表示跌 8% 止损；不填用配置值。' },
  takeProfitPct: { type: 'number', description: '止盈线，正数，例如 0.2 表示涨 20% 止盈；不填用配置值。' },
  maxHoldDays: { type: 'number', description: '持有天数上限，0 表示不按时间平仓；不填用配置值。' },
}

export function createGuardTool({
  settings,
  NL,
  effectiveMode,
  modeOf,
  optionalQuotes,
  guardThresholds,
  maxHoldDaysOf,
  crews,
  isManaged = () => false,
  crewScope,
  guardScanDetailed,
  paper,
  guardSkippedLines,
  guardEmptyMessage,
  describeGuardRow,
  audit,
  auditFile,
  sessionFor,
  sessionNow,
  currencyOfSymbol,
  placePaper,
  qty,
  GUARD_REASONS,
}) {
  return async function executeGuard(args = {}) {
    if (effectiveMode() === 'broker-paper') {
      throw new Error(
        '[MODE_BROKER_PAPER] 长桥模拟盘的持仓在券商账户里，插件本地 guard 扫描不到；' +
          '请在长桥客户端设置条件单/止损，或切回插件模拟盘使用 guard。',
      )
    }
    const action = String(args.action || 'scan').toLowerCase()
    if (action !== 'scan' && action !== 'apply') throw new Error('action 只能是 scan 或 apply。')
    const quotes = (await optionalQuotes()) || {}
    const token = String(args.crew || '').trim()
    // A crew may only apply exits inside its own pipeline. With no team open the
    // human path keeps working exactly as before.
    const openCrews = (crews.items || []).filter((crew) => crew && crew.enabled !== false)
    let scopedPipeline = null
    if (token) {
      const scoped = crewScope(crews, { token })
      if (!scoped.ok) throw new Error(`[${scoped.code}] ${scoped.message}`)
      scopedPipeline = scoped.pipeline
    } else if (openCrews.length) {
      throw new Error(
        `[CREW_REQUIRED] 有 ${openCrews.length} 条管线的团队开着：批量平仓必须带 crew 凭证，而且只会平这条管线自己的仓。`,
      )
    }
    // A managed exit uses operator-configured thresholds. Caller overrides can
    // still be used for a read-only scan.
    const thresholds = action === 'apply' && scopedPipeline && isManaged(scopedPipeline) ? {} : args
    const { stopLossPct, takeProfitPct } = guardThresholds(thresholds, settings)
    const maxHoldDays = maxHoldDaysOf(thresholds, settings)
    const scan = guardScanDetailed(paper.state, {
      priceMap: quotes,
      stopLossPct,
      takeProfitPct,
      maxHoldDays,
    })
    const rows = scopedPipeline ? scan.rows.filter(row => row.pipelineId === scopedPipeline) : scan.rows
    if (action === 'apply' && !scopedPipeline && rows.some(row => isManaged(row.pipelineId))) {
      throw new Error('[CREW_REQUIRED] 受管仓位的保护退出需要本管线的 crew，或由操作员在面板平仓。')
    }
    const skipped = scopedPipeline ? scan.skipped.filter((row) => row.pipelineId === scopedPipeline) : scan.skipped
    const skippedLines = guardSkippedLines(skipped)
    if (!rows.length) {
      return [guardEmptyMessage({ stopLossPct, takeProfitPct, maxHoldDays }), ...skippedLines].join(NL)
    }
    const lines = [action === 'apply' ? '巡检结果（按市价平仓）：' : `巡检结果（${rows.length} 个仓位触发）：`]
    for (const row of rows) lines.push(`- ${describeGuardRow(row)}`)
    for (const line of skippedLines) lines.push(`- ${line}`)
    if (action === 'scan') {
      lines.push('', '要按市价平掉这些仓位：lb_guard action=apply（仅模拟盘；实盘请走票据流程或券商条件单）。')
      return lines.join(NL)
    }
    if (modeOf() === 'live') {
      throw new Error('[GUARD_LIVE] 实盘不会自动平仓：请用 lb_propose → lb_review → lb_execute_ticket 走完流程，或使用券商条件单。')
    }
    for (const row of rows) {
      const session = sessionFor(row.symbol, { holidays: settings.marketHolidays, now: sessionNow() })
      if (!session.open) {
        // Refuse rather than queue: a stop-loss that quietly waits for the next
        // open is not a stop-loss, and the caller must know it did not happen.
        lines.push(`未平仓：${row.symbol} ${session.reason}，止损单不能在场外成交。`)
        audit(auditFile, {
          event: 'guard.skipped',
          symbol: row.symbol,
          session: session.session,
          reason: session.reason,
        })
        continue
      }
      // A covered short is closed by buying it back, not by selling more.
      const closeSide = row.side === 'short' ? 'Buy' : 'Sell'
      const order = {
        symbol: row.symbol,
        side: closeSide,
        quantity: row.quantity,
        orderType: 'MO',
        price: null,
        currency: row.currency || currencyOfSymbol(row.symbol),
      }
      let result
      try {
        result = await placePaper(order, quotes[row.symbol], row.pool, {
          role: row.pool,
          pipeline: row.pipelineId,
          reason: `guard:${row.triggers.join(',')}`,
          // Closing a short is a cover: the ledger must not read it as a fresh sell.
          allowShort: false,
        })
      } catch (error) {
        result = { ok: false, code: 'PLACE_FAILED', message: String(error?.message || error) }
      }
      audit(auditFile, {
        event: 'guard.applied',
        symbol: row.symbol,
        pool: row.pool,
        triggers: row.triggers,
        ok: result.ok,
        orderId: result.order?.id ?? null,
      })
      lines.push(
        result.ok
          ? `已平仓：${row.symbol} ${qty(row.quantity)}（${row.triggers.map((t) => GUARD_REASONS[t] || t).join('、')}）` +
              (result.warning ? `\n⚠️ ${result.warning}` : '')
          : `平仓失败：${row.symbol} [${result.code}] ${result.message}`,
      )
    }
    return lines.join(NL)
  }
}

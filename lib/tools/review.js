// 门限审核 handler：静态规则校验、票据签名与持久化，都在这里组装。
// 审核本身仍是 lib/tickets.js 的 reviewTicket；本模块只把它需要的上下文
// （管线快照、池额度、券商持仓、session）取齐，并保持原有输出逐字不变。
export const REVIEW_DESCRIPTION =
  '门限审核：对提案做静态规则校验（字段合法性、限额、市场白名单、理由文本防注入），不看模型判断。' +
  '实盘卖出会读一次券商持仓来判断是否减仓；其余不联网。' +
  '通过则签名单据（5 分钟有效、单次使用），驳回则返回原因。它不执行任何交易。'

export const REVIEW_PARAMETERS = {
  ticketId: { type: 'string', required: true, description: 'lb_propose 返回的提案号，例如 T000001。' },
  crew: { type: 'string', description: '管线团队凭证；这条管线由团队持有时必须带，否则不能审别人的票。' },
}

export function createReviewTool({
  assertOperator,
  getTicket,
  pipelineById,
  pipelines,
  crewScope,
  crews,
  poolAllowance,
  effectiveMode,
  assertPoolAllowance,
  assertExposureRoom,
  currencyOfSymbol,
  paperCredentials,
  brokerPaperHeldQty,
  liveHeldQty,
  reviewTicket,
  settings,
  dailyCount,
  dailyNotionalToday,
  poolLabelFor,
  reducesRisk,
  limitsEnforced,
  sessionState,
  marketOf,
  sessionNow,
  audit,
  auditFile,
  persistState,
  formatConfidence,
  ticketSummary,
  ts,
  ticketStateToken,
  recentOrders,
}) {
  return async function review(args, exec) {
    const ticketId = String(args.ticketId || '').trim()
    if (!ticketId) throw new Error('ticketId 不能为空。')
    const known = getTicket(ticketId)
    // The pipeline may have been disabled, re-pointed or emptied between the
    // proposal and the review: re-read it instead of trusting the ticket.
    if (known?.pipeline) {
      const pipeline = pipelineById(pipelines, known.pipeline)
      if (!pipeline) throw new Error(`[PIPELINE_UNKNOWN] 提案 ${ticketId} 指向的管线 ${known.pipeline} 已经不在了。`)
      if (pipeline.enabled === false) throw new Error(`[PIPELINE_DISABLED] 管线 ${pipeline.id} 已停用，这张票不能审/执行。`)
      const symbol = String(known.fields?.symbol || '').toUpperCase()
      if (!pipeline.symbols?.includes(symbol)) {
        throw new Error(`[DIRECTION_BLOCKED] ${symbol} 已不在管线 ${pipeline.id} 的白名单里，这张票作废重提。`)
      }
      // Review is a trade-adjacent action: without this, any agent could
      // approve another pipeline's ticket and publish its live confirm code.
      const crewCheck = crewScope(crews, {
        token: String(args.crew || '').trim(),
        pipeline: pipeline.id,
        crewRequired: Boolean(pipeline.crewRequired),
      })
      if (!crewCheck.ok) throw new Error(`[${crewCheck.code}] ${crewCheck.message}`)
    }
    const shadowBook = Boolean(known && (known.book === 'paper' || known.book === 'broker-paper'))
    const allowance =
      known && !shadowBook
        ? poolAllowance(
            known.role,
            known.fields?.symbol,
            effectiveMode(),
            known.snapshot ? { [known.fields.symbol]: known.snapshot } : {},
            ticketId,
          )
        : null
    assertPoolAllowance(allowance)
    await assertExposureRoom({
      side: known?.fields?.side,
      symbol: known?.fields?.symbol,
      quantity: known?.fields?.quantity,
      price: known?.fields?.price ?? known?.snapshot?.lastDone ?? null,
    })
    const reviewSymbol = String(known?.fields?.symbol || '')
    const reviewCurrency = reviewSymbol ? currencyOfSymbol(reviewSymbol) : 'HKD'
    let reviewLiveHeld = null
    if (known && (effectiveMode() === 'live' || effectiveMode() === 'broker-paper') && String(known.fields?.side) === 'Sell') {
      if (known.book === 'broker-paper') {
        const pc = await paperCredentials()
        reviewLiveHeld = pc ? await brokerPaperHeldQty(reviewSymbol, pc) : null
      } else if (effectiveMode() === 'broker-paper') {
        reviewLiveHeld = await brokerPaperHeldQty(reviewSymbol)
      } else {
        reviewLiveHeld = await liveHeldQty(reviewSymbol)
      }
    }
    assertOperator?.(exec)
    const result = reviewTicket(ticketId, {
      config: settings,
      mode: effectiveMode(),
      dailyCount: dailyCount(reviewCurrency),
      dailyNotional: dailyNotionalToday(reviewCurrency),
      now: Date.now(),
      approvalTtlMs: settings.approvalTtlMs,
      poolAvailable: allowance ? allowance.available : null,
      poolLabel: allowance ? poolLabelFor(known.role, allowance.currency) : undefined,
      recentOrders,
      ignoreTicketId: ticketId,
      reduceRisk: reducesRisk(known?.fields, { mode: effectiveMode(), liveHeld: reviewLiveHeld }),
      unlimited: shadowBook ? true : !limitsEnforced(),
      session: reviewSymbol
        ? sessionState(marketOf(reviewSymbol), sessionNow(), { holidays: settings.marketHolidays })
        : null,
      holidays: settings.marketHolidays,
    })
    audit(auditFile, {
      event: 'ticket.reviewed',
      ticketId,
      pipeline: known?.pipeline ?? null,
      symbol: known?.fields?.symbol ?? null,
      notional: known?.fields?.notional ?? null,
      approved: result.ok,
      code: result.code ?? null,
    })
    if (!result.ok) {
      const code = result.code === 'NOT_PROPOSED' && known?.status === 'used' ? 'ALREADY_USED' : result.code
      throw new Error(`[${code}] 驳回：${result.message}`)
    }
    // An approved ticket must survive a restart, otherwise a crash voids it.
    if (persistState() === false) {
      throw new Error(
        '[PERSIST_FAILED] 票据已审核通过，但 state.json 写盘失败：重启后这张票会消失（不会变成可执行订单）。请先修好 stateFile 的写权限，再重新审核。',
      )
    }
    const conf = formatConfidence(result.ticket.evidence)
    return [
      `审核通过：${ticketSummary(result.ticket)}`,
      known.pipeline
        ? `管线：${pipelineById(pipelines, known.pipeline)?.name || known.pipeline}（${known.pipeline}）`
        : null,
      `有效期至 ${ts(result.ticket.expiresAt)}，只能执行一次。状态：${result.ticket.status} ｜ 可行下一步：${ticketStateToken(result.ticket).allowedNextActions.join('、')}`,
      ...(conf ? [conf] : []),
      known.book === 'broker-paper'
        ? '账本：影子单（实盘模式下的低置信度提案，执行提交到长桥模拟账户，不需要 confirm，不占实盘额度）'
        : known.book === 'paper'
          ? '账本：影子单（实盘模式下的低置信度提案，执行只进本地模拟账本，不需要 confirm）'
          : null,
      '下一步：lb_execute_ticket ticketId=' +
        ticketId +
        (known.book === 'broker-paper'
          ? '，长桥模拟盘影子单不需要确认码；执行会提交到长桥 paper 账户。'
          : known.book === 'paper'
            ? '。'
            : effectiveMode() === 'live'
              ? '，confirm 用面板上这张票显示的确认码（由人读给你，不是你自己编的短语）。'
              : effectiveMode() === 'broker-paper'
                ? '，长桥模拟盘不需要确认码；执行会提交到长桥 paper 账户。'
                : '。'),
    ]
      .filter((line) => line !== null)
      .join('\n')
  }
}

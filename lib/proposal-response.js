/**
 * The multi-line confirmation returned by `lb_propose`.
 *
 * It is deliberately a pure text builder: every value that decides a line is
 * passed in, so the response can be snapshot-tested without a plugin context.
 */

export function proposalResponse(deps = {}) {
  const {
    ticket,
    ticketSummary,
    snapshot,
    price,
    ts,
    FEED_SOURCE,
    CLI_SOURCE,
    poolLabelFor,
    role,
    allowance,
    money,
    pipelineLabel,
    pipeline,
    describeDirection,
    capsText,
    pipeCheck,
    crewCheck,
    confidenceLines,
    info,
    fields,
    sizingLines,
    plan,
    sizing,
    sizingEquity,
    currency,
    shadowNote,
    book,
    effectiveMode,
    directive,
    args,
    ticketStateToken,
  } = deps

  return [
    `提案 ${ticket.id} 已创建：${ticketSummary(ticket)}`,
    snapshot
      ? `快照：最新 ${price(snapshot.lastDone)}，昨收 ${price(snapshot.prevClose)}` +
          `，取于 ${ts(snapshot.at)}` +
          (snapshot.source === FEED_SOURCE
            ? '（腾讯公开行情，非长桥）'
            : snapshot.source === CLI_SOURCE
              ? '（长桥 CLI）'
              : snapshot.source === 'openapi'
                ? '（长桥 OpenAPI）'
                : '')
      : '快照：无行情（仅限价单可继续）',
    `资金池：${poolLabelFor(role, allowance.currency)}可用 ${allowance.enforced ? money(allowance.available, allowance.currency) : '不设限（实盘仅建议）'}`,
    `管线：${pipelineLabel(pipeline)}｜方向 ${describeDirection(pipeline.direction)}｜单笔上限 ${capsText(pipeline.caps)}｜本单名义 ${money(pipeCheck.notional, pipeCheck.currency)}` +
      (pipeCheck.enforced === false ? '｜实盘：总额/持仓数/跨管线冲突未检查' : '｜模拟盘：全部上限硬检查') +
      (crewCheck.crew ? `｜团队 ${crewCheck.crew.id}` : ''),
    ...confidenceLines(info, fields.symbol),
    ...sizingLines(plan, sizing, sizingEquity, currency),
    shadowNote,
    book === 'broker-paper'
      ? '影子单执行：审核通过后，lb_execute_ticket 会把订单提交到长桥模拟账户，不需要 confirm，也不占实盘额度。'
      : book === 'paper'
        ? '影子单执行：审核通过后，lb_execute_ticket 只写入本地模拟账本，不需要 confirm。'
        : effectiveMode() === 'live'
          ? `实盘执行：审核通过后，用面板「最近票据」里这张票的确认码当 confirm 传给 lb_execute_ticket。` +
            '确认码只显示在面板上，由人读给你——它不是模型能自己拼出来的字符串。'
          : null,
    directive.note ? `本池指令：${directive.note}` : null,
    `依据：${String(args.thesis).slice(0, 200)}`,
    '',
    `状态：proposed ｜ 可行下一步：${ticketStateToken(ticket).allowedNextActions.join('、')}`,
    '下一步：lb_review ticketId=' + ticket.id + '（10 分钟内有效；审核通过后 5 分钟内执行）。',
  ]
    .filter((line) => line !== null)
    .join('\n')
}

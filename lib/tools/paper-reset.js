// Resetting the paper book touches four shared things at once: the ledger, the
// daily counters, the dedupe window and every open ticket. The refusals are
// ordered (broker-paper, confirm, live, open crews) and the messages are part of
// the contract; keeping the handler injectable lets each branch be checked with
// fakes instead of a live account.

import { confirmPhraseMatches } from '../tool-args.js'

export const PAPER_RESET_DESCRIPTION =
  '清空模拟盘账本，把模拟资金恢复到初始值。只影响本地模拟数据，不碰真实账户。'

export const PAPER_RESET_PARAMETERS = {
  confirm: { type: 'string', required: true, description: '必须严格等于 RESET。' },
}

export function createPaperReset({
  modeOf,
  managed = () => false,
  crews,
  expireOpenTickets,
  paper,
  persisted,
  recentOrders,
  persistState,
  saveOrThrow,
  audit,
  auditFile,
  money,
  NL,
  now = Date.now,
}) {
  return async function execute(args) {
    if (modeOf() === 'broker-paper') {
      throw new Error('[MODE_BROKER_PAPER] 长桥模拟盘的账本在券商账户里，不能在插件内重置；请到长桥客户端处理。')
    }
    if (!confirmPhraseMatches(args, 'RESET')) {
      throw new Error('[CONFIRM_REQUIRED] 要清空模拟盘，必须把 confirm 设成 RESET。')
    }
    // Daily counters and confirmation phrases are shared with the live path:
    // resetting the paper book in live mode would hand back a fresh set of live
    // daily slots and re-arm confirm words. Refuse instead of pretending.
    if (modeOf() === 'live') {
      throw new Error(
        '[MODE_LIVE] 实盘模式下不能重置模拟盘：每日笔数/名义、管线日限和 confirm 短语与实盘共用，重置会一并放开它们。' +
          '要重置模拟账本，先切回模拟盘（面板或 lb_status 里切）。',
      )
    }
    if (managed()) {
      throw new Error('[TEAM_PAPER_INTEGRITY] 受管模拟账本保留历史，不能在此重置。')
    }
    // Resetting wipes every pipeline's simulated book at once. With a team open
    // that is someone else's ledger: it has to be a human decision, made after
    // closing the teams in the panel.
    const openCrews = (crews.items || []).filter((crew) => crew && crew.enabled !== false)
    if (openCrews.length) {
      throw new Error(
        `[CREW_SCOPE] 还有 ${openCrews.length} 条管线的团队开着（${openCrews.map((crew) => crew.pipeline).slice(0, 3).join('、')}` +
          `${openCrews.length > 3 ? ' 等' : ''}）：清空全账户模拟账本会一并抹掉它们的账，只能由人先在面板关闭团队再重置。`,
      )
    }
    const expired = expireOpenTickets(now(), { reason: 'paper reset' })
    paper.reset()
    // Counters live in state.json now (per currency, per pipeline); leaving them
    // behind made a "fresh" simulated account still refuse orders for the rest
    // of the day.
    persisted.daily = { byCurrency: {} }
    persisted.pipelineDaily = { byPipeline: {} }
    recentOrders.length = 0
    saveOrThrow('状态', persistState())
    audit(auditFile, { event: 'paper.reset', mode: 'paper', expiredTickets: expired, resetAt: new Date(now()).toISOString() })
    return [
      `模拟盘已重置：现金恢复为 ${Object.entries(paper.state.cash)
        .map(([c, v]) => `${c} ${money(v)}`)
        .join('，')}，持仓与订单已清空。`,
      expired ? `同时作废了 ${expired} 张未执行的票据（账本都清了，旧票不能再执行）。` : '',
    ]
      .filter(Boolean)
      .join(NL)
  }
}

// Corporate actions rewrite the local (shadow) book only. The handler therefore
// has three gates before it touches anything: the action kind, the mode, and the
// crew that owns an affected position.

export const CORPORATE_ACTION_DESCRIPTION =
  '登记公司行动，修正模拟盘账本：action=split（拆股/合股，ratio 2 表示 1 拆 2、0.5 表示 2 合 1）' +
  '或 action=dividend（现金派息，perShare 为每股税前金额）。只影响模拟账本，不碰券商。' +
  '不登记的话，拆股当天价格腰斩会被 lb_guard 当成 -50% 触发止损，然后按市价卖掉。'

export const CORPORATE_ACTION_PARAMETERS = {
  action: { type: 'string', required: true, description: 'split 或 dividend。' },
  symbol: { type: 'string', required: true, description: '标的代码，例如 700.HK。' },
  ratio: { type: 'number', description: 'split：拆股比例，2 表示 1 拆 2，0.5 表示 2 合 1。' },
  perShare: { type: 'number', description: 'dividend：每股税前派息金额。' },
  crew: {
    type: 'string',
    description: '如果该标的正被某条开着团队的管线持有，必须带那条管线的 crew 凭证——公司行动会改它的持仓与成本。',
  },
}

export function createCorporateAction({ modeOf, paper, pipelineCrew, audit, auditFile, NL }) {
  return async function execute(args) {
    const action = String(args.action || '').toLowerCase()
    const symbol = String(args.symbol || '').trim().toUpperCase()
    if (action !== 'split' && action !== 'dividend') throw new Error('action 只能是 split 或 dividend。')
    if (!symbol) throw new Error('symbol 必填，例如 700.HK。')
    if (modeOf() === 'live' || modeOf() === 'broker-paper') {
      throw new Error(
        '[MODE_LIVE] 实盘/长桥模拟盘模式下不要改插件本地模拟账本的持仓：影子账本只用于校准，' +
          '真实公司行动由券商账户自动处理。要修影子账本请先切回插件模拟盘。',
      )
    }
    // A split or dividend rewrites the positions of whoever holds this symbol.
    // If one of those holders is a crew-owned pipeline, only that crew (or a
    // human after closing the team) may do it.
    const token = String(args.crew || '').trim()
    const holders = [paper.state.positions?.[symbol], paper.state.shorts?.[symbol]]
      .filter(Boolean)
      .map((position) => position.pipeline)
      .filter(Boolean)
    for (const pipelineId of new Set(holders)) {
      const crew = pipelineCrew(pipelineId)
      if (!crew || crew.enabled === false) continue
      const holdsToken = token && String(crew.token || '').toUpperCase() === token.toUpperCase()
      if (!holdsToken) {
        throw new Error(
          `[CREW_SCOPE] ${symbol} 由管线 ${pipelineId} 的团队 ${crew.id} 持有；登记公司行动会改它的持仓与成本，` +
            '必须带这条管线的 crew 凭证，或由人先在面板关闭团队。',
        )
      }
    }
    const result =
      action === 'split'
        ? paper.applySplit(symbol, { ratio: Number(args.ratio) })
        : paper.applyDividend(symbol, { perShare: Number(args.perShare) })
    if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
    audit(auditFile, { event: 'paper.corporate_action', symbol, action, adjustment: result.adjustment })
    return [
      result.message,
      '持有成本/数量已同步调整，止损线按新价格计算；本次调整不计入已实现盈亏（派息除外）。',
    ].join(NL)
  }
}

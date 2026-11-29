// Reward/risk implied by an explicit target+stop, or by the guard thresholds.
import { price } from './format.js'

export function proposalTradePlan(args, order, snapshot, { takeProfitPct = 0.2, stopLossPct = -0.08 } = {}) {
  const entry = Number(order.price) > 0 ? Number(order.price) : Number(snapshot?.lastDone)
  const target = Number(args.targetPrice)
  const stop = Number(args.stopPrice)
  const hasTarget = Number.isFinite(target) && target > 0
  const hasStop = Number.isFinite(stop) && stop > 0
  const buy = order.side === 'Buy'
  let rewardPct = Number(takeProfitPct)
  let riskPct = Math.abs(Number(stopLossPct))
  let source = '护栏阈值'
  if (hasTarget || hasStop) {
    if (!hasTarget || !hasStop) {
      throw new Error('[BAD_TRADE_PLAN] targetPrice 和 stopPrice 要么都给，要么都不给；只给一个没法算盈亏比。')
    }
    if (!(entry > 0)) throw new Error('[BAD_TRADE_PLAN] 没有可用的入场价，没法用目标价/止损价计算盈亏比。')
    const reward = buy ? target - entry : entry - target
    const risk = buy ? entry - stop : stop - entry
    if (!(reward > 0) || !(risk > 0)) {
      throw new Error(
        `[BAD_TRADE_PLAN] ${buy ? '买入' : '卖出'}的目标价/止损价与方向不一致：` +
          `入场 ${price(entry)}、目标 ${price(target)}、止损 ${price(stop)}。`,
      )
    }
    rewardPct = reward / entry
    riskPct = risk / entry
    source = '提案目标/止损'
  }
  if (!(riskPct > 0)) riskPct = 0.08
  if (!(rewardPct > 0)) rewardPct = 0.2
  return { entry, rewardPct, riskPct, rewardRisk: rewardPct / riskPct, source }
}

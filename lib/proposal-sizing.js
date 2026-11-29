/**
 * Kelly sizing is a sanity check on size, not a second risk gate: the order has
 * already passed every hard cap. Equity is only known for the paper book; live
 * shows the fractions without inventing an account value.
 */

export function computeProposalSizing(deps = {}) {
  const { resolved, agg, args, order, snapshot, settings, allowance, currency, mode, num, proposalTradePlan, sizingCheck } = deps
  const effectiveConfidence = resolved.ok ? resolved.effective : Number(resolved.effective ?? args.confidence)
  const effectiveCap = resolved.cap ?? agg.cap
  const plan = proposalTradePlan(args, order, snapshot, settings)
  const sizingEquity = mode === 'paper' ? num(allowance.view?.equity?.[currency]) : null
  const sizing = sizingCheck({
    equity: sizingEquity,
    notional: order.notional,
    confidence: effectiveConfidence,
    rewardRisk: plan.rewardRisk,
    stopPct: plan.riskPct,
  })
  return { effectiveConfidence, effectiveCap, plan, sizing, sizingEquity }
}

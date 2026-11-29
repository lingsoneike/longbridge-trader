// Position-sizing math used as a cross-check, not as an oracle.
//
// The confidence score is a judgement, not a calibrated win probability. Kelly
// therefore answers a narrower question: "if this confidence and this payoff
// ratio were true, is the proposed size in the same order of magnitude as the
// edge?" A negative Kelly value is a useful warning; a positive one is not a
// promise of profit.

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

/**
 * Full Kelly fraction for a bet with win probability p and payoff ratio b
 * (average win / average loss): f* = (p*b - (1-p)) / b.
 */
export function kellyFraction(winProb, rewardRisk) {
  const p = Number(winProb)
  const b = Number(rewardRisk)
  if (!(p > 0 && p < 1) || !(b > 0) || !Number.isFinite(b)) return null
  const q = 1 - p
  const edge = p * b - q
  const raw = edge / b
  return {
    p,
    b,
    q,
    edge,
    raw,
    half: raw / 2,
    quarter: raw / 4,
    breakevenWinRate: 1 / (1 + b),
  }
}

/**
 * Sizing cross-check. `equity` may be null when the account value is unknown;
 * the fraction advice is still returned, the money amount is not.
 */
export function sizingCheck({
  equity = null,
  notional = 0,
  confidence,
  rewardRisk,
  stopPct = 0.08,
  fraction = 0.5,
  maxFraction = 0.25,
} = {}) {
  const k = kellyFraction(confidence, rewardRisk)
  if (!k) return { ok: false, code: 'BAD_SIZING_INPUT' }
  // `|| 0.25` swallowed an explicit 0 ("size nothing") and let NaN through, so a
  // missing input silently became a default position size.
  const maxRaw = Number(maxFraction)
  const usableFraction = Number.isFinite(maxRaw) ? clamp(maxRaw, 0, 1) : 0.25
  const fracRaw = Number(fraction)
  const frac = Number.isFinite(fracRaw) ? clamp(fracRaw, 0, 1) : 0.5
  const recommendedFraction = clamp(k.raw * frac, 0, usableFraction)
  const eq = Number(equity)
  const hasEquity = Number.isFinite(eq) && eq > 0
  const suggestedNotional = hasEquity ? eq * recommendedFraction : null
  const orderNotional = Number(notional)
  const ratio = hasEquity && suggestedNotional > 0 && Number.isFinite(orderNotional) ? orderNotional / suggestedNotional : null
  const risk = Number(stopPct)
  const maxLossAtStop = Number.isFinite(risk) && risk > 0 && Number.isFinite(orderNotional) ? orderNotional * risk : null

  let verdict = 'unknown-equity'
  if (k.edge <= 0) verdict = 'negative-edge'
  else if (ratio !== null && ratio > 1.5) verdict = 'oversized'
  else if (ratio !== null && ratio < 0.5) verdict = 'undersized'
  else if (ratio !== null) verdict = 'aligned'

  return {
    ok: true,
    ...k,
    recommendedFraction,
    suggestedNotional,
    orderNotional,
    ratio,
    maxLossAtStop,
    verdict,
    caveat: '把生效置信度当作胜率是近似，不是校准概率；本结果只用于发现数量级偏差，不构成收益承诺。',
  }
}

/** Risk-based share count: risk a fixed % of equity between entry and stop. */
export function riskBudgetShares({ equity, riskPct = 0.01, entry, stopPct = 0.08, lot = 1 } = {}) {
  const eq = Number(equity)
  const price = Number(entry)
  const risk = Number(riskPct)
  const stop = Number(stopPct)
  const unit = Math.max(1, Math.floor(Number(lot) || 1))
  if (!(eq > 0) || !(price > 0) || !(risk > 0) || !(stop > 0)) return null
  const budget = eq * risk
  const perShare = price * stop
  const shares = Math.floor(budget / perShare / unit) * unit
  return { budget, perShare, shares: Math.max(0, shares), actualRisk: Math.max(0, shares) * perShare }
}

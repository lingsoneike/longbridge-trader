// Structured pre-trade decision (T5.9).
//
// The proposal path used to throw on the first failing gate, so an operator saw
// one reason, fixed it, and only then discovered the second. This module folds
// the independent checks into one decision: every reason at once, plus the
// checks that passed so an approval is explainable too.
/**
 * @param {Array<{name:string, ok:boolean, code?:string|null, reason?:string|null}>} checks
 * @param {{warnings?:string[]}} [options]
 * @returns {{allow:boolean, code:string|null, reasons:string[], warnings:string[], checks:Array<object>}}
 */
export function preTradeCheck(checks, { warnings = [] } = {}) {
  const normalized = (Array.isArray(checks) ? checks : [])
    .filter((check) => check && typeof check === 'object')
    .map((check) => ({
      name: String(check.name || 'check'),
      ok: check.ok === true,
      code: check.ok === true ? null : String(check.code || 'PRETRADE_REJECTED'),
      reason: check.ok === true ? null : String(check.reason || '未通过'),
    }))
  const failing = normalized.filter((check) => !check.ok)
  return {
    allow: failing.length === 0,
    code: failing[0]?.code ?? null,
    reasons: failing.map((check) => `[${check.code}] ${check.reason}`),
    warnings: (Array.isArray(warnings) ? warnings : []).filter(Boolean).map(String),
    checks: normalized,
  }
}

/**
 * The message the model sees. The first failing gate stays the headline (so
 * existing callers and error-code matchers keep working); the rest are listed
 * underneath instead of being hidden until the next attempt.
 */
export function preTradeMessage(decision) {
  const reasons = decision?.reasons || []
  if (!reasons.length) return ''
  const [headline, ...rest] = reasons
  return rest.length ? `${headline}\n其它同时不满足：\n${rest.map((line) => `- ${line}`).join('\n')}` : headline
}

/** One-line summary for audits and panel rows. */
export function describePreTrade(decision) {
  const failed = (decision?.checks || []).filter((check) => !check.ok)
  if (!failed.length) return `全部 ${decision?.checks?.length || 0} 项通过`
  return failed.map((check) => check.code).join('、')
}

// Argument parsing shared by the tool handlers. Kept here so the clamps and
// phrase checks are unit-tested once instead of re-derived per handler.

/**
 * Clamp a caller-supplied list limit.
 *
 * `lb_orders` historically treated an explicit 0 as "use the default" while
 * `lb_evidence` treated it as 1, so `zeroAsFallback` keeps both contracts
 * rather than silently changing one handler's output.
 */
export function clampLimit(value, { fallback = 20, min = 1, max = 100, zeroAsFallback = true } = {}) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  if (n === 0 && zeroAsFallback) return fallback
  return Math.min(Math.max(Math.trunc(n), min), max)
}

/** The confirm field is optional and often padded; compare it deliberately. */
export function confirmPhraseMatches(args, phrase, { trim = true, ci = false } = {}) {
  let value = String(args?.confirm ?? '')
  if (trim) value = value.trim()
  const want = String(phrase)
  return ci ? value.toUpperCase() === want.toUpperCase() : value === want
}

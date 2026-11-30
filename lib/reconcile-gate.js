/**
 * The reconcile gate is one object shared by the panel, lb_status and the
 * execution checks. Callers must read it through a getter: a snapshot captured
 * when the tools were built goes stale the moment the next reconcile runs, and
 * then the human and the trader are looking at different answers.
 */

export function initialReconcileGate(bootId = null) {
  return {
    checked: false,
    unknown: 0,
    at: null,
    revision: 0,
    bootId,
    lastAttemptAt: null,
    lastError: null,
    source: null,
    reason: null,
  }
}

/**
 * A successful run bumps `revision` and clears the error; a failed attempt only
 * records the error and keeps the last good result, so "checked" still means
 * "the last completed reconcile", never "a request was attempted".
 */
export function advanceReconcileGate(previous, patch = {}) {
  const base = previous || initialReconcileGate()
  const now = Number(patch.attemptedAt) || Date.now()
  const failed = Boolean(patch.error)
  return {
    ...base,
    ...patch,
    checked: failed ? base.checked : patch.checked ?? true,
    at: failed ? base.at : patch.at ?? base.at,
    unknown: failed ? base.unknown : Number(patch.unknown ?? base.unknown) || 0,
    revision: failed ? base.revision : base.revision + 1,
    lastAttemptAt: now,
    lastError: failed ? String(patch.error) : null,
    source: patch.source || base.source,
    reason: patch.reason || base.reason,
  }
}

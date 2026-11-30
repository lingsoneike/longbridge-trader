/**
 * Trade-calibration slices for confidence.
 *
 * A pipeline is calibrated on its own closed trades; pooling every pipeline let
 * one hot line lift the confidence of a line that had never traded. These two
 * helpers are the pure part of that rule, testable without a paper ledger.
 */

/**
 * The performance object a single pipeline should be calibrated on.
 *
 * `perf` is what `performanceOf(paper.state, …)` returns. When a pipeline id is
 * given and that pipeline has a row, only its own wins/losses feed the model;
 * otherwise the whole-account performance is used unchanged.
 */
export function scopedTradePerf(perf, pipelineId, role) {
  const scoped = pipelineId ? perf?.byPipeline?.[pipelineId] : null
  // A pipeline with no closed trades has no record; borrowing the account's
  // record would let a brand-new line inherit another line's confidence.
  if (!scoped && pipelineId) return { byRole: {}, byTier: {} }
  if (!scoped) return perf
  return {
    byRole: {
      [role || 'short']: {
        wins: scoped.wins || 0,
        losses: scoped.losses || 0,
        winRate: scoped.winRate,
        realized: scoped.realized || 0,
      },
    },
    byTier: {},
  }
}

/** Confidence delta earned by a role's closed-trade record (0 when absent). */
export function tradeDeltaOf(trades, role) {
  return Number(trades?.roles?.[role]?.delta) || 0
}

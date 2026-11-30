/** Confidence resolution with every collaborator injected: evidence scoring,
 *  forecast calibration, paper-trade calibration, settings and the snapshot
 *  formatter. The composition root keeps the state; this factory keeps the
 *  arithmetic and the scoping rules testable in isolation. */
export function createConfidenceFor({
  currentModel,
  evidencePool,
  aggregate,
  forecastStats,
  forecastsState = () => null,
  performanceOf,
  paperState = () => null,
  calibrationFromTrades,
  scopedTradePerf,
  tradeDeltaOf,
  resolveConfidence,
  settings = {},
  evidenceSnapshotOf,
}) {
  return function confidenceFor(role, symbol, claimed, evidenceIds, pipelineId = null) {
    const model = currentModel()
    const pool = evidencePool(evidenceIds)
    // Scoped: market-level evidence plus this pipeline's own. A ticket cannot
    // borrow another team's research to lift its cap, and a null symbol here
    // would let a ticket cite another name's filings and keep its cap.
    const agg = aggregate(pool.items, {
      symbol,
      model,
      scope: pipelineId,
      verificationDisabled: settings.verifyEvidence === false,
    })
    const stats = forecastStats(forecastsState(), {
      role: role === 'allocator' ? null : role,
      pipelineId,
    })
    // Realised paper trades calibrate confidence the same way forecasts do,
    // once there are at least five closed trades for that role. A pipeline is
    // calibrated on its own closed trades; pooling every pipeline let one hot
    // line lift the confidence of a line that has never traded.
    const perfNow = performanceOf(paperState(), { days: 90 })
    const trades = calibrationFromTrades(scopedTradePerf(perfNow, pipelineId, role))
    const tradeDelta = tradeDeltaOf(trades, role)
    const resolved = resolveConfidence(claimed, {
      cap: agg.cap,
      min: settings.minConfidence,
      delta: stats.delta + tradeDelta,
    })
    return {
      agg,
      stats,
      trades,
      tradeDelta,
      resolved,
      claimed: Number(claimed),
      explicit: pool.explicit,
      unknownEvidence: pool.unknown || [],
      scope: pipelineId ? String(pipelineId).toUpperCase() : null,
      model,
      snapshot: evidenceSnapshotOf(agg),
      // Frozen scoring context: a later replay must use the same scope and cap
      // rule this number was computed under, not today's evidence pool.
      profile: {
        scope: pipelineId ? String(pipelineId).toUpperCase() : 'account',
        cap: agg.cap,
        model: model?.label || model?.name || null,
        evidence: Array.isArray(pool.explicit) ? pool.explicit.slice(0, 20) : [],
        unknown: Array.isArray(pool.unknown) ? pool.unknown.length : 0,
        rule: 'scoped-evidence-cap',
      },
    }
  }
}

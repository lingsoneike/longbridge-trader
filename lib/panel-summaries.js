// Small snapshot projections shared by the panel header/cards. They keep the
// response shape in one place so a new field cannot appear on the wire without a
// test that pins it.

export function settingsView(settings) {
  return {
    maxPriceDriftPct: settings.maxPriceDriftPct,
    minConfidence: settings.minConfidence,
    targetConfidence: settings.targetConfidence,
    slippageBps: settings.slippageBps,
    maxQuoteAgeMs: settings.maxQuoteAgeMs,
  }
}

export function evidenceSummary(evidenceState) {
  return { count: evidenceState.items.length }
}

export function forecastSummary(forecast) {
  return {
    settled: forecast.settled,
    hitRate: forecast.hitRate,
    brier: forecast.brier,
    open: forecast.open,
  }
}

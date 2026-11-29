// Funding-pool card for the panel snapshot. Weights and money bounds are read
// straight from the pool state; this module only projects the recent decisions and
// counts today's weight changes so the card can show a limit without recomputing it.

export function poolsPanelView({ view, pools, bounds, localDay, now = Date.now() }) {
  const decisions = (pools && pools.decisions) || []
  const today = localDay(now)
  return {
    weights: pools.weights,
    enforced: view.enforced,
    rows: view.rows,
    // The weight is a share of the whole portfolio, so the budget line the panel
    // shows first is the converted one; `rows` stays for the per-currency detail.
    base: view.base || [],
    baseTotal: view.fxTotal ? view.fxTotal.total : null,
    bounds,
    changesToday: decisions.filter(
      (decision) => decision.weightsChanged && localDay(new Date(decision.at).getTime()) === today,
    ).length,
    directives: pools.directives,
    decisions: decisions.slice(-3).reverse().map((decision) => ({
      at: decision.at,
      weightsChanged: Boolean(decision.weightsChanged),
      after: decision.after || null,
      rationale: decision.rationale || '',
    })),
  }
}

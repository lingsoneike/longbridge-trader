// Resetting "today's limits" is paper-only: the paper venue has its own daily
// and pipeline counters, and clearing the broker venue's would hand a live
// account a fresh quota. The reset and its rollback are one atomic decision, so
// they live together here rather than being re-derived at the call site.

export function resetPaperCounters({ persisted, recentOrders, persistState }) {
  const list = Array.isArray(recentOrders) ? recentOrders : []
  const before = {
    paperDaily: persisted.paperDaily,
    paperPipelineDaily: persisted.paperPipelineDaily,
    recentOrders: list.slice(),
  }

  persisted.paperDaily = { byCurrency: {} }
  persisted.paperPipelineDaily = { byPipeline: {} }
  list.length = 0

  if (!persistState()) {
    persisted.paperDaily = before.paperDaily
    persisted.paperPipelineDaily = before.paperPipelineDaily
    list.length = 0
    for (const row of before.recentOrders) list.push(row)
    return { ok: false }
  }

  return {
    ok: true,
    previous: {
      paperDaily: before.paperDaily,
      paperPipelineDaily: before.paperPipelineDaily,
      recentOrders: before.recentOrders,
    },
  }
}

// lb_outlook: the audit view a strategist reads before moving pool weights.
// Formatting, forecast stats and evidence aggregation are injected so the
// report can be rendered in tests without a ledger, a clock or the network.
import { POOL_LABEL } from './pools.js'

/**
 * @param {object} deps
 * @param {(value:number)=>string} deps.money
 * @param {(rows:Array<Array<string>>)=>string} deps.table
 * @param {(state:object, opts:{role:string, now:number})=>object} deps.forecastStats
 * @param {(forecasts:object, evidence:object)=>{note:string, overconfident:number}} deps.confidenceAudit
 * @param {(items:Array, opts:{symbol:string, now:number})=>{strength:number, independent:number, cap:number}} deps.aggregate
 */
export function createOutlookReport({ money, table, forecastStats, confidenceAudit, aggregate }) {
  /**
   * @param {object} perf result of performanceOf()
   * @param {{forecastsState:object, evidenceState:object, pools:object, settings:object, days:number, now:number}} ctx
   */
  return function outlookReport({ perf, forecastsState, evidenceState, pools, settings, days, now }) {
    const lines = [`业绩（最近 ${days} 天，模拟盘）：`]
    const perfRows = [['池', '成交', '胜/负', '胜率', '已实现', '费用合计', '持仓数', '浮盈亏']]
    for (const poolId of ['short', 'long', 'unassigned']) {
      const p = perf.pools[poolId]
      if (!p) continue
      perfRows.push([
        POOL_LABEL[poolId],
        String(p.fills),
        `${p.wins}/${p.losses}`,
        p.winRate === null ? '—' : `${(p.winRate * 100).toFixed(0)}%`,
        money(p.realized),
        money(p.commission),
        String(p.openPositions),
        money(p.unrealized),
      ])
    }
    lines.push(table(perfRows))
    lines.push(
      `合计：成交 ${perf.totals.fills} 笔，已实现 ${money(perf.totals.realized)}，费用合计 ${money(perf.totals.commission)}（含佣金/税/费），浮盈亏 ${money(perf.totals.unrealized)}（各币种分开记，不做汇率折算）`,
    )

    lines.push('', '预判校准：')
    const statRows = [['角色', '已结算', '命中率', 'Brier', '未结算', '过期未结', '系数']]
    for (const role of ['short', 'long', 'allocator']) {
      const s = forecastStats(forecastsState, { role, now })
      statRows.push([
        POOL_LABEL[role] || role,
        String(s.settled),
        s.hitRate === null ? '—' : `${(s.hitRate * 100).toFixed(0)}%`,
        s.brier === null ? '—' : String(s.brier),
        String(s.open),
        String(s.overdue.length),
        `${s.delta >= 0 ? '+' : ''}${(s.delta * 100).toFixed(0)}pp`,
      ])
    }
    lines.push(table(statRows))
    const audit = confidenceAudit(forecastsState, evidenceState)
    lines.push(audit.note)
    if (audit.overconfident > 0) {
      lines.push(`警告：有 ${audit.overconfident} 条「置信度 ≥80% 但判错」，说明申报值偏高，建议把这类角色的上限压到 80% 以下。`)
    }

    lines.push('', `证据库：${evidenceState.items.length} 条登记证据。`)
    for (const poolId of ['short', 'long']) {
      const directive = pools.directives?.[poolId] || {}
      const focus = Array.isArray(directive.focus) ? directive.focus : []
      if (!focus.length) continue
      for (const symbol of focus) {
        const agg = aggregate(evidenceState.items, { symbol, now })
        lines.push(
          `  ${POOL_LABEL[poolId]} ${symbol}：证据强度 ${(agg.strength * 100).toFixed(0)}%，` +
            `独立来源 ${agg.independent} 个，最多支撑 ${(agg.cap * 100).toFixed(0)}%`,
        )
      }
    }
    lines.push(
      '',
      `下限 ${(settings.minConfidence * 100).toFixed(0)}%，目标 ${(settings.targetConfidence * 100).toFixed(0)}%；` +
        '申报值高于证据上限会被 lb_propose 下调，低于下限会被直接拒绝。',
    )
    return lines.join('\n')
  }
}

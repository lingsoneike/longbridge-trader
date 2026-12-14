// lb_outlook: the audit view a strategist reads before moving pool weights.
// Scoring uses only the supplied ledger and clock, never today's market feed.
import { POOL_LABEL } from './pools.js'
import { forecastReview } from './forecast-review.js'

const rate = value => value === null ? '—' : `${(100 * value).toFixed(1)}%`
const error = value => value === null ? '—' : value.toFixed(4)
const misses = value => value.high ? `${value.misses}/${value.high}` : '—'

function calibrationLines(state, days, now, table) {
  const { roles, invalid, prior } = forecastReview(state, { days, now })
  const n = roles.reduce((sum, row) => sum + row.n, 0)
  const lines = [`预判校准：最近 ${days} 天按结算时间计分 ${n} 条（按角色，历史预判不区分账户模式，非当前团队业绩）。`]
  if (n) {
    lines.push(table([
      ['角色','判对/计分','命中率','平均把握 申报→采用','Brier 申报→采用','≥80% 判错/条数 申报→采用'],
      ...roles.filter(row => row.n).map(({ role, hits, n, hitRate, claimed, effective }) => [
        POOL_LABEL[role] || role, `${hits}/${n}`, rate(hitRate), `${rate(claimed.mean)}→${rate(effective.mean)}`,
        `${error(claimed.brier)}→${error(effective.brier)}`, `${misses(claimed)}→${misses(effective)}`,
      ]),
    ]), '申报是最初的把握，采用是受当时证据限制后的值。Brier 是概率误差，越小越好；两列使用相同胜负样本。— 表示没有对应预判。')
    if (roles.some(row => row.claimed.misses)) lines.push('有高把握判断出错，请复核当时依据；不能据此自动调整权重或权限。')
  } else lines.push('没有可计分的胜负，无法判断把握是否可靠。')
  const omitted = roles.filter(row => row.flat || row.weak || row.late || row.open)
  if (omitted.length) lines.push(table([
    ['不计分','期内持平','来源不足','延迟结算','当前未结','其中已到期'],
    ...omitted.map(row => [POOL_LABEL[row.role] || row.role, ...[row.flat,row.weak,row.late,row.open,row.overdue].map(String)]),
  ]))
  lines.push(`另有窗口前结算 ${prior} 条、异常记录 ${invalid} 条不计分。未结看全部；到期超过 24 小时才结算的先归为延迟。`,
    '少量记录不能说明长期能力。仅复核账本，不证明行情实时、样本独立或未来收益；不等于提案系数或训练结果。')
  return lines
}

/**
 * @param {object} deps
 * @param {(value:number)=>string} deps.money
 * @param {(rows:Array<Array<string>>)=>string} deps.table
 * @param {(items:Array, opts:{symbol:string, now:number})=>{strength:number, independent:number, cap:number}} deps.aggregate
 */
export function createOutlookReport({ money, table, aggregate }) {
  /**
   * @param {object} perf result of performanceOf()
   * @param {{forecastsState:object, evidenceState:object, pools:object, settings:object, days:number, now:number}} ctx
   */
  return function outlookReport({ perf, forecastsState, evidenceState, pools, settings, days, now }) {
    const lines = [`业绩（最近 ${days} 天，模拟盘）：`]
    lines.push('来源为插件本地账本，可能包含影子记录，不是券商账户业绩。')
    const currencies = Object.keys(perf.byCurrency || {}).sort()
    const mixed = perf.totals.mixedCurrency || currencies.length > 1
    if (mixed) lines.push('涉及多种币种，池内只列笔数与胜负；金额按币种分列，不折算、不相加。')
    else if (currencies.length) lines.push(`金额单位：${currencies[0]}`)
    const perfRows = [['池', '成交', '胜/负', '胜率', '已实现', '费用合计', '持仓数', '浮盈亏']]
    for (const poolId of ['short', 'long', 'unassigned']) {
      const p = perf.pools[poolId]
      if (!p) continue
      perfRows.push([
        POOL_LABEL[poolId],
        String(p.fills),
        `${p.wins}/${p.losses}`,
        p.winRate === null ? '—' : `${(p.winRate * 100).toFixed(0)}%`,
        mixed ? '—' : money(p.realized),
        mixed ? '—' : money(p.commission),
        String(p.openPositions),
        mixed ? '—' : money(p.unrealized),
      ])
    }
    lines.push(table(perfRows))
    for (const label of mixed ? currencies : ['合计']) {
      const row = mixed ? perf.byCurrency[label] : perf.totals
      lines.push(`${label}：成交 ${row.fills} 笔，已实现 ${money(row.realized)}，费用合计 ${money(row.commission)}（含佣金/税/费），浮盈亏 ${money(row.unrealized)}`)
    }
    lines.push('', ...calibrationLines(forecastsState, days, now, table))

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

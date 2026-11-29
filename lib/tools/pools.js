/**
 * lb_pools: the two capital pools, their budgets, the pipelines underneath,
 * the standing directives, and the last two rebalance decisions. Read-only —
 * this tool never moves money or weights.
 *
 * Everything that talks to a running plugin is injected, so the formatter can
 * be exercised without a plugin, ledger, or network:
 *   - effectiveMode/optionalQuotes/poolView/pendingCommitments: live state
 *   - pipelineRow/pipelinesOf/describeDirection/capsText: pipeline view
 *   - pools/loadedPools: weights, directives, decisions, file recovery note
 */
export const POOLS_DESCRIPTION =
  '查看长短线资金池：两池权重、按币种的预算/已用/可用、当前策略指令、最近的调整决策。' +
  '资金池是名义额度上限（现金仍然是同一个账户），短线提案只能动用短线池、长线只能用长线池。只读。' +
  '短线/长线 Agent 在提出任何交易前应先看这里，知道自己的额度多大、指令是什么。'

export function createPoolsTool({
  effectiveMode,
  optionalQuotes,
  poolView,
  pendingCommitments,
  pools,
  pipelines,
  pipelinesOf,
  pipelineRow,
  describeDirection,
  capsText,
  POOL_IDS,
  POOL_LABEL,
  MAX_STEP,
  MIN_WEIGHT,
  MAX_WEIGHT,
  money,
  ts,
  table,
  loadedPools,
}) {
  return async function executePools() {
    const mode = effectiveMode()
    const quotes = (await optionalQuotes()) || {}
    const view = poolView(mode, quotes)
    const pending = pendingCommitments()
    const lines = [
      `资金池（${mode === 'paper' ? '模拟盘，额度生效' : '实盘，仅作建议：无法可靠读取真实持仓，本插件不在此拦截'}）`,
      `短线 ${(pools.weights.short * 100).toFixed(0)}% ／ 长线 ${(pools.weights.long * 100).toFixed(0)}%` +
        `（单次最多调 ${MAX_STEP * 100} 个百分点，区间 ${MIN_WEIGHT * 100}%~${MAX_WEIGHT * 100}%，每天一次）`,
    ]

    if (!view.rows.length) {
      lines.push('', '账本为空，没有可分配的资金。先配置凭证或往模拟盘里放点资金。')
    } else {
      const rows = view.rows.map((row) => [
        POOL_LABEL[row.pool],
        row.currency,
        money(row.equity, row.currency),
        `${(row.weight * 100).toFixed(0)}%`,
        money(row.budget, row.currency),
        money(row.used, row.currency),
        money(row.available, row.currency),
        `${(row.utilization * 100).toFixed(0)}%`,
      ])
      lines.push('', table([['池', '币种', '权益', '权重', '预算', '已用', '可用', '占用率'], ...rows]))
      const resting = view.rows.filter((row) => row.resting > 0)
      if (resting.length) {
        lines.push('', `其中挂单占用：${resting.map((r) => `${POOL_LABEL[r.pool]} ${money(r.resting, r.currency)}`).join('，')}`)
      }
      const unassigned = view.usage.unassigned.symbols.length
      if (unassigned) {
        lines.push(`另有 ${unassigned} 个未归属持仓（资金池功能上线前建的），不计入任何一池的已用。`)
      }
      for (const row of view.rows) {
        const held = pending[row.pool]?.[row.currency] || 0
        if (held > 0) {
          lines.push(`已过审待执行：${POOL_LABEL[row.pool]} 占 ${money(held, row.currency)}（已从可用里扣掉）`)
        }
      }
    }

    const pipeItems = pipelinesOf(pipelines)
    if (pipeItems.length) {
      lines.push('', '管线（池下面的子额度，lb_propose 必须指定）：')
      const pipeRows = [['编号', '名称', '池', '方向', '币种', '白名单', '持仓市值', '挂单', '今日', '状态']]
      for (const pipeline of pipeItems) {
        const { exposure, daily } = pipelineRow(pipeline)
        pipeRows.push([
          pipeline.id,
          pipeline.name,
          POOL_LABEL[pipeline.pool] || pipeline.pool,
          describeDirection(pipeline.direction),
          pipeline.currency,
          `${pipeline.symbols?.length || 0} 个`,
          money(exposure.marketValue, pipeline.currency),
          money(exposure.restingNotional, pipeline.currency),
          `${daily.count}/${pipeline.caps?.maxDailyOrders ?? '?'}`,
          pipeline.enabled === false ? '已停用' : '启用',
        ])
      }
      lines.push(table(pipeRows))
      for (const pipeline of pipeItems) {
        lines.push(`  ${pipeline.id} 单笔/总额/每日/每日名义/持仓 ${capsText(pipeline.caps)}`)
      }
    } else {
      lines.push('', '还没有管线：用 lb_pipeline action=create 建一条（白名单为空会拒一切下单）。')
    }

    for (const id of POOL_IDS) {
      const directive = pools.directives[id]
      const bits = []
      if (directive.note) bits.push(directive.note)
      if (directive.focus?.length) bits.push(`关注 ${directive.focus.join('、')}`)
      if (directive.maxNewPositions !== null && directive.maxNewPositions !== undefined) {
        bits.push(`最多 ${directive.maxNewPositions} 个新仓`)
      }
      lines.push('', `${POOL_LABEL[id]}指令${directive.at ? `（${ts(directive.at)}）` : ''}：${bits.length ? bits.join('；') : '未设置'}`)
    }

    const recent = (pools.decisions || []).slice(-2).reverse()
    if (recent.length) {
      lines.push('', '最近调整：')
      for (const d of recent) {
        lines.push(`- ${ts(d.at)} ${(d.after.short * 100).toFixed(0)}/${(d.after.long * 100).toFixed(0)}｜${String(d.rationale || '').slice(0, 120)}`)
      }
    }
    lines.push('', `决策文件：${loadedPools.file}`)
    if (loadedPools.recovered) lines.push(`注意：原文件无法解析，已改名保留为 ${loadedPools.recovered}，当前按默认权重运行。`)
    return lines.join('\n')
  }
}

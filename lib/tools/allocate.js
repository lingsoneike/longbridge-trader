/**
 * lb_allocate: human-only pool allocation. The tool never moves money — the
 * panel owns weights and directives, teams cannot touch them. This module keeps
 * the description and the refusal so the boundary lives in one place.
 */
export function allocateDescription({ minConfidence, targetConfidence }) {
  return (
    '调整长短线资金池的权重与策略指令（这是资金分配，不是下单）。' +
    '权重是两池各占本金的百分比，必须相加等于 1；单次调整幅度上限 20 个百分点，每天最多调一次，且必须写 rationale。' +
    '必须申报 confidence 并用 evidenceIds 指向已登记证据，生效置信度按证据强度封顶（下限 ' +
    `${minConfidence}，目标 ${targetConfidence}）；证据不足时会被下调，lb_outlook 可审计。` +
    '指令（note/focus/maxNewPositions）是硬约束：focus 之外的标的、超出 maxNewPositions 的新仓会被 lb_propose 直接拒绝。' +
    '职责边界：这个工具不能下单、不能改单，只能分配额度。' +
    '工具侧已禁用：任何调用都会返回 HUMAN_ONLY；资金分配只在人自己的面板里做，交易团队不能调池子权重或指令。'
  )
}

export function allocateParameters({ minConfidence }) {
  return {
  shortWeight: { type: 'number', description: '短线池权重，0.05~0.95；和 longWeight 必须同时给且相加为 1。' },
  longWeight: { type: 'number', description: '长线池权重，0.05~0.95。' },
  shortNote: { type: 'string', description: '给短线 Agent 的策略指令，≤200 字，例如「只做当日强势股，单笔不超过池内 10%」。' },
  longNote: { type: 'string', description: '给长线 Agent 的策略指令，≤200 字。' },
  shortFocus: { type: 'array', items: { type: 'string' }, description: '短线重点标的，最多 10 个，如 ["700.HK"]；非空即成为硬约束。' },
  longFocus: { type: 'array', items: { type: 'string' }, description: '长线重点标的，最多 10 个。' },
  shortMaxPositions: { type: 'number', description: '短线池最多同时持有几个新仓，0~20（含已审未执行）。' },
  longMaxPositions: { type: 'number', description: '长线池最多同时持有几个新仓，0~20。' },
  rationale: { type: 'string', required: true, description: '为什么这样调：引用 lb_performance 的数字，至少 8 个字。' },
  confidence: {
    type: 'number',
    required: true,
    description: `这次调度判断的置信度（0~1），低于 ${minConfidence} 直接拒；证据不足会被下调。`,
  },
  evidenceIds: { type: 'array', description: '支撑这次调度的证据编号（E000001 形式）。' },
  crew: {
    type: 'string',
    description: '不要填。团队凭证只能交易，带凭证调资金池会被 CREW_SCOPE 拒绝（额度归人）。',
  }
  }
}

export function createAllocateTool({ humanOnly }) {
  return async function executeAllocate() {
    return humanOnly()
  }
}

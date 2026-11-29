// Deleting a pipeline from the panel. The refusals live here so the three
// "still in use" cases (active team, open exposure/resting orders, pending
// tickets) can be unit-tested without a ledger or a crew file.

export function pipelineDeleteRefusal({
  pipelineId,
  crew = null,
  exposureQuantity = 0,
  restingCount = 0,
  pendingTickets = [],
}) {
  if (crew && crew.enabled !== false) {
    return {
      status: 409,
      code: 'CREW_ACTIVE',
      message: `管线 ${pipelineId} 还有启用中的团队 ${crew.id}：先关闭或删除团队，再删管线。`,
    }
  }
  if (exposureQuantity > 0 || restingCount > 0) {
    return {
      status: 409,
      code: 'PIPELINE_IN_USE',
      message:
        `管线 ${pipelineId} 还有 ${exposureQuantity} 股敞口、${restingCount} 张挂单：` +
        '先清仓/撤单再删（删了持仓会变成没有归属的裸仓）。',
    }
  }
  if (pendingTickets.length) {
    return {
      status: 409,
      code: 'PIPELINE_IN_USE',
      message:
        `管线 ${pipelineId} 还有 ${pendingTickets.length} 张未执行票据` +
        `（${pendingTickets.map((ticket) => ticket.id).join(', ')}）：等它们过期（5 分钟）或先作废，再删。`,
    }
  }
  return null
}

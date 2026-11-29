/**
 * The last two gates before an approved ticket is burned:
 *
 *  - the pipeline may have been deleted, disabled, shrunk or had its whitelist
 *    edited between review and execution;
 *  - every slow check above awaited long enough for the panel to switch modes,
 *    and a live submit while the panel says "本地模拟" is exactly the confusion
 *    this refuses.
 *
 * Neither failure burns the ticket, so a retry after fixing the cause works.
 */

export function createExecPregate(deps = {}) {
  const required = ['pipelineById', 'pipelineLabel', 'pipelineCheck', 'effectiveMode']
  for (const name of required) {
    if (typeof deps[name] !== 'function') throw new TypeError(`createExecPregate 需要 ${name} 函数。`)
  }
  const { pipelineById, pipelineLabel, pipelineCheck, effectiveMode, pipelines = [] } = deps

  return function preBurn({ pending, ticketId, quote, liveLike, riskReducing, mode }) {
    const ticketPipeline = pending.pipeline ? pipelineById(pipelines, pending.pipeline) : null
    if (pending.pipeline && !ticketPipeline) {
      throw new Error(
        `[PIPELINE_UNKNOWN] 票据绑定的管线 ${pending.pipeline} 已经不在了（被删或未加载），票据作废，请重新提案。`,
      )
    }
    if (ticketPipeline) {
      if (ticketPipeline.enabled === false) {
        throw new Error(`[PIPELINE_DISABLED] 管线 ${pipelineLabel(ticketPipeline)} 已停用，票据不能执行。`)
      }
      const pipeCheck = pipelineCheck(
        ticketPipeline,
        pending.fields,
        quote,
        ticketId,
        liveLike ? 'live' : 'paper',
        riskReducing,
      )
      if (!pipeCheck.ok) throw new Error(`[${pipeCheck.code}] ${pipeCheck.message}`)
    }

    const modeAfterChecks = effectiveMode()
    if (modeAfterChecks !== mode) {
      throw new Error(
        `[MODE_CHANGED] 执行过程中交易模式从 ${mode} 变成了 ${modeAfterChecks}，这笔单没有提交；` +
          '票据仍然有效，切回原模式后重试，或重新提案。',
      )
    }
    return true
  }
}
